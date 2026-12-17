import { Component, OnInit, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { colourThenSize } from '@clothing-erp/shared';
import { Subject, takeUntil, debounceTime, distinctUntilChanged, switchMap, of } from 'rxjs';
import { ApiService } from '../../core/services/api.service';
import { NotificationService } from '../../core/services/notification.service';
import { LabelPrintService } from '../../shared/label-print.service';
import { PageHeaderComponent } from '../../shared/page-header/page-header.component';
import { VendorPickerComponent } from '../vendors/vendor-picker.component';

interface BarcodeItem {
  variantId: number;
  sku: string;
  productName: string;
  variantLabel: string;
  price: number;
  mrp?: number;
  lotCode?: string;
  copies: number;
}

interface VariantSearchResult {
  variantId?: number;
  id?: number;
  sku: string;
  size?: string;
  color?: string;
  price?: number;      // POS charge price (MRP, or clearance price) — not the label price
  salePrice?: number;  // §13.3 display Sale Price for the barcode label
  clearance?: boolean;
  mrp?: number;
  mrpOverride?: number | string | null;
  lotCode?: string | null;
  productName?: string;
  brand?: string;
  barcode?: string;
  stock?: number;
  product?: { name: string; basePrice: number; mrp?: number | string | null };
}

/** KAN-29: an article from GET /products, with each size's stock at this branch. */
interface ArticleVariant {
  id: number;
  sku: string;
  barcode?: string | null;
  size: string;
  color: string;
  stock: number;
  priceOverride?: number | string | null;
  mrpOverride?: number | string | null;
  clearanceFlag?: boolean;
  clearancePrice?: number | string | null;
  lotCode?: string | null;
}
interface Article {
  id: number;
  articleCode: string;
  name: string;
  basePrice: number | string;
  mrp?: number | string | null;
  brand?: { name: string } | null;
  stockQuantity: number;
  variants: ArticleVariant[];
}

interface ApiResponse<T> {
  success: boolean;
  data: T;
}

@Component({
  selector: 'app-barcodes',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, PageHeaderComponent, VendorPickerComponent],
  templateUrl: './barcodes.component.html',
})
export class BarcodesComponent implements OnInit, OnDestroy {
  private destroy$ = new Subject<void>();
  private searchSubject = new Subject<string>();

  queue: BarcodeItem[] = [];
  searchQuery = '';
  searchResults: VariantSearchResult[] = [];
  showResults = false;
  searching = false;
  printing = false;

  // Direct barcode lookup
  barcodeInput = '';

  // Browse & filter (like history page)
  showBrowse = false;
  browseSearch = '';
  browseLotCode = '';
  browseVendorId: number | null = null;
  browseStartDate = '';
  browseEndDate = '';
  browseType = 'purchase';
  // §Barcodes — default to only variants that currently have on-hand stock, so
  // sold-through items don't clutter the label browser with stale purchases.
  browseInStockOnly = true;
  browseResults: any[] = [];
  browseLoading = false;
  browseTotal = 0;
  private browseTimer: any = null;

  // ─── KAN-29: print by article ───
  articleQuery = '';
  articles: Article[] = [];
  articleLoading = false;
  articleSearched = false;
  private articleTimer: ReturnType<typeof setTimeout> | null = null;
  private openArticles = new Set<number>();
  private picked = new Set<number>();
  copiesFor: Record<number, number> = {};
  matchStockFor: Record<number, boolean> = {};

  constructor(
    private api: ApiService,
    private notification: NotificationService,
    private labelPrint: LabelPrintService
  ) {}

