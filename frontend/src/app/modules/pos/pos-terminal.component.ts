import { Component, OnInit, OnDestroy, ViewChild, ElementRef, AfterViewInit } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { AlternativesGrid, ArticleAlternatives, FloorGap, RETURN_REASONS, alternativesGrid, canSeeAlternatives, canSeeLandingCost, floorGap, formatIstDate, maxDiscountOnMrpPct, returnWindowClosedMessage } from '@clothing-erp/shared';
import { RouterModule, Router, ActivatedRoute } from '@angular/router';
import { Subject, debounceTime, distinctUntilChanged, forkJoin, takeUntil, switchMap, of } from 'rxjs';
import { ApiService } from '../../core/services/api.service';
import { isValidPhone } from '../../shared/validation/phone';
import { NotificationService } from '../../core/services/notification.service';
import { AuthService, User } from '../../core/services/auth.service';
import { ReceiptPrintService } from '../../shared/receipt-print.service';
import { DialogService } from '../../shared/dialog/dialog.service';
import { CustomerDialogComponent } from '../customers/customer-dialog.component';
import { QuickProductDialogComponent } from './quick-product-dialog.component';
import { ScanSoundService } from '../../core/services/scan-sound.service';
import { NoSpinDirective } from '../../shared/directives/no-spin.directive';
import { OfflineService } from '../../core/services/offline.service';
import { buildExchangeItems, ExchangePickerLine } from './exchange-items';

/**
 * A single payment entry the cashier has added to a sale. One sale can have
 * several tenders — e.g. ₹2999 cash + ₹3000 UPI for a ₹5999 total.
 *
 * For cash, `cashReceived` captures what the customer actually handed over so
 * we can display change due. The `amount` is clamped to the remaining balance
 * so change never inflates the bill.
 */
interface Tender {
  method: 'cash' | 'card' | 'upi';
  /** Amount of this tender actually APPLIED to the bill — derived, re-fit
   *  whenever the bill total changes (e.g. a discount entered after tendering). */
  amount: number;
  /** What the customer handed over for this method. `amount` ≤ `received`;
   *  for cash the difference is change. Stays fixed; `amount` is recomputed. */
  received: number;
  cashReceived?: number;
  // Bank/account name for card/UPI tenders, captured for reconciliation.
  identifier?: string;
}

interface ProductVariant {
  // flat fields from POS search endpoint
  variantId?: number;
  id?: number;
  sku: string;
  size?: string;
  color?: string;
  price: number;
  /** Tag MRP (final tax-inclusive). Equals `price` on a normal line; higher on a
   *  clearance line where `price` is the marked-down clearance price. */
  mrp?: number;
  stock?: number;
  productName?: string;
  brand?: string;
  category?: string;
  barcode?: string;
  /** §2.4 — set by /pos/lookup when the variant is clearance-flagged. */
  clearance?: boolean;
  /** KAN-23: the Landing Price, sent only to Owner and Manager logins. */
  landingCost?: number | null;
  /** KAN-24: the line's Floor Sale Price, same logins only. */
  floorPrice?: number | null;
  // nested fields (from other endpoints)
  product?: {
    id: number;
    name: string;
    brand?: { name: string };
  };
  inventory?: { currentStock: number }[];
}

interface CartOffer {
  id: number;
  name: string;
  type: string;
  displayText: string;
}

interface CartItem {
  variantId: number;
  /** Scanned barcode — shown as the "Code" column and used on checkout. */
  barcode: string;
  /** Internal SKU — the unique identifier column shown on the receipt. */
  sku: string;
  productName: string;
  brandName: string;
  size: string;
  color: string;
  quantity: number;
  unitPrice: number;
  /** Tag MRP per unit (final tax-inclusive) — the "was" price. Used for the
   *  "You Saved" total (Σ mrp×qty − net). Equals unitPrice on a normal line;
   *  higher on a clearance line. */
  mrp: number;
  /** KAN-23: the Landing Price, for the Owner and Manager only. Screen only:
   *  never sent with the sale, dropped from held bills, never printed. */
  landingCost?: number | null;
  /** KAN-24: landing + this month's floor amount, rounded up to ₹5. Same
   *  people, same rules as `landingCost`. */
  floorPrice?: number | null;
  maxStock: number;
  // Offer state (refreshed via /pos/cart/evaluate)
  offer?: CartOffer | null;
  qualified?: boolean;
  offerDiscount?: number;
  effectiveUnitPrice?: number;
  offerHint?: string;
  /** The better deal this line has not reached yet — an upsell, not a warning. */
  offerUpcomingHint?: string;
  /**
   * When true, this line is excluded from the bill-level manual discount
   * (the cashier's ₹/% entry AND round-off). The line still honors any
   * product offer it qualifies for. Used for "no further discount on sale
   * items" — e.g. Spykar already has a 20% brand offer so the cashier
   * locks it before typing the additional 20% at the counter.
   */
  excludeFromDiscount?: boolean;
  /**
   * Set once the cashier manually toggles the lock. Until then, the lock
   * state auto-mirrors the offer qualification (auto-lock on sale items).
   * Once the cashier touches it, they're in control — we stop auto-
   * syncing so their choice is respected even if offer state flips.
   */
  discountLockTouched?: boolean;
  /** Agent/salesman who sold this line item. Defaults to current cashier. */
  agentId: number;
  /** §7.2 — how agentId was learned: scanned on the floor, or picked at the till. */
  attribution?: 'salesfloor' | 'counter';
  /** Cashier-set "sold as-is" flag — this line can't be returned (clearance/defective). */
  nonReturnable?: boolean;
  /** §2.3 — Owner Discretion Discount for this line, as a % of gross (0–15).
   *  Requires the Owner PIN at checkout. */
  discretionaryPct?: number;
  /** §2.4 — clearance line: fixed price, all discounts locked, non-returnable. */
  isClearance?: boolean;
  /** §ghost-inventory — sold while out of stock; the count is topped up on
   *  checkout. Flags the line so the cashier sees it was oversold. */
  oversold?: boolean;
}

/** A salesfloor basket as the till sees it (`/floor-baskets`). */
interface FloorBasketView {
  id: number;
  code: string;
  salesperson: { id: number; name: string };
  lines: { barcode: string; quantity: number }[];
  pieces: number;
  value: number;
}

interface EvaluatedLine {
  variantId: number;
  quantity: number;
  unitPrice: number;
  offer: CartOffer | null;
  qualified: boolean;
  discountAmount: number;
  effectiveUnitPrice: number;
  lineTotal: number;
  hint?: string;
  upcomingHint?: string;
}

interface PosSession {
  id: number;
  openedAt: string;
  status: string;
  openingBalance: number;
  // §11.0 — the shift's trading day (frozen at open, IST). Comes from the API as
  // UTC-midnight of the India day; render it in Asia/Kolkata.
  businessDate?: string;
}

interface ApiResponse<T> {
  success: boolean;
  data: T;
  meta?: any;
}

@Component({
  selector: 'app-pos-terminal',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule, NoSpinDirective],
  templateUrl: './pos-terminal.component.html',
})
export class PosTerminalComponent implements OnInit, OnDestroy, AfterViewInit {
  @ViewChild('searchInput') searchInputRef?: ElementRef<HTMLInputElement>;

  private destroy$ = new Subject<void>();
  private searchSubject = new Subject<string>();
  private cartEvalSubject = new Subject<void>();

  currentUser: User | null = null;
  session: PosSession | null = null;
  sessionLoading = true;

  searchQuery = '';
  searchResults: ProductVariant[] = [];
  searchLoading = false;
  showSearchResults = false;
  /**
   * Index of the keyboard-highlighted row in `searchResults`. -1 means no
   * explicit keyboard selection yet — Enter in that state falls back to
   * "add the exact barcode match, else the first result" for scanner flows.
   */
  highlightedResultIndex = -1;

  cart: CartItem[] = [];

  // ─── Agents / salesmen ──────────────────────────────────────────
  agents: Array<{ id: number; name: string }> = [];
  defaultAgentId: number | null = null;
  // Optional single salesperson for the WHOLE bill. When set, every cart line is
  // tagged to this agent (and new lines adopt it), overriding the per-line pick.
  transactionAgentId: number | null = null;

  // ─── Manual discount ─────────────────────────────────────────────
  //
  // The cashier can enter a manual discount as either a flat rupee amount
  // or a percentage of the taxable base (subtotal − offer discounts). The
  // raw input lives in `discountValue`; `resolvedDiscount` (getter) turns
  // it into ₹ at calculation time.
  //
  // `roundOff` is a separate "waive the single-digit remainder so the
  // customer pays a round ₹10 multiple" adjustment (Indian retail "chhota
  // chhod do" convention). It stacks on top of the manual discount.
  //
  // Everything is sent to the backend as a single `discountAmount` =
  // resolvedDiscount + roundOff. The backend doesn't need to know about
  // the mode toggle or rounding — it just sees one number.
  // Default to percent — cashiers almost always discount by % at the
  // counter ("give me 10% off"). Rupee mode is still one click away via
  // the ₹/% toggle for the rare flat-amount case.
  discountMode: 'amount' | 'percent' = 'percent';
  discountValue: number | null = null;
  /** Flat ₹ waiver the customer asks for ("bhaiya 50 chhod do"). Stacks on
   *  top of the manual % / ₹ discount and the round-off. */
  specialDiscount: number | null = null;
  // Stored as a *mode* not an amount, so if the cart or discount changes
  // after the cashier clicked "Round ↓", the rounding re-derives itself
  // against the new payable (otherwise a stale ₹7 waiver would hang around
  // after an item is removed and quietly throw the total off).
  roundMode: 'none' | 'down' | 'up' = 'none';
  /** GST compliance gate — until enabled, the tax line stays hidden at POS. */
  gstEnabled = false;

  // ─── Loyalty redemption ────────────────────────────────────────
  loyaltyPointsRedeem: number | null = null;
  loyaltyRedemptionValue = 1; // Rs. per point — loaded from config
  loyaltyMinRedeem = 100; // min points to be eligible — loaded from config

  // ─── Split-tender payment state ───────────────────────────────────
  //
  // `tenders` is the confirmed list that will be sent to the backend as the
  // `payments` array on checkout. `pending*` fields drive the "Add Payment"
  // panel in the UI — they're cleared after each add.
  tenders: Tender[] = [];
  pendingMethod: 'cash' | 'card' | 'upi' = 'cash';
  pendingAmount: number | null = null;
  // Bank/account name entered alongside a card/UPI tender (reconciliation aid).
  pendingIdentifier = '';

  // ─── bug3 — UPI scan-to-pay at the counter ──────────────────────
  // The QR used to exist only on the printed bill, i.e. after the customer had
  // already paid, which is the wrong moment. These drive the QR inside the
  // Payments step, against whichever configured VPA the cashier selects.
  upiVpaAccounts: { id: string; label: string; vpa: string; isDefault: boolean }[] = [];
  selectedUpiAccountId = '';
  upiQr: { qr: string; vpa: string; label: string; amount: number } | null = null;
  upiQrLoading = false;
  /** §2.1/2.2/2.4 — configured Card/UPI accounts (with a default per mode). */
  paymentAccounts: { card: { name: string; isDefault: boolean }[]; upi: { name: string; isDefault: boolean }[] } = { card: [], upi: [] };

  // ─── Gift-voucher tenders ────────────────────────────────────────
  // Vouchers applied to this bill. Each covers part of the total like cash.
  voucherTenders: { code: string; amount: number; balance: number }[] = [];
  pendingVoucherCode = '';
  voucherLookupLoading = false;

  // Sales channel — drives the bill-number prefix (walk-in W-0001 / online O-0001).
  channel: 'walkin' | 'online' = 'walkin';

  checkoutLoading = false;
  /** §2.5 — payment tender panel stays locked until the cashier confirms
   *  discounts are applied (enforces mobile → discounts → payment). */
  paymentUnlocked = false;

  // §8 — End-of-Day reconciliation panel state. Three independent modes
  // (Cash/UPI/Card) each reconcile against their own source of truth (§8.2);
  // no combined total is ever computed or shown.
  showEodPanel = false;
  // Expected figures (from /pos/sessions/expected).
  eodExpected = 0;        // cash sales − cash refunds + opening
  eodExpectedUpi = 0;     // UPI sales − UPI refunds
  eodExpectedCard = 0;    // card sales only (§8.1c)
  // §8.3 — configurable variance threshold (₹), one value for all three modes.
  eodThreshold = 50;
  // Cash inputs.
  eodPettyCash: number | null = null;
  eodPettyReason = '';
  eodCashDrop: number | null = null;
  eodPhysical: number | null = null;      // §8.1a-6 physical count
  eodClosingFloat: number | null = null;  // §8.1a-8 float left for tomorrow
  // UPI / Card settlement inputs.
  eodUpiReceived: number | null = null;
  eodCardReceived: number | null = null;
  // Owner PIN + per-mode reasons (only needed when a mode breaches the threshold).
  eodOwnerPin = '';
  eodCashReason = '';
  eodUpiReason = '';
  eodCardReason = '';
  eodSubmitting = false;

