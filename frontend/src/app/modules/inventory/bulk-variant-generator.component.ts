import { Component, EventEmitter, Input, OnChanges, OnInit, Output, SimpleChanges } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ApiService } from '../../core/services/api.service';
import { NotificationService } from '../../core/services/notification.service';
import { VendorPickerComponent } from '../vendors/vendor-picker.component';

type SizeMode = 'master' | 'alpha' | 'numeric_even' | 'numeric_odd' | 'custom';
type PricingMode = 'flat' | 'step';

interface SizeOption {
  id: number;
  name: string;
}

export interface ColorOption {
  id: number;
  name: string;
  hex?: string | null;
}

interface PreviewRow {
  size: string;
  color: string;
  sku: string;
  price: number; // sale price
  mrp: number;   // list price (MRP)
  initialStock: number;
  include: boolean;
  key: string; // size|color for tracking
}

const ALPHA_SIZES = ['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL', '4XL', '5XL'];

@Component({
  selector: 'app-bulk-variant-generator',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, VendorPickerComponent],
  templateUrl: './bulk-variant-generator.component.html',
})
export class BulkVariantGeneratorComponent implements OnInit, OnChanges {
  /** If set, the generator will POST directly to that product's bulk endpoint. */
  @Input() productId: number | null = null;
  /** Brand name, used for the SKU base preview (optional). */
  @Input() brandName = '';
  /** Product name, used for the SKU base preview (optional). */
  @Input() productName = '';
  /** Default base price to pre-fill (usually the product's basePrice = Sale Price). */
  @Input() defaultPrice: number | null = null;
  /**
   * Default MRP from the left panel. When provided (flat pricing), each line's
   * MRP is SEEDED from this value once — never derived from the Sale Price. This
   * keeps MRP authoritative (Sale = MRP − 10% is computed in the parent, not here)
   * so an imported/clearance MRP that isn't exactly Sale + 10% survives intact.
   */
  @Input() defaultMrp: number | null = null;
  /** Cost price from the product — used for margin calculation. */
  @Input() costPrice: number | null = null;
  /** Landing price from the product — used for margin calculation. */
  @Input() landingPrice: number | null = null;
  /**
   * Shared color palette loaded by the parent. Passed in (rather than
   * fetched here) so the "+ New Color" flow in the parent can mutate one
   * list and both pickers see it immediately via input binding.
   */
  @Input() availableColors: ColorOption[] = [];

  @Output() variantsGenerated = new EventEmitter<void>();
  /** Emitted when running in inline/create mode (no productId) — gives the
   *  caller the list of variants to attach to the product-create payload. */
  @Output() previewChange = new EventEmitter<Array<{ size: string; color: string; mrpOverride?: number; priceOverride?: number; sku?: string; initialStock?: number }>>();
  /**
   * Fired when the cashier taps "+ New Color". The parent owns the
   * inline-add form and the API call, then mutates `availableColors`
   * so we re-render without any coupling.
   */
  @Output() requestNewColor = new EventEmitter<void>();
  /** Emitted after a color is created inline so the parent can update its list. */
  @Output() colorCreated = new EventEmitter<ColorOption>();

  expanded = false;

  // Default to the user-managed master list — the primary way to pick sizes for
  // kids/infant stock where bands (3-6M, 3-9M overlapping, 1Y…) live in Settings.
  sizeMode: SizeMode = 'master';
  alphaStart = 'S';
  alphaEnd = 'XL';
  numericStart = 10;
  numericEnd = 44;
  customSizes = '';

  /** Sizes from the master list (Settings → Sizes), in the user's chosen order. */
  masterSizes: SizeOption[] = [];
  /** Names the user ticked from the master list. */
  selectedMasterSizes: string[] = [];

  /** Names of colors the cashier picked (subset of `availableColors` names). */
  colors: string[] = [];

  pricingMode: PricingMode = 'flat';
  flatPrice: number | null = null;
  stepBase: number | null = null;
  stepIncrement: number | null = 0;

  // Default to 1 so variants aren't accidentally created with zero stock; the
  // user can still lower it per line or globally when that's intended.
  initialStock: number | null = 1;
  skuBase = '';
  vendorId: number | null = null;

  sortBy: 'size' | 'color' = 'size';
  marginBase: 'cost' | 'landing' = 'cost';
  // Inline color creation
  addingColor = false;
  newColorName = '';
  newColorHex = '';
  savingColor = false;

  excluded = new Set<string>();
  /** Per-variant stock overrides (key → quantity). Overrides the global initialStock. */
  stockOverrides = new Map<string, number>();
  /** Per-variant Sale Price overrides (key → price). Overrides the computed flat/step price. */
  priceOverrides = new Map<string, number>();
  /** Per-variant MRP overrides (key → mrp). When absent, MRP defaults to sale ÷ 0.9. */
  mrpOverrides = new Map<string, number>();
  generating = false;

