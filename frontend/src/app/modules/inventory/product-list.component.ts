import { Component, OnInit, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subject, takeUntil, forkJoin } from 'rxjs';
import { Router } from '@angular/router';
import { ApiService } from '../../core/services/api.service';
import { NotificationService } from '../../core/services/notification.service';
import { PageHeaderComponent } from '../../shared/page-header/page-header.component';
import { SearchInputComponent } from '../../shared/search-input/search-input.component';
import { LoadingSpinnerComponent } from '../../shared/loading-spinner/loading-spinner.component';
import { EmptyStateComponent } from '../../shared/empty-state/empty-state.component';

interface Product {
  id: number;
  name: string;
  /** False on a switched-off article, listed only because it still has stock (KAN-26). */
  isActive?: boolean;
  slug?: string;
  mrp?: number | string | null;
  basePrice: number;
  description?: string;
  brand?: { id: number; name: string };
  category?: { id: number; name: string };
  variants?: any[];
  _count?: { variants?: number; images?: number };
  /** Listed on the website. */
  onlineVisible?: boolean;
  /** Permanent short code; the website opens the product at /a/<code>. */
  articleCode?: string;
  // Pieces on hand at the branch in context, summed over the product's
  // variants. Served by GET /products, which scopes stock to the same branch
  // the rest of the app uses.
  stockQuantity?: number;
  minStockLevel?: number;
  isLowStock?: boolean;
}

interface Brand {
  id: number;
  name: string;
}

interface Category {
  id: number;
  name: string;
}

interface ApiResponse<T> {
  success: boolean;
  data: T;
  meta?: { total: number; page: number; limit: number };
}

@Component({
  selector: 'app-product-list',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    PageHeaderComponent,
    SearchInputComponent,
    LoadingSpinnerComponent,
    EmptyStateComponent,
  ],
  templateUrl: './product-list.component.html',
})
export class ProductListComponent implements OnInit, OnDestroy {
  private destroy$ = new Subject<void>();

  products: Product[] = [];
  brands: Brand[] = [];
  categories: Category[] = [];
  loading = true;

  // Filters
  search = '';
  selectedBrandId: number | null = null;
  selectedCategoryId: number | null = null;
  /**
   * Sold-out articles are hidden unless asked for (KAN-14). The server does
   * the filtering, so paging and the total only count what is shown.
   */
  showOutOfStock = false;

  // Pagination
  page = 1;
  limit = 10;
  total = 0;

  // Stats — valuation is computed server-side across ALL stock (not just this page).
  totalSaleValue = 0;       // Σ effective sale price × stock
  totalPurchaseValue = 0;   // Σ effective landing cost × stock
  totalUnits = 0;           // Σ pieces in stock
  lowStockAlerts = 0;
  activeVariants = 0;

  // Action menu
  activeMenuId: number | null = null;

  constructor(
    private api: ApiService,
    private notification: NotificationService,
    private router: Router
  ) {}

  ngOnInit(): void {
    this.loadFilters();
    this.loadProducts();
    this.loadValuation();
    this.loadLowStockCount();
  }