  /** §8.1a — System Expected Cash net of petty + drop (what physical is checked against). */
  get eodExpectedCashNet(): number {
    return Math.round((this.eodExpected - (this.eodPettyCash || 0) - (this.eodCashDrop || 0)) * 100) / 100;
  }
  /** §8.1a-7 — Cash variance (signed: + short, − over). */
  get eodCashVariance(): number {
    return Math.round((this.eodExpectedCashNet - (this.eodPhysical || 0)) * 100) / 100;
  }
  /** §8.1b-3 — UPI variance. */
  get eodUpiVariance(): number {
    return Math.round((this.eodExpectedUpi - (this.eodUpiReceived || 0)) * 100) / 100;
  }
  /** §8.1c-2 — Card variance. */
  get eodCardVariance(): number {
    return Math.round((this.eodExpectedCard - (this.eodCardReceived || 0)) * 100) / 100;
  }
  // §8.3 — per-mode PIN gating, checked independently against the same threshold.
  get eodCashGated(): boolean { return Math.abs(this.eodCashVariance) >= this.eodThreshold; }
  get eodUpiGated(): boolean { return Math.abs(this.eodUpiVariance) >= this.eodThreshold; }
  get eodCardGated(): boolean { return Math.abs(this.eodCardVariance) >= this.eodThreshold; }
  get eodAnyGated(): boolean { return this.eodCashGated || this.eodUpiGated || this.eodCardGated; }