  readonly alphaSizes = ALPHA_SIZES;

  constructor(
    private api: ApiService,
    private notification: NotificationService
  ) {}

  ngOnInit(): void {
    if (this.defaultPrice !== null) {
      this.flatPrice = this.defaultPrice;
      this.stepBase = this.defaultPrice;
    }
    this.loadMasterSizes();
  }

  private loadMasterSizes(): void {
    this.api.get<any>('/sizes').subscribe({
      next: (res: any) => {
        this.masterSizes = (res.data ?? []).map((s: any) => ({ id: s.id, name: s.name }));
      },
      error: () => {
        this.masterSizes = [];
      },
    });
  }

  // ─── Master size selection ──────────────────────────

  isMasterSizeSelected(name: string): boolean {
    return this.selectedMasterSizes.some((s) => s.toLowerCase() === name.toLowerCase());
  }

  toggleMasterSize(name: string): void {
    const idx = this.selectedMasterSizes.findIndex((s) => s.toLowerCase() === name.toLowerCase());
    if (idx >= 0) this.selectedMasterSizes.splice(idx, 1);
    else this.selectedMasterSizes.push(name);
    this.onInputChange();
  }

  /**
   * The generator's prices follow the Pricing section's Sale Price until
   * somebody types in the generator's own price box. Deciding that by comparing
   * against the previous Sale Price broke whenever the Sale Price field was
   * emptied on the way to a new value: the empty step was skipped, so the
   * generator kept the last digit left standing (₹9 out of ₹999) and never
   * followed again (KAN-36).
   */
  flatFollowsSalePrice = true;
  stepFollowsSalePrice = true;

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['defaultPrice']) {
      if (this.flatFollowsSalePrice) this.flatPrice = this.defaultPrice;
      if (this.stepFollowsSalePrice) this.stepBase = this.defaultPrice;
    }
  }

  /** Typing a price here stops it following the Sale Price; emptying the box resumes it. */
  onFlatPriceEdited(): void {
    this.flatFollowsSalePrice = this.flatPrice == null;
    if (this.flatFollowsSalePrice) this.flatPrice = this.defaultPrice;
    this.onInputChange();
  }

  onStepBaseEdited(): void {
    this.stepFollowsSalePrice = this.stepBase == null;
    if (this.stepFollowsSalePrice) this.stepBase = this.defaultPrice;
    this.onInputChange();
  }

  toggle(): void {
    this.expanded = !this.expanded;
  }

  // ─── Color palette selection ────────────────────────

  isColorSelected(name: string): boolean {
    return this.colors.some((c) => c.toLowerCase() === name.toLowerCase());
  }

  toggleColor(name: string): void {
    const idx = this.colors.findIndex(
      (c) => c.toLowerCase() === name.toLowerCase()
    );
    if (idx >= 0) this.colors.splice(idx, 1);
    else this.colors.push(name);
    this.emitPreviewIfInlineMode();
  }

  removeColor(index: number): void {
    this.colors.splice(index, 1);
    this.emitPreviewIfInlineMode();
  }

  /** Show inline color form right below the color chips. */
  onAddColorClicked(): void {
    this.addingColor = true;
    this.newColorName = '';
    this.newColorHex = '';
  }

  cancelAddColor(): void {
    this.addingColor = false;
    this.newColorName = '';
    this.newColorHex = '';
  }

  saveNewColor(): void {
    const name = this.newColorName.trim();
    if (!name || this.savingColor) return;
    this.savingColor = true;

    const payload: Record<string, string> = { name };
    const hex = this.newColorHex.trim();
    if (hex) {
      payload['hex'] = hex.startsWith('#') ? hex : `#${hex}`;
    }

    this.api.post<any>('/colors', payload).subscribe({
      next: (res: any) => {
        const color: ColorOption = res.data;
        this.colorCreated.emit(color);
        this.cancelAddColor();
        this.savingColor = false;
        this.notification.success(`Color "${color.name}" created`);
      },
      error: (err: any) => {
        this.savingColor = false;
        this.notification.error(err.error?.error || 'Failed to create color');
      },
    });
  }

  /** Lookup helper so the template can render swatch hex by color name. */
  getHexForColor(name: string): string | null {
    const hit = this.availableColors.find(
      (c) => c.name.toLowerCase() === name.toLowerCase()
    );
    return hit?.hex ?? null;
  }

  // ─── Size resolution ────────────────────────────────

  get resolvedSizes(): string[] {
    switch (this.sizeMode) {
      case 'master': {
        // Preserve the user's master ordering regardless of tick order.
        return this.masterSizes
          .map((s) => s.name)
          .filter((name) => this.isMasterSizeSelected(name));
      }
      case 'alpha': {
        const startIdx = ALPHA_SIZES.indexOf(this.alphaStart);
        const endIdx = ALPHA_SIZES.indexOf(this.alphaEnd);
        if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) return [];
        return ALPHA_SIZES.slice(startIdx, endIdx + 1);
      }
      case 'numeric_even': {
        const out: string[] = [];
        const s = Number(this.numericStart);
        const e = Number(this.numericEnd);
        if (isNaN(s) || isNaN(e) || e < s) return [];
        // Start from first even >= s
        let i = s % 2 === 0 ? s : s + 1;
        while (i <= e) {
          out.push(String(i));
          i += 2;
        }
        return out;
      }
      case 'numeric_odd': {
        const out: string[] = [];
        const s = Number(this.numericStart);
        const e = Number(this.numericEnd);
        if (isNaN(s) || isNaN(e) || e < s) return [];
        let i = s % 2 === 1 ? s : s + 1;
        while (i <= e) {
          out.push(String(i));
          i += 2;
        }
        return out;
      }
      case 'custom': {
        return this.customSizes
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
      }
    }
  }

  // ─── Preview rows (cartesian product) ───────────────

  get previewRows(): PreviewRow[] {
    const sizes = this.resolvedSizes;
    const colors = this.colors.length > 0 ? this.colors : [''];

    const rows: PreviewRow[] = [];
    // Build the cartesian product — outer/inner loop order determines default grouping
    const outer = this.sortBy === 'color' && colors.length > 1 ? colors : sizes;
    const inner = this.sortBy === 'color' && colors.length > 1 ? sizes : colors;

    for (let oi = 0; oi < outer.length; oi++) {
      for (const iv of inner) {
        const size = this.sortBy === 'color' && colors.length > 1 ? iv : outer[oi];
        const color = this.sortBy === 'color' && colors.length > 1 ? outer[oi] : iv;
        const sizeIndex = sizes.indexOf(size);
        const sku = this.computeSku(size, color);
        const key = `${size.toLowerCase()}|${color.toLowerCase()}`;
        // Sale Price: per-row override wins, else the flat/step computed price.
        const price = this.priceOverrides.has(key)
          ? this.priceOverrides.get(key)!
          : this.computePrice(sizeIndex);
        // MRP: per-row override wins, else the seeded default (left-panel MRP for
        // flat pricing; ÷ 0.9 fallback only when no MRP was supplied / step mode).
        const mrp = this.mrpOverrides.has(key)
          ? this.mrpOverrides.get(key)!
          : this.defaultMrpFor(price);
        const stock = this.stockOverrides.has(key)
          ? this.stockOverrides.get(key)!
          : (this.initialStock ?? 0);
        rows.push({
          size,
          color,
          sku,
          price,
          mrp,
          initialStock: stock,
          include: !this.excluded.has(key),
          key,
        });
      }
    }
    return rows;
  }

  get includedCount(): number {
    return this.previewRows.filter((r) => r.include).length;
  }

  get totalStock(): number {
    return this.previewRows.filter((r) => r.include).reduce((sum, r) => sum + r.initialStock, 0);
  }

  get totalCostValue(): number {
    const cost = Number(this.costPrice || 0);
    return this.previewRows.filter((r) => r.include).reduce((sum, r) => sum + r.initialStock * cost, 0);
  }

  get totalSellingValue(): number {
    return this.previewRows.filter((r) => r.include).reduce((sum, r) => sum + r.initialStock * r.price, 0);
  }

  private computePrice(sizeIndex: number): number {
    if (this.pricingMode === 'flat') {
      return Number(this.flatPrice || 0);
    }
    const base = Number(this.stepBase || 0);
    const inc = Number(this.stepIncrement || 0);
    return base + inc * sizeIndex;
  }

  /**
   * The default MRP for a line, BEFORE any per-row override.
   * Precedence: left-panel MRP (seeded once, flat pricing) → ÷ 0.9 fallback.
   * We never derive MRP from Sale when a real MRP is available — that would be an
   * auto-calc coupling the two fields, which is exactly what we're avoiding.
   */
  private defaultMrpFor(price: number): number {
    if (this.pricingMode === 'flat' && this.defaultMrp != null && this.defaultMrp > 0) {
      return Math.round(this.defaultMrp);
    }
    // Step pricing (or no MRP supplied): fall back to the Sale = MRP − 10% relation.
    return price > 0 ? Math.round(price / 0.9) : 0;
  }

  private computeSku(size: string, color: string): string {
    const base = this.skuBase.trim();
    if (base) {
      const parts = [base];
      if (size) parts.push(size.toUpperCase());
      if (color) parts.push(color.substring(0, 3).toUpperCase());
      return parts.join('-');
    }
    // Empty → backend will auto-generate
    return '(auto)';
  }

  get marginCostBase(): number | null {
    if (this.marginBase === 'landing' && this.landingPrice && this.landingPrice > 0) {
      return this.landingPrice;
    }
    if (this.costPrice && this.costPrice > 0) {
      return this.costPrice;
    }
    return null;
  }

  computeMargin(sellingPrice: number): number | null {
    const base = this.marginCostBase;
    if (!base || base <= 0 || sellingPrice <= 0) return null;
    return Math.floor(((sellingPrice - base) / base) * 10000) / 100;
  }

  onStockChange(row: PreviewRow, value: number): void {
    const qty = Math.max(0, Math.floor(value || 0));
    this.stockOverrides.set(row.key, qty);
    this.emitPreviewIfInlineMode();
  }

  // MRP and Sale Price are STRICTLY independent per-line overrides — editing one
  // must never move the other. We only seed the OTHER field's override with its
  // CURRENT displayed value (so it stays visually identical and stops drifting
  // via the default MRP = price ÷ 0.9 derivation). Margin is derived/displayed
  // from these but never writes back into an editable field.

  /** Editing MRP sets only the MRP; the Sale Price is frozen at its current value. */
  onMrpChange(row: PreviewRow, value: number): void {
    const mrp = Math.max(0, Number(value) || 0);
    if (!this.priceOverrides.has(row.key)) this.priceOverrides.set(row.key, row.price);
    this.mrpOverrides.set(row.key, mrp);
    this.emitPreviewIfInlineMode();
  }

  /** Editing Sale Price sets only the Sale Price; the MRP is frozen at its current value. */
  onSaleChange(row: PreviewRow, value: number): void {
    const price = Math.max(0, Number(value) || 0);
    if (!this.mrpOverrides.has(row.key)) this.mrpOverrides.set(row.key, row.mrp);
    this.priceOverrides.set(row.key, price);
    this.emitPreviewIfInlineMode();
  }

  toggleRow(row: PreviewRow): void {
    if (this.excluded.has(row.key)) {
      this.excluded.delete(row.key);
    } else {
      this.excluded.add(row.key);
    }
    this.emitPreviewIfInlineMode();
  }

  onInputChange(): void {
    // Clear excluded list when inputs change drastically
    this.emitPreviewIfInlineMode();
  }

  // ─── Submission ─────────────────────────────────────

  get canGenerate(): boolean {
    const rows = this.previewRows;
    if (rows.length === 0) return false;
    if (this.includedCount === 0) return false;
    if (this.pricingMode === 'flat' && !(this.flatPrice && this.flatPrice > 0)) return false;
    if (this.pricingMode === 'step' && !(this.stepBase && this.stepBase > 0)) return false;
    return true;
  }

  buildVariantPayloads(): Array<{ size: string; color: string; mrpOverride?: number; priceOverride?: number; sku?: string; initialStock?: number }> {
    return this.previewRows
      .filter((r) => r.include)
      .map((r) => {
        const payload: any = {
          size: r.size,
          color: r.color || 'Default',
        };
        if (r.mrp > 0) payload.mrpOverride = r.mrp;
        if (r.price > 0) payload.priceOverride = r.price;
        if (this.skuBase.trim()) payload.sku = r.sku;
        if (r.initialStock > 0) payload.initialStock = r.initialStock;
        return payload;
      });
  }

  private emitPreviewIfInlineMode(): void {
    // When there's no productId, this component is used inline within a
    // product-create flow and just publishes its variant preview.
    if (!this.productId) {
      this.previewChange.emit(this.buildVariantPayloads());
    }
  }

  generate(): void {
    if (!this.canGenerate || this.generating) return;
    if (!this.productId) {
      // Inline mode: we already emit via previewChange; caller handles POST
      this.notification.info('Variants ready — save the product to create them');
      return;
    }

    this.generating = true;
    const payload: any = {
      variants: this.buildVariantPayloads(),
    };
    if (this.vendorId) payload.vendorId = this.vendorId;

    this.api.post<any>(`/products/${this.productId}/variants/bulk`, payload).subscribe({
      next: (res) => {
        const created = res.data?.created?.length || 0;
        const skipped = res.data?.skipped?.length || 0;
        let msg = `Created ${created} variant${created === 1 ? '' : 's'}`;
        if (skipped) msg += `, skipped ${skipped}`;
        this.notification.success(msg);
        this.generating = false;
        this.reset();
        this.variantsGenerated.emit();
      },
      error: (err) => {
        this.generating = false;
        this.notification.error(
          err.error?.error || err.error?.message || 'Failed to generate variants'
        );
      },
    });
  }

  reset(): void {
    this.colors = [];
    this.excluded.clear();
    this.stockOverrides.clear();
    this.priceOverrides.clear();
    this.mrpOverrides.clear();
    this.expanded = false;
    this.customSizes = '';
    this.selectedMasterSizes = [];
  }
}