  /**
   * The Low Stock Alerts card used to be hard-wired to 0, so it read "all
   * clear" even with sold-out articles on the shelf. It now uses the same
   * branch-scoped `quantity <= minStockLevel` list the inventory module serves.
   */
  private loadLowStockCount(): void {
    this.api
      .get<ApiResponse<unknown[]>>('/inventory/low-stock')
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res) => {
          this.lowStockAlerts = res.data?.length ?? 0;
        },
        error: () => {},
      });
  }

  /** Inventory valuation across all stock (server aggregate — page-independent). */
  private loadValuation(): void {
    this.api
      .get<ApiResponse<{ totalSaleValue: number; totalPurchaseValue: number; totalUnits: number }>>(
        '/products/valuation'
      )
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res) => {
          this.totalSaleValue = Number(res.data?.totalSaleValue || 0);
          this.totalPurchaseValue = Number(res.data?.totalPurchaseValue || 0);
          this.totalUnits = Number(res.data?.totalUnits || 0);
        },
        error: () => {},
      });
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  private loadFilters(): void {
    forkJoin({
      brands: this.api.get<ApiResponse<Brand[]>>('/brands'),
      categories: this.api.get<ApiResponse<Category[]>>('/categories'),
    })
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: ({ brands, categories }) => {
          this.brands = brands.data ?? [];
          this.categories = categories.data ?? [];
        },
      });
  }

  loadProducts(): void {
    this.loading = true;
    const params: Record<string, string | number | boolean> = {
      page: this.page,
      limit: this.limit,
    };
    if (this.search) params['search'] = this.search;
    if (this.selectedBrandId) params['brandId'] = this.selectedBrandId;
    if (this.selectedCategoryId) params['categoryId'] = this.selectedCategoryId;
    if (!this.showOutOfStock) params['inStock'] = 'true';

    this.api
      .get<ApiResponse<Product[]>>('/products', params)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: (res) => {
          this.products = res.data ?? [];
          this.total = res.meta?.total ?? 0;
          this.computeStats();
          this.loading = false;
        },
        error: () => {
          this.loading = false;
          this.notification.error('Failed to load products');
        },
      });
  }

  private computeStats(): void {
    this.activeVariants = this.products.reduce(
      (sum, p) => sum + (p._count?.variants || p.variants?.length || 0),
      0
    );
  }

  brandAndCategory(product: Product): string {
    return [product.brand?.name, product.category?.name].filter(Boolean).join(' · ');
  }

  onSearch(term: string): void {
    this.search = term;
    this.page = 1;
    this.loadProducts();
  }

  onBrandChange(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    this.selectedBrandId = value ? Number(value) : null;
    this.page = 1;
    this.loadProducts();
  }

  onCategoryChange(event: Event): void {
    const value = (event.target as HTMLSelectElement).value;
    this.selectedCategoryId = value ? Number(value) : null;
    this.page = 1;
    this.loadProducts();
  }

  onShowOutOfStockChange(show: boolean): void {
    this.showOutOfStock = show;
    this.page = 1;
    this.loadProducts();
  }

  clearFilters(): void {
    this.search = '';
    this.selectedBrandId = null;
    this.selectedCategoryId = null;
    this.page = 1;
    this.loadProducts();
  }

  get hasFilters(): boolean {
    return !!this.search || !!this.selectedBrandId || !!this.selectedCategoryId;
  }

  get emptyMessage(): string {
    const hidden = this.showOutOfStock ? '' : ' Out of stock articles are hidden.';
    if (this.hasFilters) return `Try adjusting your filters.${hidden}`;
    if (!this.showOutOfStock) return 'Nothing is in stock. Tick "Show out of stock" to see sold-out articles.';
    return 'Get started by adding your first product';
  }

  get totalPages(): number {
    return Math.ceil(this.total / this.limit);
  }

  get pages(): number[] {
    const total = this.totalPages;
    const current = this.page;
    const pages: number[] = [];
    const start = Math.max(1, current - 2);
    const end = Math.min(total, current + 2);
    for (let i = start; i <= end; i++) {
      pages.push(i);
    }
    return pages;
  }

  goToPage(p: number): void {
    if (p < 1 || p > this.totalPages) return;
    this.page = p;
    this.loadProducts();
  }

  viewProduct(product: Product): void {
    this.router.navigate(['/inventory/products', product.id]);
  }

  openAddProduct(): void {
    this.router.navigate(['/inventory/products/new']);
  }

  editProduct(product: Product): void {
    this.activeMenuId = null;
    this.router.navigate(['/inventory/products', product.id, 'edit']);
  }

  restockProduct(product: Product): void {
    this.activeMenuId = null;
    this.router.navigate(['/inventory/products', product.id, 'restock']);
  }

  deleteProduct(product: Product): void {
    this.activeMenuId = null;
    if (!confirm(`Delete "${product.name}"? This action cannot be undone.`)) return;
    this.api
      .delete(`/products/${product.id}`)
      .pipe(takeUntil(this.destroy$))
      .subscribe({
        next: () => {
          this.notification.success('Product deleted');
          this.loadProducts();
        },
        // KAN-26: the server refuses while the article still has stock and says why.
        error: (err) => this.notification.error(err?.error?.error || 'Failed to delete product'),
      });
  }

  toggleMenu(id: number): void {
    this.activeMenuId = this.activeMenuId === id ? null : id;
  }

  closeMenu(): void {
    this.activeMenuId = null;
  }

  stockOf(product: Product): number {
    return Number(product.stockQuantity ?? 0);
  }

  /**
   * Out of stock reads as an alert, low stock as a warning, anything else as a
   * plain figure. "Low" is the existing `quantity <= minStockLevel` rule that
   * the inventory module already uses, not a new threshold. Returned as one
   * full class string because Angular's template parser chokes on `/` inside a
   * `[class.X]` binding.
   */
  stockClass(product: Product): string {
    const base = 'text-sm font-semibold tabular-nums';
    if (this.stockOf(product) <= 0) return `${base} text-error`;
    if (product.isLowStock) return `${base} text-tertiary`;
    return `${base} text-on-surface`;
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