  openEodPanel(): void {
    this.showEodPanel = true;
    this.eodPettyCash = null;
    this.eodPettyReason = '';
    this.eodCashDrop = null;
    this.eodPhysical = null;
    this.eodClosingFloat = null;
    this.eodUpiReceived = null;
    this.eodCardReceived = null;
    this.eodOwnerPin = '';
    this.eodCashReason = '';
    this.eodUpiReason = '';
    this.eodCardReason = '';
    this.api
      .get<ApiResponse<{ expectedAmount: number; expectedUpi: number; expectedCard: number }>>('/pos/sessions/expected')
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res) => {
          this.eodExpected = Number(res?.data?.expectedAmount) || 0;
          this.eodExpectedUpi = Number(res?.data?.expectedUpi) || 0;
          this.eodExpectedCard = Number(res?.data?.expectedCard) || 0;
        },
        error: () => { this.eodExpected = 0; this.eodExpectedUpi = 0; this.eodExpectedCard = 0; },
      });
    this.api
      .get<ApiResponse<{ varianceThreshold: number }>>('/settings/variance-threshold')
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res) => (this.eodThreshold = Number(res?.data?.varianceThreshold) || 50),
        error: () => (this.eodThreshold = 50),
      });
  }

  submitEod(): void {
    // §8.3 — block until a reason is present for each mode that breached.
    if (this.eodCashGated && !this.eodCashReason.trim()) { this.notify.error('Enter a reason for the cash variance'); return; }
    if (this.eodUpiGated && !this.eodUpiReason.trim()) { this.notify.error('Enter a reason for the UPI variance'); return; }
    if (this.eodCardGated && !this.eodCardReason.trim()) { this.notify.error('Enter a reason for the card variance'); return; }
    if (this.eodAnyGated && !this.eodOwnerPin.trim()) { this.notify.error('Owner PIN required to close with a variance'); return; }

    this.eodSubmitting = true;
    const body: any = {
      closingAmount: this.eodPhysical || 0,
      pettyCash: this.eodPettyCash || 0,
      pettyCashReason: this.eodPettyReason || undefined,
      cashDrop: this.eodCashDrop || 0,
      closingFloat: this.eodClosingFloat != null ? this.eodClosingFloat : undefined,
      upiReceived: this.eodUpiReceived || 0,
      cardReceived: this.eodCardReceived || 0,
    };
    if (this.eodAnyGated) {
      body.ownerPin = this.eodOwnerPin || undefined;
      if (this.eodCashGated) body.cashVarianceReason = this.eodCashReason || undefined;
      if (this.eodUpiGated) body.upiVarianceReason = this.eodUpiReason || undefined;
      if (this.eodCardGated) body.cardVarianceReason = this.eodCardReason || undefined;
    }
    this.api
      .post<ApiResponse<any>>('/pos/sessions/close', body)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: () => {
          this.eodSubmitting = false;
          this.showEodPanel = false;
          this.notify.success('Shift closed — Cash / UPI / Card reconciled separately');
        },
        error: (err) => {
          this.eodSubmitting = false;
          this.notify.error(err.error?.error || 'Failed to close shift');
        },
      });
  }
  customerId: number | null = null;
  customerName = '';

  // Customer search
  customerSearchQuery = '';
  customerSearchResults: any[] = [];
  customerSearchLoading = false;
  showCustomerResults = false;
  private customerSearchSubject = new Subject<string>();
  /** §5.1 — last query searched + last phone we auto-prompted to create. */
  private lastCustomerQuery = '';
  private lastPromptedPhone = '';
  /** §5.6 — rule-based purchase suggestion for the selected customer. */
  customerSuggestion: { preferredSize: string | null; likelyCategory: string | null } | null = null;
  selectedCustomer: any = null;

  // ─── Hold / parked bills ────────────────────────────────────────
  // Held bills persist server-side (HeldTransaction) so they survive a
  // refresh and can be resumed from any terminal in the branch.
  heldBills: any[] = [];
  showHeldPanel = false;
  holdLoading = false;
  // Free-text remarks captured when parking a bill (e.g. "customer will return",
  // "waiting for payment", "alteration"). Shown again when resuming.
  holdRemarks = '';

  // ─── Previous bills (recent sales) ──────────────────────────────
  recentBills: any[] = [];
  showBillsPanel = false;
  billsLoading = false;
  /** Trading day filter for the previous-bills list — defaults to today (local). */
  billsDate: string = this.todayLocal();

  /** Today's date as YYYY-MM-DD in local time (not UTC — avoids off-by-one). */
  private todayLocal(): string {
    const d = new Date();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${d.getFullYear()}-${m}-${day}`;
  }

  // ─── Exchange (goods returned, credited against this purchase) ───
  // The new items are the normal cart (scanned by barcode). The returned
  // goods come from a previous bill; their value offsets the amount due.
  // A net refund (return worth more than the cart) is blocked → Sales tab.
  exchangeSale: { id: number; saleNumber: string } | null = null;
  exchangeItems: ExchangePickerLine[] = [];
  /** Dashboard §5.2 — optional reason code for the swap ('' = not given). */
  exchangeReasonCode = '';
  readonly returnReasons = RETURN_REASONS;
  showExchangePanel = false;
  exchangeLookupQuery = '';
  exchangeLoading = false;

  /** Return lines selected for the current exchange — shown in the main item
   *  list alongside new purchases (yellow-coded). */
  get selectedReturnItems() {
    return this.exchangeSale ? this.exchangeItems.filter((i) => i.selected && i.quantity > 0) : [];
  }
  // Lookup mode inside the exchange panel: bill number, customer, or scan item.
  exchangeMode: 'bill' | 'customer' | 'scan' = 'scan';
  exchangeCustomerQuery = '';
  exchangeCustomerResults: any[] = [];
  exchangeCustomerSearching = false;
  exchangePickedCustomer: any = null;
  exchangeCustomerBills: any[] = [];
  private exchangeCustomerTimer: any = null;
  // Scan-the-returned-item mode
  exchangeScanQuery = '';
  exchangeScanResults: any[] = [];
  exchangeScanVariant: any = null;
  exchangeScanned = false;

  // ─── §0 one exchange per bill ──────────────────────────────────────
  // The shop allows one exchange per bill as a general policy, so a second one
  // is stopped here and let through only on a manager's or owner's approval.
  // A bill that has never been exchanged goes through untouched: no prompt, no
  // extra click. Rendered inside the exchange panel rather than as a modal,
  // because the layout's stacking context makes overlays unreachable.
  /** The bill whose exchange is on hold, and the swap it already had. */
  exchangeBlockedBill: { id: number; saleNumber: string } | null = null;
  exchangePriorExchange: { returnNumber: string; dateLabel: string; createdAt: string } | null = null;
  /** The line the cashier scanned, remembered across the approval detour. */
  private exchangeBlockedPreselect: number | undefined;
  exchangeOverrideOpen = false;
  exchangeOverrideEmail = '';
  exchangeOverridePassword = '';
  exchangeOverrideVerifying = false;
  /** Signed, short-lived approval carried to checkout. Never the password. */
  exchangeOverrideGrant: string | null = null;
  exchangeOverrideBillId: number | null = null;
  exchangeOverrideApprover: string | null = null;
  /** The original bill's customer, shown so the cashier sees who they serve. */
  exchangeBillCustomer: any = null;

  constructor(
    private api: ApiService,
    private notify: NotificationService,
    private auth: AuthService,
    private receiptPrint: ReceiptPrintService,
    private dialog: DialogService,
    private router: Router,
    private scanSound: ScanSoundService,
    private offline: OfflineService,
    private route: ActivatedRoute
  ) {}

  ngOnInit(): void {
    this.currentUser = this.auth.getCurrentUser();
    this.defaultAgentId = this.currentUser?.id ?? null;
    this.initSession();
    this.setupSearch();
    this.setupCustomerSearch();
    this.setupCartEvaluation();
    this.loadAgents();
    // bug3 — the store's UPI collection VPAs, for the scan-to-pay QR shown
    // during the payment step.
    this.loadUpiVpaAccounts();
    // §2.1/2.2 — load configured Card/UPI accounts for auto-populate + override.
    this.api
      .get<ApiResponse<{ card: any[]; upi: any[] }>>('/settings/payment-accounts')
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res) => {
          if (res?.data) this.paymentAccounts = { card: res.data.card || [], upi: res.data.upi || [] };
        },
        error: () => {},
      });
    // Hide the GST/tax line until GST compliance is switched on (bug #2).
    this.api
      .get<ApiResponse<{ enabled: boolean }>>('/settings/gst-compliance')
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res) => (this.gstEnabled = !!res?.data?.enabled),
        error: () => (this.gstEnabled = false),
      });
    this.loadLoyaltyConfig();
    this.loadHeld();
    // Dashboard §1.6: "Resume billing" on a held-bill alert lands here with
    // ?resumeHeld=<id>. Restore it once, then drop the parameter so a reload
    // cannot try to resume the same (already deleted) hold again.
    const resumeId = Number(this.route.snapshot.queryParamMap.get('resumeHeld'));
    if (resumeId > 0) {
      this.router.navigate([], { queryParams: { resumeHeld: null }, queryParamsHandling: 'merge', replaceUrl: true });
      this.resumeHeld({ id: resumeId });
    }
    this.initOffline();
    // Re-evaluate the trading day every minute so the stale-shift banner shows
    // up at midnight without needing a page interaction.
    this.clockTimer = setInterval(() => { /* tick → CD refreshes staleShiftWarning */ }, 60_000);
  }

  // ─── Offline mode ────────────────────────────────────────────────
  offlineReady = false; // catalog cached at least once
  pendingSync = 0;
  syncing = false;

  private initOffline(): void {
    // Mirror connectivity + pending-sync state into the UI.
    this.offline.online$.pipe(takeUntil(this.destroy$)).subscribe((online) => {
      if (online) this.runSync();
    });
    this.offline.pending$.pipe(takeUntil(this.destroy$)).subscribe((n) => (this.pendingSync = n));
    // The cached catalog loads from IndexedDB asynchronously; follow it.
    this.offline.catalogSize$.pipe(takeUntil(this.destroy$)).subscribe((n) => (this.offlineReady = n > 0));
    // Pull a fresh catalog + customers so scanning and customer lookup still
    // work if the network drops later (§11.2 / §11.3).
    if (this.offline.isOnline) {
      this.offline.refreshCatalog().then((n) => (this.offlineReady = n > 0)).catch(() => {});
      this.offline.refreshCustomers().catch(() => {});
      this.runSync();
    }
  }

  get isOffline(): boolean {
    return !this.offline.isOnline;
  }

  async runSync(): Promise<void> {
    if (this.syncing || this.offline.pendingCount === 0) return;
    this.syncing = true;
    try {
      const { synced, remaining } = await this.offline.sync();
      if (synced > 0) {
        this.notify.success(`Synced ${synced} offline bill${synced > 1 ? 's' : ''}`);
        this.loadHeld();
      }
      if (remaining > 0 && this.offline.isOnline) {
        this.notify.warning(`${remaining} bill(s) still pending — open a POS session to sync them`);
      }
    } finally {
      this.syncing = false;
    }
  }

  private loadLoyaltyConfig(): void {
    this.api
      .get<ApiResponse<any>>('/loyalty/config')
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res) => {
          this.loyaltyRedemptionValue = Number(res.data?.redemptionValue ?? 1);
          this.loyaltyMinRedeem = Number(res.data?.minRedeemPoints ?? 100);
        },
      });
  }

  private loadAgents(): void {
    this.api
      .get<ApiResponse<any[]>>('/employees')
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res) => {
          this.agents = (res.data ?? [])
            .filter((e: any) => e.isActive)
            .map((e: any) => ({
              id: e.id,
              name: `${e.firstName} ${e.lastName}`.trim(),
            }));
        },
      });
  }

  /**
   * Assign one salesperson to the whole bill: stamp every current cart line with
   * the chosen agent. New lines pick it up via addToCart. Clearing it (null)
   * leaves existing per-line picks as-is so the cashier can still fine-tune.
   */
  applyTransactionAgent(): void {
    if (this.transactionAgentId == null) return;
    for (const item of this.cart) {
      item.agentId = this.transactionAgentId;
      item.attribution = 'counter';
    }
  }

  /** A salesperson picked at the till replaces a floor attribution. */
  setLineAgent(item: CartItem, agentId: number): void {
    item.agentId = agentId;
    item.attribution = 'counter';
  }

  // ─── §7.2 Salesfloor baskets ───

  showBasketPanel = false;
  basketLoading = false;
  basketCode = '';
  openBaskets: FloorBasketView[] = [];
  /** Baskets pulled into this bill; marked billed in the checkout transaction. */
  pulledBaskets: { id: number; code: string }[] = [];

  openBasketPanel(): void {
    this.showBasketPanel = true;
    this.basketCode = '';
    this.basketLoading = true;
    this.api.get<ApiResponse<FloorBasketView[]>>('/floor-baskets').subscribe({
      next: (res) => {
        this.openBaskets = res.data ?? [];
        this.basketLoading = false;
      },
      error: () => {
        this.openBaskets = [];
        this.basketLoading = false;
      },
    });
  }

  isPulled(id: number): boolean {
    return this.pulledBaskets.some((b) => b.id === id);
  }

  /**
   * Bring a basket's pieces into the cart. Each piece goes through the same
   * lookup a scan does (price, clearance, stock), then carries the
   * salesperson who scanned it on the floor.
   */
  pullBasket(code: string): void {
    const c = (code || '').trim();
    if (!/^\d{3}$/.test(c)) {
      this.notify.error('A basket number is three digits');
      return;
    }
    this.basketLoading = true;
    this.api
      .get<ApiResponse<FloorBasketView>>(`/floor-baskets/code/${c}`)
      .pipe(
        switchMap((res) => {
          const basket = res.data;
          if (this.isPulled(basket.id)) throw { error: { error: `Basket ${basket.code} is already in this bill` } };
          const lookups = basket.lines.map((l) =>
            this.api.get<ApiResponse<ProductVariant>>(`/pos/lookup/${encodeURIComponent(l.barcode)}`)
          );
          if (!lookups.length) return of({ basket, found: [] as ApiResponse<ProductVariant>[] });
          return forkJoin(lookups).pipe(switchMap((found) => of({ basket, found })));
        }),
        takeUntil(this.destroy$)
      )
      .subscribe({
        next: ({ basket, found }) => {
          basket.lines.forEach((line, i) => {
            const variant = found[i]?.data;
            if (!variant) return;
            for (let n = 0; n < line.quantity; n++) this.addToCart(variant);
            const vid = variant.variantId || variant.id!;
            const cartLine = this.cart.find((x) => x.variantId === vid);
            if (cartLine) {
              cartLine.agentId = basket.salesperson.id;
              cartLine.attribution = 'salesfloor';
            }
          });
          this.pulledBaskets = [...this.pulledBaskets, { id: basket.id, code: basket.code }];
          this.basketLoading = false;
          this.showBasketPanel = false;
          this.notify.success(`Basket ${basket.code} added: ${basket.pieces} piece${basket.pieces === 1 ? '' : 's'} for ${basket.salesperson.name}`);
        },
        error: (err) => {
          this.basketLoading = false;
          this.notify.error(err?.error?.error || 'Could not pull that basket');
        },
      });
  }

  ngAfterViewInit(): void {
    // Park the caret in the search box the moment the terminal loads so
    // the cashier can start scanning/typing without reaching for the mouse.
    this.focusSearchInput();
  }

  /**
   * Return focus to the search input. Used after every add-to-cart so
   * the next scan or keystroke lands in the right place — this is the
   * cornerstone of the "never touch the mouse" cashier workflow.
   */
  private focusSearchInput(): void {
    // Wrap in setTimeout so Angular's current change-detection cycle
    // finishes before we try to focus (the input may have been briefly
    // disabled or re-rendered).
    setTimeout(() => this.searchInputRef?.nativeElement?.focus(), 0);
  }

  private setupCartEvaluation(): void {
    // Debounce cart changes — when the user rapidly +/-s qty, only call once.
    this.cartEvalSubject
      .pipe(debounceTime(200), takeUntil(this.destroy$))
      .subscribe(() => this.evaluateCart());
  }

  /** Ask the backend which offers apply, and update cart items in place. */
  private evaluateCart(): void {
    if (this.cart.length === 0) return;
    const items = this.cart.map((c) => ({
      variantId: c.variantId,
      quantity: c.quantity,
    }));
    this.api
      .post<ApiResponse<EvaluatedLine[]>>('/pos/cart/evaluate', { items })
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res) => {
          for (const line of res.data ?? []) {
            const item = this.cart.find((c) => c.variantId === line.variantId);
            if (!item) continue;
            item.offer = line.offer;
            item.qualified = line.qualified;
            item.offerDiscount = line.discountAmount;
            item.effectiveUnitPrice = line.effectiveUnitPrice;
            item.offerHint = line.hint;
            item.offerUpcomingHint = line.upcomingHint;
            // Auto-lock lines that qualified for an offer so the cashier
            // doesn't stack the counter discount on a sale item by
            // mistake. We stop auto-syncing as soon as the cashier
            // manually touches the lock — their choice wins.
            if (!item.discountLockTouched) {
              item.excludeFromDiscount = !!line.qualified;
            }
          }
          // Offers just changed the total — re-fit any tenders already entered.
          this.reclampTenders();
        },
        error: () => {
          // Silent — don't spam the user. The cart still works without offer info.
        },
      });
  }

  private refreshCartOffers(): void {
    // Offers are resolved server-side; offline we price at MRP only (matching
    // how an offline bill is recorded on sync), so skip evaluation.
    if (this.isOffline) return;
    this.cartEvalSubject.next();
  }

  ngOnDestroy(): void {
    if (this.clockTimer) clearInterval(this.clockTimer);
    this.destroy$.next();
    this.destroy$.complete();
  }

  // §8.0 — Day-Start: the opening drawer balance must be entered and confirmed
  // before billing can begin; there's no silent auto-open with ₹0.
  needsDayStart = false;
  dayStartAmount: number | null = null;
  dayStartOpening = false;

  /** Today's trading day (IST) — shown on the Day-Start screen for the shift about to open. */
  get todayLabel(): string {
    return this.formatShiftDate(new Date().toISOString());
  }

  /** The open session's trading day (IST) — shown on the EOD reconciliation panel. */
  get shiftDateLabel(): string {
    return this.formatShiftDate(this.session?.businessDate ?? this.session?.openedAt);
  }

  /** Ticks every minute so the stale-shift banner appears right after midnight
   *  even when the terminal is left idle (zone.js patches setInterval → CD). */
  private clockTimer?: ReturnType<typeof setInterval>;

  /** India calendar-day key (YYYY-MM-DD) for trading-day comparisons. */
  private istDayKey(value?: string): string {
    const d = value ? new Date(value) : new Date();
    // en-CA renders ISO-style YYYY-MM-DD; pin to Asia/Kolkata for the store's day.
    return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  }

  /**
   * True once the India day has rolled past midnight on a still-open shift:
   * the shift's frozen trading day is now behind today, so any new bill would
   * carry yesterday's date. Drives the red "close the shift" banner (§11.0).
   */
  get staleShiftWarning(): boolean {
    const anchor = this.session?.businessDate ?? this.session?.openedAt;
    if (!anchor) return false;
    return this.istDayKey(anchor) < this.istDayKey();
  }

  /**
   * Format a date value as the India trading-day label, e.g. "Wed, 15 July 2026".
   * Always rendered in Asia/Kolkata so the shown day matches the store's day
   * regardless of the device/server timezone.
   */
  private formatShiftDate(value?: string): string {
    if (!value) return '';
    const weekday = new Date(value).toLocaleDateString('en-IN', { weekday: 'short', timeZone: 'Asia/Kolkata' });
    return `${weekday}, ${formatIstDate(value)}`;
  }

  private initSession(): void {
    this.sessionLoading = true;
    this.api
      .get<ApiResponse<PosSession | null>>('/pos/sessions/current')
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res) => {
          if (res.data) {
            this.session = res.data;
            this.sessionLoading = false;
            this.focusSearchInput();
          } else {
            this.startNewSession();
          }
        },
        error: () => {
          this.startNewSession();
        },
      });
  }

  /** Decide how a fresh shift opens based on the role:
   *  - Billing-only roles (cashier/staff) skip the opening-drawer prompt and
   *    auto-open at ₹0 (owner request — they shouldn't manage the float).
   *  - Owners/admins/managers still get the Day-Start (Open Shift) screen so
   *    they can set/confirm the opening drawer balance. */
  private startNewSession(): void {
    if (this.isBillingOnly) {
      this.autoOpenSession();
    } else {
      this.promptDayStart();
    }
  }

  /** Show the Day-Start (Open Shift) screen, pre-filled with the last shift's
   *  closing float — the owner confirms or edits it before billing begins. */
  private promptDayStart(): void {
    this.sessionLoading = false;
    this.needsDayStart = true;
    this.api
      .get<ApiResponse<{ suggested: number }>>('/pos/sessions/suggested-opening')
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res) => {
          if (this.dayStartAmount == null) this.dayStartAmount = res.data?.suggested ?? 0;
        },
        error: () => {
          if (this.dayStartAmount == null) this.dayStartAmount = 0;
        },
      });
  }

  /** Auto-open the shift at ₹0 — the opening drawer balance is no longer
   *  prompted for billing-only roles (owner request). Billing begins
   *  immediately with no Day-Start screen. The closing/EOD reconciliation still
   *  works (expected cash just becomes sales − refunds, with a ₹0 opening
   *  float). */
  private autoOpenSession(): void {
    this.needsDayStart = false;
    this.api
      .post<ApiResponse<PosSession>>('/pos/sessions/open', { openingAmount: 0 })
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res) => {
          this.session = res.data;
          this.sessionLoading = false;
          this.focusSearchInput();
        },
        error: (err) => {
          this.sessionLoading = false;
          this.notify.error(err.error?.error || 'Failed to open POS session');
        },
      });
  }

  confirmDayStart(): void {
    if (this.dayStartOpening || this.dayStartAmount == null || this.dayStartAmount < 0) return;
    this.dayStartOpening = true;
    this.api
      .post<ApiResponse<PosSession>>('/pos/sessions/open', { openingAmount: this.dayStartAmount })
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res) => {
          this.session = res.data;
          this.needsDayStart = false;
          this.dayStartOpening = false;
          this.notify.success('Day started — POS session opened');
          this.focusSearchInput();
        },
        error: (err) => {
          this.dayStartOpening = false;
          this.notify.error(err.error?.error || 'Failed to open POS session');
        },
      });
  }

  /** Billing roles (supervisor/cashier/staff) land on the POS, so the
   *  terminal is their home — they need a Sign out here. */
  get isBillingOnly(): boolean {
    return this.auth.isBillingRole(this.currentUser?.role);
  }

  /** Sign out from the POS terminal (clears tokens + returns to /login). */
  logout(): void {
    this.auth.logout();
  }

  private setupSearch(): void {
    this.searchSubject
      .pipe(
        debounceTime(300),
        distinctUntilChanged(),
        switchMap((query) => {
          if (!query || query.length < 2) {
            this.searchResults = [];
            this.showSearchResults = false;
            return of(null);
          }
          this.searchLoading = true;
          return this.api.get<ApiResponse<ProductVariant[]>>(
            '/pos/products/search',
            { q: query }
          );
        }),
        takeUntil(this.destroy$)
      )
      .subscribe({
        next: (res) => {
          // Only apply if the query is still active. A scan that beat the
          // debounce may have auto-added and cleared the box before this
          // (already in-flight) search resolved — without this guard that stale
          // result would resurrect the dropdown right after the add.
          if (res && this.searchQuery.trim().length >= 2) {
            this.searchResults = res.data || [];
            this.showSearchResults = true;
            // Reset keyboard selection — the new result list may be
            // shorter/different and a stale index would point somewhere
            // unexpected or out of bounds.
            this.highlightedResultIndex = -1;
          }
          this.searchLoading = false;
        },
        error: () => {
          this.searchLoading = false;
          this.searchResults = [];
          this.highlightedResultIndex = -1;
        },
      });
  }

  onSearchInput(): void {
    this.searchSubject.next(this.searchQuery);
  }

  /**
   * Arrow-key navigation through the results dropdown. Both arrows cycle
   * (wrap around at the edges) so the cashier never hits a dead end, and
   * the highlighted row is scrolled into view so it stays visible even
   * in a long list.
   */
  onSearchArrow(direction: 1 | -1): void {
    if (!this.showSearchResults || this.searchResults.length === 0) return;
    const len = this.searchResults.length;
    // `+ len` keeps the modulo positive for the -1 case.
    this.highlightedResultIndex =
      (this.highlightedResultIndex + direction + len) % len;
    this.scrollHighlightedIntoView();
  }

  private scrollHighlightedIntoView(): void {
    setTimeout(() => {
      const el = document.querySelector<HTMLElement>(
        '[data-search-result-index="' + this.highlightedResultIndex + '"]'
      );
      el?.scrollIntoView({ block: 'nearest' });
    }, 0);
  }

  /**
   * Enter from the search input. Supports three workflows, in priority
   * order:
   *   1. Arrow-key pick — if the cashier navigated the dropdown with
   *      ↑/↓, add the highlighted row.
   *   2. Dropdown already has results — prefer an exact barcode match,
   *      else the first row (keyboard-fast typed search).
   *   3. Dropdown empty (scanner beat the 300ms debounce) — hit the
   *      non-debounced `/pos/lookup/:barcode` for an instant exact match.
   *
   * All paths funnel through `addToCart`, which enforces the out-of-stock
   * guard. After the add, focus returns to the search box so the next
   * scan/keystroke lands in the right place — this is what keeps the
   * "never touch the mouse" workflow usable.
   */
  onSearchEnter(): void {
    const query = this.searchQuery.trim();
    if (!query && this.highlightedResultIndex < 0) return;

    // 1. Keyboard-highlighted row from ↑/↓ navigation.
    if (
      this.highlightedResultIndex >= 0 &&
      this.highlightedResultIndex < this.searchResults.length
    ) {
      this.addToCart(this.searchResults[this.highlightedResultIndex]);
      return;
    }

    // 2. Dropdown has results — prefer exact barcode (case-insensitive), else top row.
    if (this.searchResults.length > 0) {
      const q = query.toLowerCase();
      const exact = this.searchResults.find(
        (v) => (v.barcode || '').toLowerCase() === q || (v.sku || '').toLowerCase() === q
      );
      this.addToCart(exact || this.searchResults[0]);
      return;
    }

    // 3a. Offline — resolve the barcode against the cached catalog.
    if (this.isOffline) {
      const item = this.offline.lookupBarcode(query);
      if (item) {
        this.addToCart({
          variantId: item.variantId,
          sku: item.sku,
          barcode: item.barcode,
          productName: item.productName,
          size: item.size,
          color: item.color,
          price: item.price,
          stock: item.stock,
        } as ProductVariant);
      } else {
        this.scanSound.invalid();
        this.notify.warning(`"${query}" not in the offline catalog`);
        this.focusSearchInput();
      }
      return;
    }

    // 3. Fall back to direct barcode lookup (scanner outran the debounce).
    this.api
      .get<ApiResponse<ProductVariant>>(
        `/pos/lookup/${encodeURIComponent(query)}`
      )
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res) => {
          if (res?.data) {
            this.addToCart(res.data);
          } else {
            this.scanSound.invalid();
            this.notify.warning(`No product found for "${query}" — quick-add it`);
            this.openQuickAdd(query);
          }
        },
        error: (err) => {
          this.scanSound.invalid();
          this.notify.warning(
            err.error?.error || `No product found for "${query}" — quick-add it`
          );
          this.openQuickAdd(query);
        },
      });
  }

  // Customer search
  private setupCustomerSearch(): void {
    this.customerSearchSubject
      .pipe(
        debounceTime(300),
        distinctUntilChanged(),
        switchMap((query) => {
          if (!query || query.length < 2) {
            this.customerSearchResults = [];
            this.showCustomerResults = false;
            return of(null);
          }
          this.customerSearchLoading = true;
          this.lastCustomerQuery = query;
          // §11.3 — offline: read-only lookup against the last synced customers.
          if (this.isOffline) {
            return of({ data: this.offline.searchCustomers(query) } as ApiResponse<any[]>);
          }
          return this.api.get<ApiResponse<any[]>>('/customers/search', { query });
        }),
        takeUntil(this.destroy$)
      )
      .subscribe({
        next: (res) => {
          if (res) {
            this.customerSearchResults = res.data || [];
            this.showCustomerResults = true;
            // §5.1/§5.2 — an unrecognized phone number (no match) immediately
            // prompts new-customer creation with that number pre-filled, so the
            // cashier never re-types it.
            const q = this.lastCustomerQuery.trim();
            // Exactly 10 digits, matching the rule the create form enforces,
            // so the prompt never pre-fills a number that cannot be saved.
            const isPhone = isValidPhone(q);
            if (
              this.customerSearchResults.length === 0 &&
              isPhone &&
              this.lastPromptedPhone !== q
            ) {
              this.lastPromptedPhone = q;
              this.addCustomer(q);
            }
          }
          this.customerSearchLoading = false;
        },
        error: () => {
          this.customerSearchLoading = false;
          this.customerSearchResults = [];
        },
      });
  }

  onCustomerSearchInput(): void {
    this.customerSearchSubject.next(this.customerSearchQuery);
  }

  selectCustomer(customer: any): void {
    this.selectedCustomer = customer;
    this.customerId = customer.id;
    this.customerSearchQuery = '';
    this.customerSearchResults = [];
    this.showCustomerResults = false;
    this.customerSuggestion = null;
    this.loadCustomerSuggestion(customer.id);
  }

  /** §5.6 — fetch the rule-based size/category suggestion for this customer. */
  private loadCustomerSuggestion(customerId: number): void {
    this.api
      .get<ApiResponse<{ preferredSize: string | null; likelyCategory: string | null }>>(
        `/customers/${customerId}/suggestion`
      )
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res) => (this.customerSuggestion = res?.data ?? null),
        error: () => (this.customerSuggestion = null),
      });
  }

  /** §5.4 — open the customer dialog to fill DOB/gender (or edit details). */
  editCustomer(): void {
    if (!this.selectedCustomer) return;
    const ref = this.dialog.open<CustomerDialogComponent, any, boolean | any>(
      CustomerDialogComponent,
      { data: { customer: this.selectedCustomer }, width: '32rem' }
    );
    ref.afterClosed().subscribe((result) => {
      if (result && typeof result === 'object') this.selectCustomer(result);
    });
  }

  /**
   * Case B — quick-add a "ghost" item that isn't in the system. Opens the
   * quick-add dialog (prefilled with the typed name when it isn't a barcode
   * number); on create the backend returns a ready-to-sell variant which we
   * drop straight into the cart. Keeps the counter moving instead of blocking.
   */
  openQuickAdd(prefill?: string): void {
    const raw = (prefill ?? this.searchQuery ?? '').trim();
    // A purely numeric token is almost certainly a scanned barcode, not a name.
    const name = raw && !/^\d+$/.test(raw) ? raw : '';
    const ref = this.dialog.open<QuickProductDialogComponent, any, any>(
      QuickProductDialogComponent,
      { data: { name }, width: '30rem' }
    );
    ref.afterClosed().subscribe((variant) => {
      if (variant && typeof variant === 'object') {
        this.searchQuery = '';
        this.searchResults = [];
        this.showSearchResults = false;
        this.addToCart(variant as ProductVariant);
      } else {
        this.focusSearchInput();
      }
    });
  }

  addCustomer(prefillPhone?: string): void {
    const query = this.customerSearchQuery.trim();
    const phone = prefillPhone ?? (isValidPhone(query) ? query : undefined);
    const ref = this.dialog.open<CustomerDialogComponent, any, boolean | any>(
      CustomerDialogComponent,
      { data: { customer: null, phone }, width: '32rem' }
    );
    ref.afterClosed().subscribe((result) => {
      // On create the dialog returns the new customer object — auto-select it
      // so the cashier can carry straight on with the sale.
      if (result && typeof result === 'object') {
        this.selectCustomer(result);
      }
    });
  }

  clearCustomer(): void {
    this.selectedCustomer = null;
    this.customerId = null;
    this.customerSearchQuery = '';
  }

  closeCustomerResults(): void {
    setTimeout(() => {
      this.showCustomerResults = false;
    }, 200);
  }

  /** Resolve the branch-level stock from whichever shape the variant came in with. */
  getVariantStock(variant: ProductVariant): number {
    return variant.stock ?? variant.inventory?.[0]?.currentStock ?? 0;
  }

  isVariantOutOfStock(variant: ProductVariant): boolean {
    return this.getVariantStock(variant) <= 0;
  }

  addToCart(variant: ProductVariant): void {
    const vid = variant.variantId || variant.id!;
    const existing = this.cart.find((c) => c.variantId === vid);
    const stock = this.getVariantStock(variant);
    // §ghost-inventory — an existing article that's out of stock can still be
    // sold at the counter (convenience over blocking). It's added anyway; the
    // backend tops the stock up on checkout so the count stays non-negative.
    const oversold = stock <= 0;

    if (existing) {
      // Oversold lines have no real ceiling (stock is topped up on checkout);
      // in-stock lines still cap at what's on hand.
      if (!existing.oversold && existing.quantity >= existing.maxStock) {
        this.scanSound.outOfStock();
        this.notify.warning('Maximum stock reached');
        this.focusSearchInput();
        return;
      }
      existing.quantity++;
      // Re-scan of an item already in the cart — distinct cue from a fresh add.
      this.scanSound.duplicate();
    } else {
      if (oversold) {
        // Not an error — inform, but let the sale proceed.
        this.scanSound.outOfStock();
        this.notify.warning(
          `${variant.productName || variant.product?.name || 'Item'} is out of stock — added anyway; stock will be adjusted on checkout`
        );
      } else {
        this.scanSound.valid();
      }
      this.cart.push({
        variantId: vid,
        barcode: variant.barcode || variant.sku || '',
        sku: variant.sku || '',
        productName: variant.productName || variant.product?.name || 'Unknown',
        brandName: variant.brand || variant.product?.brand?.name || '',
        size: variant.size || '',
        color: variant.color || '',
        quantity: 1,
        unitPrice: variant.price,
        // Tag MRP for the "You Saved" total; fall back to the charged price when
        // the endpoint didn't send an MRP (then that line simply shows no saving).
        mrp: variant.mrp ?? variant.price,
        landingCost: variant.landingCost ?? null,
        floorPrice: variant.floorPrice ?? null,
        // Oversold lines aren't limited by on-hand stock (topped up on checkout).
        maxStock: oversold ? Number.MAX_SAFE_INTEGER : stock,
        oversold,
        // A whole-bill salesperson (if chosen) wins over the cashier default so
        // every new line is tagged to that agent; otherwise fall back to cashier.
        agentId: this.transactionAgentId ?? this.defaultAgentId ?? 0,
        // §2.4 — clearance: price is fixed; lock from bill-level discount and
        // auto-mark non-returnable (mirrors the backend enforcement).
        isClearance: !!variant.clearance,
        excludeFromDiscount: variant.clearance ? true : undefined,
        discountLockTouched: variant.clearance ? true : undefined,
        nonReturnable: variant.clearance ? true : undefined,
      });
    }

    this.searchQuery = '';
    this.searchResults = [];
    this.showSearchResults = false;
    this.highlightedResultIndex = -1;
    this.refreshCartOffers();
    // Back to the search box so the next scan/keystroke lands here.
    this.focusSearchInput();
  }

  removeFromCart(index: number): void {
    const [removed] = this.cart.splice(index, 1);
    if (removed && removed.variantId === this.altOpenFor) this.altOpenFor = null;
    this.refreshCartOffers();
  }

  /** Mark/unmark a line as sold-as-is (no returns) — clearance/defective goods. */
  toggleNonReturnable(item: CartItem): void {
    item.nonReturnable = !item.nonReturnable;
  }

  incrementQty(item: CartItem): void {
    if (item.quantity < item.maxStock) {
      item.quantity++;
      this.refreshCartOffers();
    }
  }

  decrementQty(item: CartItem): void {
    if (item.quantity > 1) {
      item.quantity--;
      this.refreshCartOffers();
    }
  }

  get subtotal(): number {
    return this.cart.reduce(
      (sum, item) => sum + item.unitPrice * item.quantity,
      0
    );
  }

  /** Aggregate tag MRP of everything in the cart (Σ mrp × qty). Differs from
   *  `subtotal` only for clearance lines (whose charged price is below MRP). */
  get totalMrp(): number {
    return this.cart.reduce(
      // Floor each line's MRP at its charged price so a missing/stale MRP can
      // never make the saving negative.
      (sum, item) => sum + Math.max(item.mrp || 0, item.unitPrice) * item.quantity,
      0
    );
  }

  /**
   * The markdown already baked into the shelf price: Total MRP − the charged
   * subtotal (Σ unitPrice × qty). This is what makes the bill read like an
   * Indian retail bill: the subtotal shown is the MRP total, this line takes it
   * down to what is actually charged, and the discount rows carry on from there.
   *
   * NOT the same figure as `youSaved`: this one stops at the Sale Price, while
   * `youSaved` measures all the way to the final total after every discount.
   * Never negative (each line's MRP is floored at its charged price in
   * `totalMrp`), so an unpriced or stale tag simply shows no saving.
   */
  get mrpSaving(): number {
    return Math.max(0, Math.round((this.totalMrp - this.subtotal) * 100) / 100);
  }

  /** "You Saved" = Total MRP − Net Sale Value (the bill total after ALL item- and
   *  bill-level discounts). Exchange credit is a tender, not a discount, so it is
   *  excluded. Never negative. */
  get youSaved(): number {
    return Math.max(0, Math.round((this.totalMrp - this.total) * 100) / 100);
  }

  /** Total pieces across all cart lines (e.g. 2 t-shirts + 1 jeans = 3). */
  get totalQuantity(): number {
    return this.cart.reduce((sum, item) => sum + item.quantity, 0);
  }

  /** Total discount from offers across all cart lines (only qualified lines). */
  get offerDiscountTotal(): number {
    return this.cart.reduce(
      (sum, item) => sum + (item.qualified ? item.offerDiscount ?? 0 : 0),
      0
    );
  }

  /** §2.3 — total Owner Discretion Discount across lines (₹). Matches the
   *  backend's per-line round(gross × pct/100) so the bill total is exact. */
  get discretionaryDiscountTotal(): number {
    return this.cart.reduce((sum, item) => {
      const pct = Math.min(100, Math.max(0, item.discretionaryPct ?? 0));
      if (!pct) return sum;
      return sum + Math.round(item.unitPrice * item.quantity * (pct / 100) * 100) / 100;
    }, 0);
  }

  // ─── Per-line effective discount (display-only) ──────────────────
  //
  // The customer needs to see what their actual saving is on each
  // individual item — "20% off this jacket" feels more tangible than
  // a single line at the bottom that says "−₹860 on the whole bill".
  //
  // There's no per-line discount *input* though; the cashier still
  // types a single bill-level figure (₹ or %). We just back-compute
  // what share of that bill discount belongs to each line and present
  // it as a %. The share is weighted by the line's post-offer taxable
  // value, matching what the backend does at persistence time.

  /** Line gross (pre-discount) — what the shelf price says × qty. */
  getLineGross(item: CartItem): number {
    return item.unitPrice * item.quantity;
  }

  /**
   * Total rupee reduction applied to a line: the offer discount plus the
   * apportioned share of the bill-level manual discount & round-off. This
   * is what the customer actually saves on this particular item.
   *
   * Locked lines (`excludeFromDiscount`) short-circuit after the offer —
   * they don't absorb any share of the cashier's ₹/% entry or round-off.
   */
  getLineDiscountAmount(item: CartItem): number {
    const gross = this.getLineGross(item);
    const offerDisc =
      item.qualified && item.offerDiscount ? item.offerDiscount : 0;

    // §2.3 — per-line Owner Discretion Discount (OD%), applied on the line gross
    // using the SAME formula as `discretionaryDiscountTotal` so the sum of line
    // totals stays exact against the bill. It's an independent top-up (the bill
    // total subtracts it separately), so it also applies to discount-locked
    // lines — hence it's added before the excludeFromDiscount short-circuit.
    const pct = Math.min(100, Math.max(0, item.discretionaryPct ?? 0));
    const discretionaryDisc = pct
      ? Math.round(gross * (pct / 100) * 100) / 100
      : 0;

    if (item.excludeFromDiscount) {
      return Math.min(gross, offerDisc + discretionaryDisc);
    }

    const postOffer = gross - offerDisc;

    // `this.discount` (getter) already includes resolvedDiscount + roundOff.
    const billLevel = this.discount;
    if (billLevel === 0 || this.discountBase <= 0) {
      return Math.min(gross, offerDisc + discretionaryDisc);
    }

    const ratio = billLevel / this.discountBase;
    const apportioned = postOffer * ratio;
    // Clamp the total line reduction to the gross — a stray rounding
    // error can't flip a line total negative.
    return Math.min(gross, offerDisc + discretionaryDisc + apportioned);
  }

  /** Effective discount on this line as a percentage of its gross. */
  getLineDiscountPercent(item: CartItem): number {
    const gross = this.getLineGross(item);
    if (gross <= 0) return 0;
    return (this.getLineDiscountAmount(item) / gross) * 100;
  }

  /** Line total after every applicable discount — what the customer pays for it. */
  getLineTotal(item: CartItem): number {
    return Math.max(
      0,
      this.getLineGross(item) - this.getLineDiscountAmount(item)
    );
  }

  /**
   * The base that the cashier's manual discount is applied against.
   *
   * This is the sum of post-offer taxable value across lines that are
   * *eligible* for the manual discount — i.e. excluding any line the
   * cashier locked with `excludeFromDiscount`. Locked lines keep their
   * offer reduction but don't absorb any share of the ₹/% entry or the
   * round-off.
   *
   * Consequences:
   *  - Typing "20%" at the counter means 20% of the UNLOCKED base, not
   *    20% of the whole bill — matches cashier intuition ("don't stack
   *    20% on the ones that already have 20%").
   *  - The amount-mode max clamps to what's actually discountable, so
   *    a stray high value can't over-discount.
   *  - Apportioning per-line discounts uses this as the denominator so
   *    the sum-of-lines reduction exactly equals the bill-level total.
   */
  get discountBase(): number {
    return this.cart.reduce((sum, item) => {
      if (item.excludeFromDiscount) return sum;
      const gross = item.unitPrice * item.quantity;
      const offerDisc =
        item.qualified && item.offerDiscount ? item.offerDiscount : 0;
      return sum + Math.max(0, gross - offerDisc);
    }, 0);
  }

  /**
   * Toggle the "exclude from bill discount" flag on a cart line. Also
   * marks the lock as manually touched so subsequent offer evaluations
   * don't clobber the cashier's choice.
   */
  toggleLineDiscountLock(item: CartItem): void {
    item.excludeFromDiscount = !item.excludeFromDiscount;
    item.discountLockTouched = true;
  }

  /**
   * Manual discount resolved to a rupee amount, regardless of input mode.
   * Capped at the discount base so a stray "100%" or overshoot can't flip
   * the bill negative. Rounded to whole rupees — fractional discounts are
   * not a thing at the counter.
   */
  get resolvedDiscount(): number {
    const v = this.discountValue ?? 0;
    if (v <= 0) return 0;
    const raw =
      this.discountMode === 'percent' ? (this.discountBase * v) / 100 : v;
    return Math.min(this.discountBase, Math.round(raw));
  }

  /**
   * Whole-bill payable after offers, per-line owner (discretionary) discount,
   * and manual discount, *before* round-off. This is what round-up/round-down
   * snaps to the nearest ₹10, so it MUST match every reduction that `total`
   * applies — in particular `discretionaryDiscountTotal`, which `total`
   * subtracts. If a reduction is left out here, the round suggestion is
   * computed against a base higher than the real payable: the suggested
   * round-off stops tracking that discount and clicking it lands the total on
   * a non-multiple of 10. It also needs the full bill (including locked lines),
   * not just the discountable base, or the target would exclude locked items.
   */
  get payableBeforeRound(): number {
    return Math.max(
      0,
      this.subtotal - this.offerDiscountTotal - this.discretionaryDiscountTotal - this.resolvedDiscount - (this.specialDiscount ?? 0) - this.loyaltyDiscount
    );
  }

  /**
   * How much would be waived to round *down* to the nearest ₹10. Always
   * an integer (cashiers think in whole rupees), and always ≤ 9. Zero
   * when the payable is already a clean multiple of 10.
   */
  get roundDownAmount(): number {
    const p = Math.round(this.payableBeforeRound);
    return p % 10;
  }

  /**
   * How much would be added to round *up* to the nearest ₹10. Integer,
   * always ≤ 9. Zero when already clean.
   */
  get roundUpAmount(): number {
    const p = Math.round(this.payableBeforeRound);
    const tail = p % 10;
    return tail === 0 ? 0 : 10 - tail;
  }

  /**
   * Live round-off value derived from `roundMode`. Positive = waived (down),
   * negative = surcharge (up). Re-computed on every change detection pass,
   * so edits to the cart or manual discount automatically keep the rounding
   * glued to the current payable.
   */
  get roundOff(): number {
    if (this.roundMode === 'down') return this.roundDownAmount;
    if (this.roundMode === 'up') return -this.roundUpAmount;
    return 0;
  }

  /**
   * Combined reduction applied to the bill: manual discount + round-off.
   * Can be slightly negative when the cashier chose "round up" — in that
   * case the sale total goes *above* the post-discount payable to land on
   * a multiple of ₹10 (the customer pays a tiny surcharge, e.g. ₹7, so the
   * total becomes a clean ₹2760 instead of ₹2753).
   */
  /**
   * Points the customer may redeem = balance − the minimum that must always
   * stay in the account. Only the excess is spendable (not "all once eligible").
   */
  get loyaltyRedeemable(): number {
    return Math.max(0, (this.selectedCustomer?.loyaltyPoints ?? 0) - this.loyaltyMinRedeem);
  }

  /** Rs. value of loyalty points being redeemed (capped at the redeemable excess). */
  get loyaltyDiscount(): number {
    const pts = this.loyaltyPointsRedeem ?? 0;
    if (pts <= 0) return 0;
    const clamped = Math.min(pts, this.loyaltyRedeemable);
    return clamped * this.loyaltyRedemptionValue;
  }

  /** Non-loyalty discount (manual + special + round-off). Sent as discountAmount to backend. */
  get manualDiscount(): number {
    return this.resolvedDiscount + this.roundOff + (this.specialDiscount ?? 0);
  }

  /** Total deduction from the bill (all sources combined). Used for display only. */
  get discount(): number {
    return this.manualDiscount + this.loyaltyDiscount;
  }

  /**
   * "Chhota chhod do" — waive the single-digit tail so the customer pays a
   * round ₹10. Computed against the payable *after* the manual discount, so
   * the cashier can stack: first type a ₹200 discount, then hit round-off
   * to clear the remaining ₹7 tail.
   */
  applyRoundDown(): void {
    this.roundMode = 'down';
    this.reclampTenders();
  }

  /** Round up to the nearest ₹10. */
  applyRoundUp(): void {
    this.roundMode = 'up';
    this.reclampTenders();
  }

  clearRoundOff(): void {
    this.roundMode = 'none';
    this.reclampTenders();
  }

  setDiscountMode(mode: 'amount' | 'percent'): void {
    if (this.discountMode === mode) return;
    this.discountMode = mode;
    // Switching modes: clear the value so a "50" that meant ₹50 doesn't
    // silently become 50%. Also drops the round-off which was computed
    // against the old discount amount.
    this.discountValue = null;
    this.roundMode = 'none';
    this.reclampTenders();
  }

  /**
   * GST component extracted from the inclusive MRPs after discounts.
   *
   * Clothing prices on hang-tags are tax-inclusive (MRP) — the customer
   * pays the shelf price, and GST is already baked into it. We extract
   * the tax portion purely for display and for the backend to persist as
   * `Sale.taxAmount` (needed for GSTR-1 filings).
   *
   *   net = inclusive / (1 + rate)
   *   tax = inclusive − net = inclusive × rate / (1 + rate)
   *
   * The rate is DYNAMIC per line (the Sept-2025 apparel slab), NOT a flat 18%:
   * ≤ ₹2,500 per-unit inclusive → 5%, above → 18%. This mirrors the backend's
   * per-line gstRateForPrice so the shown GST matches what gets persisted.
   */
  get taxAmount(): number {
    return this.cart.reduce((sum, item) => {
      const inclusive = this.getLineTotal(item);
      if (inclusive <= 0 || item.quantity <= 0) return sum;
      const rate = this.gstRateForUnitPrice(inclusive / item.quantity);
      return sum + (inclusive * rate) / (100 + rate);
    }, 0);
  }

  /** Dynamic apparel GST rate (%) for a tax-inclusive unit price: ≤₹2,500 → 5%, above → 18%. */
  private gstRateForUnitPrice(unitInclusive: number): number {
    return unitInclusive > 2500 ? 18 : 5;
  }

  /** GST-line label — a single rate ("5%"), or a range ("5–18%") when the cart mixes slabs. */
  get gstRateLabel(): string {
    const rates = new Set<number>();
    for (const item of this.cart) {
      const inclusive = this.getLineTotal(item);
      if (inclusive <= 0 || item.quantity <= 0) continue;
      rates.add(this.gstRateForUnitPrice(inclusive / item.quantity));
    }
    if (rates.size === 0) return '';
    if (rates.size === 1) return `${[...rates][0]}%`;
    return `${Math.min(...rates)}–${Math.max(...rates)}%`;
  }

  /**
   * What the customer actually pays — no tax is added on top because it's
   * already inside `subtotal`.
   */
  get total(): number {
    return this.subtotal - this.offerDiscountTotal - this.discretionaryDiscountTotal - this.discount;
  }

  // ─── Derived split-tender state ──────────────────────────────────

  /** Sum of amounts already applied to the bill — cash/card/UPI tenders plus
   *  any gift vouchers (vouchers cover the bill like cash). */
  get amountPaid(): number {
    return (
      this.tenders.reduce((sum, t) => sum + t.amount, 0) +
      this.voucherTotal
    );
  }

  /** ₹ value covered by applied gift vouchers. */
  get voucherTotal(): number {
    return Math.round(this.voucherTenders.reduce((s, v) => s + v.amount, 0) * 100) / 100;
  }

  /** ₹ value of the goods being returned in this exchange (selected lines). */
  get exchangeCredit(): number {
    if (!this.exchangeSale) return 0;
    return (
      Math.round(
        this.exchangeItems
          .filter((i) => i.selected)
          .reduce((sum, i) => sum + i.unitPrice * i.quantity, 0) * 100
      ) / 100
    );
  }

  /** True when the returned goods are worth more than the new purchase —
   *  the shop refunds the difference to the customer at the counter. */
  get exchangeRefundOwed(): boolean {
    return this.exchangeCredit > this.total + 0.0001;
  }

  /** Cash to hand back when the return is worth more than the purchase. */
  get refundDue(): number {
    return Math.max(0, Math.round((this.exchangeCredit - this.total) * 100) / 100);
  }

  /** §2.4/bug2 — clearance goods swap freely but only turn into cash on a
   *  Manager's or Owner's say-so. When a clearance line is being returned and
   *  the new items are worth less than the credit, the exchange settles as a
   *  payout. Surfaced here so the cashier sees it while they can still add an
   *  item or fetch a senior, not as a failure at the end of checkout. */
  get exchangeHasClearanceLine(): boolean {
    return this.exchangeItems.some((i) => i.selected && i.quantity > 0 && i.isClearance);
  }

  /** The payout that needs authorising (or covering with more goods). */
  get clearanceRefundBlocked(): boolean {
    return this.exchangeHasClearanceLine && this.refundDue > 0.0001;
  }

  /** §2.4 — the Owner PIN authorising that payout. */
  clearanceOwnerPin = '';

  get clearanceCashOutAuthorised(): boolean {
    return this.clearanceRefundBlocked && this.clearanceOwnerPin.trim().length > 0;
  }

  /** What the customer actually pays = bill total minus the exchange credit
   *  (never below zero — any excess credit becomes a refund instead). */
  get netPayable(): number {
    return Math.max(0, Math.round((this.total - this.exchangeCredit) * 100) / 100);
  }

  /** How much is still owed. Clamped at zero so the UI never shows negative. */
  get remaining(): number {
    return Math.max(0, Math.round((this.netPayable - this.amountPaid) * 100) / 100);
  }

  /**
   * Change due = cash received across all cash tenders minus what those
   * tenders actually applied to the bill. For a typical single-cash flow
   * this is just `cashReceived - remaining`; for split payments it's the
   * total over-tender across every cash entry.
   */
  get changeDue(): number {
    let change = 0;
    for (const t of this.tenders) {
      if (t.method === 'cash' && t.cashReceived != null) {
        change += Math.max(0, t.cashReceived - t.amount);
      }
    }
    return Math.round(change * 100) / 100;
  }

  /** Pending amount defaulted to the remaining balance if the cashier hasn't typed one yet. */
  get effectivePendingAmount(): number {
    return this.pendingAmount != null ? this.pendingAmount : this.remaining;
  }

  get canCheckout(): boolean {
    if (this.cart.length === 0) return false;
    if (this.checkoutLoading) return false;
    // §2.4/bug2 — a clearance-backed exchange settles as cash out only once a
    // Manager or Owner has authorised it with the Owner PIN.
    if (this.clearanceRefundBlocked && !this.clearanceCashOutAuthorised) return false;
    // When a refund is owed netPayable is 0, so no tender is required — the
    // cashier hands the difference back after completing.
    return this.amountPaid + 0.0001 >= this.netPayable;
  }

  // ─── Tender management ──────────────────────────────────────────

  selectPendingMethod(method: 'cash' | 'card' | 'upi'): void {
    this.pendingMethod = method;
    // A QR is only meaningful for the amount and account it was generated for.
    this.upiQr = null;
    // Reset the typed amount so the default (= remaining) kicks in again.
    this.pendingAmount = null;
    // The bank/account identifier only applies to card/UPI — clear it on cash.
    if (method === 'cash') {
      this.pendingIdentifier = '';
    } else {
      // §2.2 — auto-populate the default account for this mode.
      const accounts = this.paymentAccounts[method] || [];
      const def = accounts.find((a) => a.isDefault) || accounts[0];
      this.pendingIdentifier = def ? def.name : '';
    }
  }

  /** §2.4 — accounts the cashier can pick from for the selected card/UPI mode. */
  get pendingAccounts(): { name: string; isDefault: boolean }[] {
    if (this.pendingMethod === 'cash') return [];
    return this.paymentAccounts[this.pendingMethod] || [];
  }

  /**
   * bug3 — the store's UPI collection accounts (VPAs). Distinct from
   * `pendingAccounts` above, which is just a reconciliation label for which
   * bank/gateway a tender landed in and carries no payment address.
   */
  loadUpiVpaAccounts(): void {
    this.api.get<ApiResponse<any[]>>('/pos/upi/accounts').subscribe({
      next: (res) => {
        this.upiVpaAccounts = res.data || [];
        const def = this.upiVpaAccounts.find((a) => a.isDefault) || this.upiVpaAccounts[0];
        this.selectedUpiAccountId = def ? def.id : '';
      },
      error: () => {
        this.upiVpaAccounts = [];
      },
    });
  }

  /** Amount the QR should ask for — what the cashier typed, else what is left. */
  get upiQrAmount(): number {
    return Math.max(0, this.effectivePendingAmount);
  }

  showUpiQr(): void {
    const amount = this.upiQrAmount;
    if (amount <= 0 || this.upiQrLoading) return;
    this.upiQrLoading = true;
    this.api
      .post<ApiResponse<any>>('/pos/upi/qr', {
        amount,
        accountId: this.selectedUpiAccountId || undefined,
        note: this.exchangeSale ? `Exchange vs ${this.exchangeSale.saleNumber}` : undefined,
      })
      .subscribe({
        next: (res) => {
          this.upiQr = res.data;
          this.upiQrLoading = false;
        },
        error: (err) => {
          this.upiQr = null;
          this.upiQrLoading = false;
          this.notify.error(err?.message || 'Could not build the UPI QR');
        },
      });
  }

  /** Regenerate when the cashier switches account, so the QR never lags the
   *  selection and collect into the wrong place. */
  onUpiAccountChange(): void {
    if (this.upiQr) this.showUpiQr();
  }

  hideUpiQr(): void {
    this.upiQr = null;
  }

  /**
   * Add a tender to the sale. For cash the entered amount is treated as
   * "received from customer" — if it exceeds the remaining balance, the
   * tender's `amount` is clamped to remaining and the excess becomes change.
   * Non-cash methods are clamped to remaining silently (over-tender on UPI
   * or card doesn't make sense — it would just get refused by the gateway).
   */
  addTender(): void {
    if (this.remaining <= 0) return;
    const entered = Math.round((this.effectivePendingAmount || 0) * 100) / 100;
    if (!entered || entered <= 0) return;

    if (this.pendingMethod === 'cash') {
      this.tenders.push({
        method: 'cash',
        amount: 0, // set by reclampTenders()
        received: entered,
        cashReceived: entered,
      });
    } else {
      this.tenders.push({
        method: this.pendingMethod,
        amount: 0,
        received: entered,
        identifier: this.pendingIdentifier.trim() || undefined,
      });
    }
    this.reclampTenders();

    // Reset the pending entry so the next add-tender starts fresh.
    // Snap the method back to cash — the remaining balance always defaults to
    // cash because that's the most common "finish the sale" path (customer
    // tapped UPI for part of it, hands over cash for the rest). The cashier
    // can still click Card/UPI explicitly if they need to split further.
    this.pendingAmount = null;
    this.pendingMethod = 'cash';
    this.pendingIdentifier = '';
  }

  /**
   * Re-fit every tender's APPLIED amount to the current bill, in the order they
   * were added. Fixes the "discount entered after tendering" case: when the
   * total drops, the cash that over-covers becomes change instead of staying
   * frozen at the old (higher) applied amount.
   */
  reclampTenders(): void {
    let bill = Math.max(0, Math.round((this.netPayable - this.voucherTotal) * 100) / 100);
    for (const t of this.tenders) {
      const applied = Math.max(0, Math.min(t.received, bill));
      t.amount = Math.round(applied * 100) / 100;
      bill = Math.round((bill - applied) * 100) / 100;
    }
  }

  removeTender(index: number): void {
    this.tenders.splice(index, 1);
    this.reclampTenders();
  }

  /** Look up a voucher by code and apply it, capped at the remaining balance
   *  due (gift vouchers never return cash). */
  addVoucher(): void {
    const code = this.pendingVoucherCode.trim().toUpperCase();
    if (!code) return;
    if (this.voucherTenders.some((v) => v.code === code)) {
      this.notify.warning('That voucher is already applied');
      return;
    }
    // §6.2b — at most 2 vouchers per bill (backend enforces the same cap).
    if (this.voucherTenders.length >= 2) {
      this.notify.warning('A bill can use at most 2 vouchers');
      return;
    }
    if (this.remaining <= 0) {
      this.notify.warning('Nothing left to pay — voucher not needed');
      return;
    }
    this.voucherLookupLoading = true;
    this.api.get<any>(`/vouchers/lookup/${encodeURIComponent(code)}`).subscribe({
      next: (res: any) => {
        this.voucherLookupLoading = false;
        const v = res.data;
        if (!v?.redeemable) {
          this.notify.error(`Voucher ${code} is ${v?.effectiveStatus || 'not redeemable'}`);
          return;
        }
        const balance = Number(v.balance);
        // Apply the lesser of the voucher balance and what's still owed.
        const amount = Math.min(balance, this.remaining);
        this.voucherTenders.push({ code, amount: Math.round(amount * 100) / 100, balance });
        this.pendingVoucherCode = '';
        this.reclampTenders();
      },
      error: (err) => {
        this.voucherLookupLoading = false;
        this.notify.error(err.error?.error || `Voucher ${code} not found`);
      },
    });
  }

  removeVoucher(index: number): void {
    this.voucherTenders.splice(index, 1);
    this.reclampTenders();
  }

  /**
   * Set the pending amount to exactly cover the remaining balance — wired to
   * the "Exact" quick button. After this, clicking "Add" finishes the sale
   * in one step for single-method payments.
   */
  payRemainingInPending(): void {
    this.pendingAmount = this.remaining;
  }

  // §2.3 — Owner Discretion Discount PIN gate.
  hasDiscretionary(): boolean {
    return this.cart.some((i) => (i.discretionaryPct ?? 0) > 0);
  }
  showDiscretionaryPin = false;
  discretionaryOwnerPin = '';

  completeSale(): void {
    if (!this.canCheckout) return;

    // §2.3 — if any line carries a discretionary discount, collect the Owner
    // PIN first (skip when offline — the pct is replayed and re-authorised on
    // sync). The inline prompt calls completeSale() again once the PIN is set.
    if (!this.isOffline && this.hasDiscretionary() && !this.discretionaryOwnerPin) {
      this.showDiscretionaryPin = true;
      return;
    }

    this.checkoutLoading = true;

    const body: any = {
      items: this.cart.map((item) => ({
        barcode: item.barcode,
        quantity: item.quantity,
        agentId: item.agentId || undefined,
        attribution: item.attribution,
        nonReturnable: item.nonReturnable || undefined,
        discretionaryPct: item.discretionaryPct && item.discretionaryPct > 0 ? item.discretionaryPct : undefined,
      })),
      payments: this.tenders.map((t) => ({
        method: t.method,
        amount: t.amount,
        identifier: t.identifier || undefined,
      })),
      channel: this.channel,
      // Idempotency key for this bill — dedups retries and offline re-syncs.
      clientRef: this.offline.newClientRef(),
    };

    // Offline: queue the bill with a temporary number; it syncs when the
    // network returns. §9 — loyalty earn+redeem work offline; vouchers/exchange
    // still don't. The redeemed points are carried on the payload so the total
    // recorded on sync matches what the customer actually paid at the counter.
    if (this.isOffline) {
      const offlineRedeemPts = Math.min(this.loyaltyPointsRedeem ?? 0, this.loyaltyRedeemable);
      const offlineBody = {
        items: body.items,
        payments: body.payments,
        channel: body.channel,
        ...(this.manualDiscount !== 0 ? { discountAmount: this.manualDiscount } : {}),
        ...(this.customerId ? { customerId: this.customerId } : {}),
        ...(this.customerId && offlineRedeemPts > 0 ? { loyaltyPointsRedeem: offlineRedeemPts } : {}),
      };
      const tempNumber = `OFF-${Date.now().toString().slice(-6)}`;
      this.offline.queueSale({
        clientRef: body.clientRef,
        tempNumber,
        createdAt: new Date().toISOString(),
        total: this.netPayable,
        payload: offlineBody,
      });
      this.checkoutLoading = false;
      this.notify.success(`Saved offline as ${tempNumber} — will sync when back online`);
      this.resetCart();
      return;
    }

    if (this.voucherTenders.length > 0) {
      body.vouchers = this.voucherTenders.map((v) => ({ code: v.code, amount: v.amount }));
    }

    // Sent even when negative — round-up surcharges encode as a negative
    // "discount" so the backend total rises to the nearest ₹10.
    if (this.manualDiscount !== 0) body.discountAmount = this.manualDiscount;
    // §12 — send the special-discount portion separately so the Sales detail
    // bill-breakup can itemize it (does not change totals).
    if (this.specialDiscount) body.specialDiscount = this.specialDiscount;
    if (this.customerId) body.customerId = this.customerId;
    // Loyalty points redeemed — separate from manual discount
    const redeemPts = Math.min(this.loyaltyPointsRedeem ?? 0, this.loyaltyRedeemable);
    if (redeemPts > 0) body.loyaltyPointsRedeem = redeemPts;
    // §2.3/§2.4 — the Owner PIN authorising this bill. One secret, so whichever
    // gate asked for it answers for both the discretionary discount and a
    // clearance payout when a bill happens to carry the two together.
    const ownerPin =
      (this.hasDiscretionary() ? this.discretionaryOwnerPin : '') ||
      (this.clearanceCashOutAuthorised ? this.clearanceOwnerPin.trim() : '');
    if (ownerPin) body.ownerPin = ownerPin;

    // §7.2 — the floor baskets this bill came from are marked billed with it.
    if (this.pulledBaskets.length) body.floorBasketIds = this.pulledBaskets.map((b) => b.id);

    // Exchange — returned goods credited against this purchase.
    const returnSelections = this.exchangeSale
      ? this.exchangeItems.filter((i) => i.selected && i.quantity > 0)
      : [];
    if (this.exchangeSale && returnSelections.length > 0) {
      body.exchange = {
        originalSaleId: this.exchangeSale.id,
        returnItems: returnSelections.map((i) => ({
          saleItemId: i.saleItemId,
          quantity: i.quantity,
          condition: i.condition,
        })),
        reasonCode: this.exchangeReasonCode || null,
      };
      // §0: a second exchange on this bill only goes through with the manager
      // approval attached. The backend re-verifies it and records who approved.
      if (this.exchangeOverrideGrant && this.exchangeOverrideBillId === this.exchangeSale.id) {
        body.exchange.overrideGrant = this.exchangeOverrideGrant;
      }
    }

    this.api
      .post<ApiResponse<any>>('/pos/checkout', body)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res: any) => {
          this.checkoutLoading = false;
          const saleId = res.data?.sale?.id || res.data?.id;
          const refund = Number(res?.refund) || 0;
          if (refund > 0) {
            this.notify.success(
              `Exchange done — refund ${this.formatCurrency(refund)} to the customer`
            );
          } else {
            this.notify.success(`Sale completed! ${res.data?.saleNumber || ''}`);
          }
          if (saleId) {
            this.receiptPrint.printReceipt(saleId);
          }
          this.resetCart();
        },
        error: (err) => {
          this.checkoutLoading = false;
          this.notify.error(
            err.error?.error || 'Checkout failed. Please try again.'
          );
        },
      });
  }

  /** §2.3 — confirm the Owner PIN, then resume checkout. */
  confirmDiscretionaryPin(): void {
    if (!this.discretionaryOwnerPin) return;
    this.showDiscretionaryPin = false;
    this.completeSale();
  }

  private resetCart(): void {
    this.cart = [];
    this.pulledBaskets = [];
    this.showDiscretionaryPin = false;
    this.discretionaryOwnerPin = '';
    this.clearanceOwnerPin = '';
    this.discountMode = 'percent';
    this.discountValue = null;
    this.specialDiscount = null;
    this.loyaltyPointsRedeem = null;
    this.roundMode = 'none';
    this.tenders = [];
    this.paymentUnlocked = false;
    this.pendingMethod = 'cash';
    this.pendingAmount = null;
    this.pendingIdentifier = '';
    this.voucherTenders = [];
    this.pendingVoucherCode = '';
    this.channel = 'walkin';
    this.customerId = null;
    this.selectedCustomer = null;
    this.customerSearchQuery = '';
    this.exchangeSale = null;
    this.exchangeItems = [];
    this.exchangeReasonCode = '';
    this.exchangeLookupQuery = '';
    this.showExchangePanel = false;
    this.exchangeMode = 'scan';
    this.exchangeBillCustomer = null;
    this.clearExchangeOverride();
    this.clearExchangeCustomer();
    this.clearExchangeScan();
  }

  closeSearchResults(): void {
    setTimeout(() => {
      this.showSearchResults = false;
    }, 200);
  }

  // ─── Hold / parked bills ──────────────────────────────────────────

  /** Snapshot of everything that makes up the in-progress sale, stored as
   *  freeform JSON in HeldTransaction.cartData and restored on resume. */
  private buildCartSnapshot(): any {
    return {
      // KAN-23: a held bill can be resumed by any login, so it must not carry
      // landing cost; `refreshLandingCosts` puts it back on resume.
      cart: this.cart.map(({ landingCost, floorPrice, ...line }) => line),
      customerId: this.customerId,
      selectedCustomer: this.selectedCustomer,
      defaultAgentId: this.defaultAgentId,
      discountMode: this.discountMode,
      discountValue: this.discountValue,
      specialDiscount: this.specialDiscount,
      roundMode: this.roundMode,
      loyaltyPointsRedeem: this.loyaltyPointsRedeem,
    };
  }

  /** Park the current cart so the cashier can serve another customer and
   *  come back to it. Clears the terminal afterwards. */
  holdCart(): void {
    if (this.cart.length === 0) {
      this.notify.error('Cart is empty — nothing to hold');
      return;
    }
    this.holdLoading = true;
    const body: any = { cartData: this.buildCartSnapshot() };
    if (this.customerId) body.customerId = this.customerId;
    if (this.holdRemarks.trim()) body.notes = this.holdRemarks.trim();
    this.api.post('/pos/hold', body).subscribe({
      next: () => {
        this.holdLoading = false;
        this.notify.success('Bill held');
        this.holdRemarks = '';
        this.resetCart();
        this.loadHeld();
      },
      error: (err) => {
        this.holdLoading = false;
        this.notify.error(err.error?.error || 'Failed to hold bill');
      },
    });
  }

  loadHeld(): void {
    this.api.get<ApiResponse<any[]>>('/pos/held').subscribe({
      next: (res) => (this.heldBills = res.data || []),
      error: () => {},
    });
  }

  openHeldPanel(): void {
    this.loadHeld();
    this.showHeldPanel = true;
  }

  /** Restore a held bill into the terminal. The backend deletes it on resume
   *  so it can't be double-spent. Warns if the current cart has items. */
  resumeHeld(held: any): void {
    if (this.cart.length > 0 &&
        !confirm('Resuming will replace the current cart. Continue?')) {
      return;
    }
    this.api.post<ApiResponse<any>>(`/pos/held/${held.id}/resume`, {}).subscribe({
      next: (res) => {
        const snap = res.data?.cartData || {};
        this.cart = snap.cart || [];
        this.customerId = snap.customerId ?? null;
        this.selectedCustomer = snap.selectedCustomer ?? null;
        this.defaultAgentId = snap.defaultAgentId ?? this.defaultAgentId;
        this.discountMode = snap.discountMode || 'percent';
        this.discountValue = snap.discountValue ?? null;
        this.specialDiscount = snap.specialDiscount ?? null;
        this.roundMode = snap.roundMode || 'none';
        this.loyaltyPointsRedeem = snap.loyaltyPointsRedeem ?? null;
        this.tenders = [];
        this.showHeldPanel = false;
        this.refreshCartOffers();
        this.refreshLandingCosts();
        this.loadHeld();
        this.notify.success('Bill resumed');
      },
      error: (err) => this.notify.error(err.error?.error || 'Failed to resume bill'),
    });
  }

  /**
   * KAN-24: how the line's final unit price (after its own discounts and its
   * share of every bill discount, as checkout apportions them) sits against
   * its floor. Null when the line has no floor. Display only: nothing here
   * gates checkout.
   */
  getFloorGap(item: CartItem): (FloorGap & { floor: number; maxOffMrpPct: number | null }) | null {
    if (item.floorPrice == null || item.quantity <= 0) return null;
    const finalUnit = Math.round((this.getLineTotal(item) / item.quantity) * 100) / 100;
    return {
      ...floorGap(finalUnit, item.floorPrice),
      floor: item.floorPrice,
      // The most off the tag MRP that still keeps the floor (Aamir, KAN-24).
      maxOffMrpPct: maxDiscountOnMrpPct(item.mrp, item.floorPrice),
    };
  }

  /** KAN-23: whether this login sees landing prices at the till. The server
   *  applies the same rule, so this only decides what the screen asks for. */
  get showsLandingCost(): boolean {
    return canSeeLandingCost(this.currentUser?.role);
  }

  // ─── KAN-34: other sizes and colours of a line's article ───
  // Stock viewing only: nothing here ever adds to the bill.

  /** The line whose alternatives are open, by variant. */
  altOpenFor: number | null = null;
  altLoading = false;
  altError: string | null = null;
  alt: ArticleAlternatives | null = null;
  altGrid: AlternativesGrid | null = null;

  /** Owner and Manager only; the server applies the same rule. */
  get showsAlternatives(): boolean {
    return canSeeAlternatives(this.currentUser?.role);
  }

  toggleAlternatives(item: CartItem): void {
    if (this.altOpenFor === item.variantId) {
      this.altOpenFor = null;
      return;
    }
    this.altOpenFor = item.variantId;
    this.alt = null;
    this.altGrid = null;
    this.altError = null;
    if (this.isOffline) {
      this.altError = 'Other sizes need a connection. Billing still works offline.';
      return;
    }
    this.altLoading = true;
    const variantId = item.variantId;
    this.api
      .get<ApiResponse<ArticleAlternatives>>(`/pos/variants/${variantId}/alternatives`)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res) => {
          if (this.altOpenFor !== variantId) return;
          this.altLoading = false;
          this.alt = res.data;
          this.altGrid = alternativesGrid(res.data.variants);
        },
        error: (err) => {
          if (this.altOpenFor !== variantId) return;
          this.altLoading = false;
          this.altError = err?.error?.error || 'Could not load the other sizes.';
        },
      });
  }

  /** KAN-23: fetch the landing price again for lines that came back without
   *  it (a resumed bill). The server decides whether this login gets any. */
  private refreshLandingCosts(): void {
    if (!this.showsLandingCost || this.isOffline) return;
    for (const item of this.cart) {
      if ((item.landingCost != null && item.floorPrice != null) || !item.barcode) continue;
      this.api
        .get<ApiResponse<ProductVariant>>(`/pos/lookup/${encodeURIComponent(item.barcode)}`)
        .pipe(takeUntil(this.destroy$))
        .subscribe({
          next: (res) => {
            if (res.data?.variantId !== item.variantId) return;
            item.landingCost = res.data.landingCost ?? null;
            item.floorPrice = res.data.floorPrice ?? null;
          },
          error: () => {},
        });
    }
  }

  deleteHeld(held: any, event: Event): void {
    event.stopPropagation();
    if (!confirm('Discard this held bill?')) return;
    this.api.delete(`/pos/held/${held.id}`).subscribe({
      next: () => this.loadHeld(),
      error: (err) => this.notify.error(err.error?.error || 'Failed to delete'),
    });
  }

  // ─── Previous bills (recent sales) ────────────────────────────────

  openBillsPanel(): void {
    this.showBillsPanel = true;
    this.billsLoading = true;
    this.api.get<ApiResponse<any[]>>('/sales', { businessDate: this.billsDate, limit: 100 }).subscribe({
      next: (res) => {
        this.recentBills = res.data || [];
        this.billsLoading = false;
      },
      error: () => {
        this.billsLoading = false;
        this.notify.error('Failed to load previous bills');
      },
    });
  }

  reprintBill(sale: any, event: Event): void {
    event.stopPropagation();
    this.receiptPrint.printReceipt(sale.id);
  }

  viewBill(sale: any): void {
    this.router.navigate(['/sales', sale.saleNumber || sale.id]);
  }

  // ─── Exchange ─────────────────────────────────────────────────────

  /** Open the exchange panel. If no bill is loaded yet it shows a
   *  scan/type-bill-number box; the Bills panel can also start one directly. */
  openExchangePanel(): void {
    this.showExchangePanel = true;
  }

  /** Load a previous bill's items for return selection. Accepts a numeric id
   *  or a bill number (e.g. "SL-..."), so it works from the Bills panel and
   *  from a scanned/typed receipt number alike. */
  startExchange(saleIdOrNumber: number | string, preselectSaleItemId?: number): void {
    this.exchangeLoading = true;
    this.api.get<ApiResponse<any>>(`/sales/${saleIdOrNumber}`).subscribe({
      next: (res) => {
        const sale = res.data;
        this.exchangeLoading = false;
        if (!sale) {
          this.notify.error('Bill not found');
          return;
        }

        // Past the Settings return window the server refuses the exchange, so
        // stop here rather than after the cashier has picked and scanned.
        if (sale.returnWindow && !sale.returnWindow.open) {
          this.notify.error(returnWindowClosedMessage('exchange', sale.saleNumber, sale.returnWindow));
          return;
        }

        // §0: stop before anything is picked when this bill has already been
        // exchanged, unless a manager has already approved this very bill.
        const prior = sale.priorExchange || null;
        const approved =
          !!this.exchangeOverrideGrant && this.exchangeOverrideBillId === sale.id;
        if (prior && !approved) {
          this.exchangeBlockedBill = { id: sale.id, saleNumber: sale.saleNumber };
          this.exchangePriorExchange = prior;
          this.exchangeBlockedPreselect = preselectSaleItemId;
          this.exchangeOverrideOpen = false;
          this.exchangeOverrideEmail = '';
          this.exchangeOverridePassword = '';
          this.showBillsPanel = false;
          this.showExchangePanel = true;
          return;
        }

        const items = buildExchangeItems(sale.items, preselectSaleItemId);

        if (items.length === 0) {
          this.notify.error('Nothing left to return on this bill');
          return;
        }
        this.exchangeSale = { id: sale.id, saleNumber: sale.saleNumber };
        this.exchangeItems = items;
        this.exchangeLookupQuery = '';
        this.clearExchangeBlock();
        this.showBillsPanel = false;
        this.showExchangePanel = true;

        // The replacement bill is for the same customer, so carry them across
        // instead of making the cashier find or retype someone the shop already
        // knows. A walk-in bill has no customer: that is the ordinary case, so
        // nothing is prefilled and the flow carries on unchanged. An already
        // chosen customer is never overwritten.
        this.exchangeBillCustomer = sale.customer || null;
        if (sale.customer && !this.selectedCustomer) {
          this.selectCustomer(sale.customer);
        }
      },
      error: (err) => {
        this.exchangeLoading = false;
        this.notify.error(err.error?.error || 'Bill not found');
      },
    });
  }

  lookupExchangeBill(): void {
    const q = this.exchangeLookupQuery.trim();
    if (q) this.startExchange(q);
  }

  /** Debounced customer search for the "by customer" exchange lookup. */
  onExchangeCustomerInput(): void {
    clearTimeout(this.exchangeCustomerTimer);
    const q = this.exchangeCustomerQuery.trim();
    if (q.length < 2) {
      this.exchangeCustomerResults = [];
      return;
    }
    this.exchangeCustomerTimer = setTimeout(() => {
      this.exchangeCustomerSearching = true;
      this.api.get<ApiResponse<any[]>>('/customers/search', { query: q }).subscribe({
        next: (res) => {
          this.exchangeCustomerResults = res.data || [];
          this.exchangeCustomerSearching = false;
        },
        error: () => {
          this.exchangeCustomerResults = [];
          this.exchangeCustomerSearching = false;
        },
      });
    }, 250);
  }

  /** Pick a customer and load their recent bills to choose one to exchange. */
  pickExchangeCustomer(c: any): void {
    this.exchangePickedCustomer = c;
    this.exchangeCustomerResults = [];
    this.exchangeCustomerBills = [];
    this.exchangeLoading = true;
    this.api.get<ApiResponse<any[]>>('/sales', { customerId: c.id, limit: 25 }).subscribe({
      next: (res) => {
        this.exchangeCustomerBills = res.data || [];
        this.exchangeLoading = false;
        if (this.exchangeCustomerBills.length === 0) {
          this.notify.error('No bills found for this customer');
        }
      },
      error: () => {
        this.exchangeCustomerBills = [];
        this.exchangeLoading = false;
      },
    });
  }

  clearExchangeCustomer(): void {
    this.exchangePickedCustomer = null;
    this.exchangeCustomerBills = [];
    this.exchangeCustomerQuery = '';
    this.exchangeCustomerResults = [];
  }

  /** Scan the returned product's barcode; finds which past bill(s) it came
   *  from so the cashier can pick one and start the exchange. */
  scanExchangeItem(): void {
    const code = this.exchangeScanQuery.trim();
    if (!code) return;
    this.exchangeLoading = true;
    this.exchangeScanned = true;
    this.api.get<ApiResponse<any>>(`/sales/returnable/${encodeURIComponent(code)}`).subscribe({
      next: (res) => {
        this.exchangeLoading = false;
        this.exchangeScanVariant = res.data?.variant || null;
        this.exchangeScanResults = res.data?.candidates || [];
        this.exchangeScanQuery = '';
        if (this.exchangeScanResults.length === 0) {
          this.notify.error('No returnable bill found for that item');
        }
      },
      error: (err) => {
        this.exchangeLoading = false;
        this.exchangeScanResults = [];
        this.exchangeScanVariant = null;
        this.notify.error(err.error?.error || 'Item not found');
      },
    });
  }

  /** Open the exchange for a scanned candidate, pre-selecting that line. */
  startExchangeFromCandidate(c: any): void {
    this.startExchange(c.saleId, c.saleItemId);
  }

  clearExchangeScan(): void {
    this.exchangeScanQuery = '';
    this.exchangeScanResults = [];
    this.exchangeScanVariant = null;
    this.exchangeScanned = false;
  }

  clampExchangeQty(item: { quantity: number; available: number }): void {
    if (!item.quantity || item.quantity < 1) item.quantity = 1;
    if (item.quantity > item.available) item.quantity = item.available;
  }

  // ─── §0 one exchange per bill: the manager override ───────────────

  /** Reveal the approval form. Deliberately a second, deliberate action. */
  openExchangeOverride(): void {
    this.exchangeOverrideOpen = true;
  }

  /**
   * A manager or owner signs off on a second exchange with their own
   * credentials, not the shared Owner PIN, so the approval carries a name. The
   * backend hands back a short-lived grant scoped to this one bill; that grant,
   * never the password, is what travels on to checkout and gets recorded.
   */
  submitExchangeOverride(): void {
    const bill = this.exchangeBlockedBill;
    if (!bill || this.exchangeOverrideVerifying) return;
    const approverEmail = this.exchangeOverrideEmail.trim();
    const approverPassword = this.exchangeOverridePassword;
    if (!approverEmail || !approverPassword) {
      this.notify.error('Enter the manager or owner email and password');
      return;
    }

    this.exchangeOverrideVerifying = true;
    this.api
      .post<ApiResponse<any>>(`/sales/${bill.id}/exchange-override`, {
        approverEmail,
        approverPassword,
      })
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res) => {
          this.exchangeOverrideVerifying = false;
          this.exchangeOverrideGrant = res.data?.grant || null;
          this.exchangeOverrideApprover = res.data?.approverName || null;
          this.exchangeOverrideBillId = bill.id;
          // The password has done its job. Nothing keeps it after this point.
          this.exchangeOverridePassword = '';
          this.exchangeOverrideEmail = '';
          this.notify.success(`Second exchange approved by ${this.exchangeOverrideApprover}`);
          const preselect = this.exchangeBlockedPreselect;
          this.startExchange(bill.id, preselect);
        },
        error: (err) => {
          this.exchangeOverrideVerifying = false;
          this.exchangeOverridePassword = '';
          this.notify.error(err.error?.error || 'Approval failed');
        },
      });
  }

  /** Back out of the blocked bill without approving anything. */
  dismissExchangeBlock(): void {
    this.clearExchangeBlock();
  }

  private clearExchangeBlock(): void {
    this.exchangeBlockedBill = null;
    this.exchangePriorExchange = null;
    this.exchangeBlockedPreselect = undefined;
    this.exchangeOverrideOpen = false;
    this.exchangeOverrideEmail = '';
    this.exchangeOverridePassword = '';
    this.exchangeOverrideVerifying = false;
  }

  private clearExchangeOverride(): void {
    this.clearExchangeBlock();
    this.exchangeOverrideGrant = null;
    this.exchangeOverrideBillId = null;
    this.exchangeOverrideApprover = null;
  }

  /** Drop the whole exchange — back to a plain sale. */
  cancelExchange(): void {
    this.exchangeSale = null;
    this.exchangeItems = [];
    this.exchangeReasonCode = '';
    this.exchangeLookupQuery = '';
    this.showExchangePanel = false;
    this.exchangeBillCustomer = null;
    this.clearExchangeOverride();
    this.clearExchangeCustomer();
    this.clearExchangeScan();
  }

  heldCustomerName(held: any): string {
    const c = held?.customer;
    if (!c) return 'Walk-in';
    return `${c.firstName || ''} ${c.lastName || ''}`.trim() || 'Walk-in';
  }

  cartSnapshotCount(held: any): number {
    const items = held?.cartData?.cart;
    return Array.isArray(items) ? items.reduce((n, i) => n + (i.quantity || 0), 0) : 0;
  }

  formatCurrency(value: number): string {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: 'INR',
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    }).format(value);
  }

  getLoyaltyTierColor(tier: string | null | undefined): string {
    switch ((tier || '').toLowerCase()) {
      case 'platinum': return 'bg-purple-500/20 text-purple-400';
      case 'gold': return 'bg-yellow-500/20 text-yellow-400';
      case 'silver': return 'bg-gray-400/20 text-gray-300';
      case 'bronze': return 'bg-amber-500/20 text-amber-400';
      default: return 'bg-surface-container-high text-on-surface-variant';
    }
  }

  /** Prisma Decimal fields arrive as strings over JSON — coerce for display. */
  toNum(value: unknown): number {
    return Number(value) || 0;
  }

  formatNumber(value: number): string {
    return new Intl.NumberFormat('en-IN').format(value);
  }

  getVariantLabel(variant: ProductVariant): string {
    const parts: string[] = [];
    if (variant.size) parts.push(variant.size);
    if (variant.color) parts.push(variant.color);
    return parts.join(' / ');
  }

  getItemVariantLabel(item: CartItem): string {
    const parts: string[] = [];
    if (item.size) parts.push(item.size);
    if (item.color) parts.push(item.color);
    return parts.join(' / ');
  }
}