  ngOnInit(): void {
    this.searchSubject
      .pipe(
        debounceTime(300),
        distinctUntilChanged(),
        switchMap((query) => {
          if (!query || query.length < 2) {
            this.searchResults = [];
            this.showResults = false;
            return of(null);
          }
          this.searching = true;
          return this.api.get<ApiResponse<VariantSearchResult[]>>('/pos/products/search', { q: query });
        }),
        takeUntil(this.destroy$)
      )
      .subscribe({
        next: (res) => {
          if (res) {
            this.searchResults = res.data ?? [];
            this.showResults = this.searchResults.length > 0;
          }
          this.searching = false;
        },
        error: () => (this.searching = false),
      });
  }

  // ─── KAN-29: print by article ───────────────────────────────────

  /** Articles in stock matching the code, name, brand, SKU or barcode typed. */
  onArticleSearch(term: string): void {
    if (this.articleTimer) clearTimeout(this.articleTimer);
    const q = (term || '').trim();
    if (!q) {
      this.articles = [];
      this.articleSearched = false;
      return;
    }
    this.articleTimer = setTimeout(() => {
      this.articleLoading = true;
      this.api
        .get<ApiResponse<Article[]>>('/products', { search: q, inStock: true, limit: 20 })
        .pipe(takeUntil(this.destroy$))
        .subscribe({
          next: (res) => {
            if (this.articleQuery.trim() !== q) return;
            // KAN-37: each article's sizes listed (and queued) colour by colour.
            this.articles = (res.data ?? []).map((a) => ({ ...a, variants: colourThenSize(a.variants) }));
            this.articleSearched = true;
            this.articleLoading = false;
            // One match (an exact article code): open it straight away.
            if (this.articles.length === 1) this.openArticle(this.articles[0]);
          },
          error: () => (this.articleLoading = false),
        });
    }, 300);
  }

  isOpen(a: Article): boolean {
    return this.openArticles.has(a.id);
  }

  toggleArticle(a: Article): void {
    if (this.isOpen(a)) this.openArticles.delete(a.id);
    else this.openArticle(a);
  }

  private openArticle(a: Article): void {
    this.openArticles.add(a.id);
    this.copiesFor[a.id] ??= 1;
  }

  isPicked(v: ArticleVariant): boolean {
    return this.picked.has(v.id);
  }

  pick(v: ArticleVariant, on: boolean): void {
    if (on) this.picked.add(v.id);
    else this.picked.delete(v.id);
  }

  private inStock(a: Article): ArticleVariant[] {
    return a.variants.filter((v) => v.stock > 0);
  }

  allSelected(a: Article): boolean {
    const sizes = this.inStock(a);
    return sizes.length > 0 && sizes.every((v) => this.picked.has(v.id));
  }

  selectAll(a: Article, on: boolean): void {
    for (const v of this.inStock(a)) this.pick(v, on);
  }

  selectedCount(a: Article): number {
    return a.variants.filter((v) => this.picked.has(v.id)).length;
  }

  /**
   * Queue the ticked sizes: the same copies for each, or one label per piece
   * when "One label per piece in stock" is on. A size already queued has its
   * copies raised, never duplicated. Prices follow the label rules above: the
   * Sale Price (clearance price on a clearance size) and the tag MRP.
   */
  addArticle(a: Article): void {
    const perSize = Math.max(1, Math.min(500, Math.floor(Number(this.copiesFor[a.id]) || 1)));
    let added = 0;
    for (const v of a.variants) {
      if (!this.picked.has(v.id)) continue;
      const copies = this.matchStockFor[a.id] ? Math.max(1, v.stock) : perSize;
      const existing = this.queue.find((i) => i.variantId === v.id);
      if (existing) {
        existing.copies += copies;
      } else {
        this.queue.push({
          variantId: v.id,
          sku: v.barcode || v.sku,
          productName: a.name,
          variantLabel: [v.size, v.color].filter(Boolean).join(' / '),
          price: Number(
            v.clearanceFlag && v.clearancePrice != null ? v.clearancePrice : v.priceOverride ?? a.basePrice ?? 0
          ),
          mrp: v.mrpOverride != null ? Number(v.mrpOverride) : a.mrp != null ? Number(a.mrp) : undefined,
          lotCode: v.lotCode ?? undefined,
          copies,
        });
      }
      this.picked.delete(v.id);
      added++;
    }
    if (added) this.notification.success(`${a.articleCode}: ${added} size${added === 1 ? '' : 's'} added to the queue`);
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  onSearchInput(event: Event): void {
    const value = (event.target as HTMLInputElement).value;
    this.searchQuery = value;
    this.searchSubject.next(value);
  }

  onBarcodeLookup(): void {
    if (!this.barcodeInput.trim()) return;
    const sku = this.barcodeInput.trim();

    this.api
      .get<ApiResponse<VariantSearchResult[]>>('/pos/products/search', { q: sku })
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res) => {
          const results = res.data ?? [];
          const match = results.find((v) => v.sku === sku);
          if (match) {
            this.addToQueue(match);
          } else if (results.length > 0) {
            this.addToQueue(results[0]);
          } else {
            this.notification.warning('No product found for barcode: ' + sku);
          }
          this.barcodeInput = '';
        },
        error: () => this.notification.error('Lookup failed'),
      });
  }

  selectVariant(variant: VariantSearchResult): void {
    this.addToQueue(variant);
    this.closeSearch();
  }

  private addToQueue(variant: VariantSearchResult): void {
    const vid = variant.variantId || variant.id!;
    const existing = this.queue.find((i) => i.variantId === vid);
    if (existing) {
      existing.copies++;
      return;
    }

    const parts: string[] = [];
    if (variant.size) parts.push(variant.size);
    if (variant.color) parts.push(variant.color);

    this.queue.push({
      variantId: vid,
      sku: variant.barcode || variant.sku,
      productName: variant.productName || variant.product?.name || 'Unknown',
      variantLabel: parts.join(' / ') || '',
      // §13.3/§2.4 — the label prints the display Sale Price on a normal line
      // (NOT the MRP the POS charges), and the fixed clearance price on a
      // clearance line (where `variant.price` is the clearance price).
      price: variant.clearance ? Number(variant.price)
        : variant.salePrice != null ? Number(variant.salePrice)
        : variant.product?.basePrice != null ? Number(variant.product.basePrice)
        : variant.price || 0,
      mrp: variant.mrpOverride != null ? Number(variant.mrpOverride)
        : variant.mrp != null ? Number(variant.mrp)
        : variant.product?.mrp != null ? Number(variant.product.mrp) : undefined,
      lotCode: variant.lotCode ?? undefined,
      copies: 1,
    });

  }

  closeSearch(): void {
    this.searchQuery = '';
    this.searchResults = [];
    this.showResults = false;
  }

  removeFromQueue(index: number): void {
    this.queue.splice(index, 1);
  }

  updateCopies(index: number, event: Event): void {
    const value = Number((event.target as HTMLInputElement).value);
    if (value > 0) {
      this.queue[index].copies = value;
    }
  }

  get totalStickers(): number {
    return this.queue.reduce((sum, item) => sum + item.copies, 0);
  }

  get expandedQueue(): BarcodeItem[] {
    const expanded: BarcodeItem[] = [];
    for (const item of this.queue) {
      for (let i = 0; i < item.copies; i++) {
        expanded.push(item);
      }
    }
    return expanded;
  }

  printBarcodes(): void {
    if (this.queue.length === 0 || this.printing) return;

    const items = this.queue.map((item) => ({
      sku: item.sku,
      productName: item.productName,
      variantLabel: item.variantLabel || undefined,
      price: item.price,
      mrp: item.mrp,
      lotCode: item.lotCode,
      copies: item.copies,
    }));

    this.printing = true;
    // With no profileId/templateId supplied, the backend picks the branch's
    // default printer profile and its default template. For 'browser'
    // transport, LabelPrintService streams the bytes over WebUSB.
    this.labelPrint.print(items)
      .then((data) => {
        const count = data.labelsPrinted ?? this.totalStickers;
        this.notification.success(`Printed ${count} label(s) via ${data.driver ?? ''}`);
        this.printing = false;
      })
      .catch((err: any) => {
        this.notification.error(err?.message || 'Failed to print labels');
        this.printing = false;
      });
  }

  // ─── Browse & Filter ──────────────────────────────────────

  loadBrowse(): void {
    this.browseLoading = true;
    // §Barcodes — browse CURRENT STOCK (not purchase movements). A variant
    // stocked via adjustment / bulk-generate / stock-take has no purchase
    // movement, so a movements-based browse silently hid it. Listing live
    // inventory shows every in-stock variant regardless of how it was stocked.
    const params: Record<string, string> = {
      page: '1',
      limit: '200',
    };
    if (this.browseInStockOnly) params['stockStatus'] = 'in';
    if (this.browseSearch.trim()) params['search'] = this.browseSearch.trim();
    if (this.browseLotCode.trim()) params['lotCode'] = this.browseLotCode.trim();

    this.api
      .get<any>('/inventory', params)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res) => {
          this.browseResults = res.data || [];
          this.browseTotal = res.meta?.total || 0;
          this.browseLoading = false;
        },
        error: () => {
          this.browseLoading = false;
        },
      });
  }

  onBrowseFilterChange(): void {
    this.loadBrowse();
  }

  onBrowseSearchInput(): void {
    if (this.browseTimer) clearTimeout(this.browseTimer);
    this.browseTimer = setTimeout(() => this.loadBrowse(), 400);
  }

  onBrowseLotInput(): void {
    if (this.browseTimer) clearTimeout(this.browseTimer);
    this.browseTimer = setTimeout(() => this.loadBrowse(), 400);
  }

  onBrowseVendorChange(id: number | null): void {
    this.browseVendorId = id;
    this.loadBrowse();
  }

  /** Current on-hand stock for a browse row (inventory quantity, this branch). */
  browseStock(m: any): number {
    return Number(m?.quantity ?? 0);
  }

  addBrowseResultToQueue(m: any): void {
    const vid = m.variant?.id || m.variantId;
    const existing = this.queue.find((i) => i.variantId === vid);
    if (existing) {
      existing.copies += Math.abs(m.quantity || 1);
      return;
    }

    const v = m.variant;
    const parts: string[] = [];
    if (v?.size) parts.push(v.size);
    if (v?.color) parts.push(v.color);

    this.queue.push({
      variantId: vid,
      sku: v?.barcode || v?.sku || '',
      productName: v?.product?.name || 'Unknown',
      variantLabel: parts.join(' / ') || '',
      // §2.4 — a clearance-flagged variant prints its fixed clearancePrice.
      price: Number(
        v?.clearanceFlag && v?.clearancePrice != null
          ? v.clearancePrice
          : v?.priceOverride || v?.product?.basePrice || 0
      ),
      mrp: v?.mrpOverride != null ? Number(v.mrpOverride)
        : v?.product?.mrp != null ? Number(v.product.mrp) : undefined,
      // The lot code lives on the movement (m.lotCode) — the variant copy is a
      // denormalized fallback. Prefer the movement's own lot when browsing.
      lotCode: m?.lotCode ?? v?.lotCode ?? undefined,
      copies: Math.abs(m.quantity || 1),
    });
  }

  addAllBrowseResults(): void {
    for (const m of this.browseResults) {
      if (m.quantity > 0) {
        this.addBrowseResultToQueue(m);
      }
    }
    this.notification.success(`Added ${this.browseResults.length} item(s) to queue`);
  }

  toggleBrowse(): void {
    this.showBrowse = !this.showBrowse;
    if (this.showBrowse && this.browseResults.length === 0) {
      this.loadBrowse();
    }
  }

  formatCurrency(value: number): string {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: 'INR',
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    }).format(value);
  }
}
