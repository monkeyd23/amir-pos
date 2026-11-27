import { Component, EventEmitter, Input, OnChanges, Output, SimpleChanges } from '@angular/core';
import { HttpClient, HttpEventType } from '@angular/common/http';
import { FormsModule } from '@angular/forms';
import { ApiService } from '../../core/services/api.service';
import { NotificationService } from '../../core/services/notification.service';
import { environment } from '../../../environments/environment';
import { preparePhoto } from './photo-prepare';
import { colorKey } from '@clothing-erp/shared';

export interface ProductPhoto {
  id: number;
  url: string;
  alt: string | null;
  width: number | null;
  height: number | null;
  sortOrder: number;
  isPrimary: boolean;
  /** The colour it shows; null suits every colour. */
  color: string | null;
}

interface PendingUpload {
  name: string;
  /** 0 to 100 while sending; null while the photo is being prepared. */
  progress: number | null;
  error: string | null;
}

interface ApiResponse<T> {
  success: boolean;
  data: T;
  /** The photo list also says where the storefront lives (prod or staging). */
  meta?: { shopUrl?: string };
}

/** Room for a few photos of each colour; the server holds the same limit. */
const MAX_PHOTOS = 30;

/**
 * Everything about how a product appears on the website: whether it is listed
 * at all ("Show on website"), and its photos (upload, choose the main photo,
 * put them in order, describe them, tag the colour each shows, delete).
 * Changes save as they are made.
 */
@Component({
  selector: 'app-product-photos',
  standalone: true,
  imports: [FormsModule],
  styles: [`:host { display: block; }`],
  template: `
    <section class="bg-surface-container rounded-xl p-6" aria-labelledby="website-heading">
      <div class="flex flex-wrap items-start justify-between gap-4">
        <div class="min-w-0">
          <h2 id="website-heading" class="text-xl font-headline font-bold text-on-surface">On the website</h2>
          <p class="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm" data-testid="website-status">
            @if (onWebsite()) {
              <span class="h-2 w-2 rounded-full bg-green-400" aria-hidden="true"></span>
              <span class="font-semibold text-green-400">Listed</span>
              <span class="text-on-surface-variant">Shoppers can find it on {{ shopHost }}.</span>
              @if (slug) {
                <a [href]="shopUrl + '/p/' + slug" target="_blank" rel="noopener" class="inline-flex items-center gap-0.5 font-medium text-primary hover:underline">
                  View on website
                  <span class="material-symbols-outlined text-[16px]" aria-hidden="true">open_in_new</span>
                </a>
              }
            } @else {
              <span class="h-2 w-2 rounded-full bg-on-surface-variant/50" aria-hidden="true"></span>
              <span class="font-semibold text-on-surface">Not listed</span>
              <span class="text-on-surface-variant">
                {{ !active ? 'This product is inactive, so the website never shows it.' : 'Shoppers cannot see it.' }}
              </span>
            }
          </p>
          @if (articleCode) {
            <p class="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-on-surface-variant" data-testid="article-code">
              <span>Article code</span>
              <span class="font-mono font-semibold tracking-wider text-on-surface">{{ articleCode }}</span>
              <span aria-hidden="true">·</span>
              <span class="font-mono text-xs">{{ shopHost }}/a/{{ articleCode }}</span>
              <button
                type="button"
                (click)="copyLink()"
                class="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-semibold text-primary hover:bg-primary/10 cursor-pointer"
                data-testid="copy-article-link"
              >
                <span class="material-symbols-outlined text-[16px]" aria-hidden="true">{{ copied ? 'check' : 'content_copy' }}</span>
                {{ copied ? 'Copied' : 'Copy link' }}
              </button>
            </p>
            @if (!onWebsite()) {
              <p class="mt-1 text-xs text-on-surface-variant">The link opens the product once it is listed.</p>
            }
          }
        </div>

        @if (canEdit) {
          <button
            type="button"
            role="switch"
            [attr.aria-checked]="listed"
            [disabled]="savingListed"
            (click)="toggleListed()"
            data-testid="website-switch"
            class="inline-flex shrink-0 items-center gap-3 rounded-lg bg-surface-container-high px-3.5 py-2.5 text-sm font-semibold text-on-surface hover:bg-surface-container-highest disabled:opacity-60 cursor-pointer"
          >
            Show on website
            <span class="relative inline-flex h-6 w-11 items-center rounded-full transition-colors" [class]="listed ? 'bg-primary' : 'bg-outline-variant/40'">
              <span class="absolute h-5 w-5 rounded-full bg-white shadow transition-transform" [class]="listed ? 'translate-x-[22px]' : 'translate-x-0.5'"></span>
            </span>
          </button>
        }
      </div>

      @if (onWebsite() && !loading && !photos.length) {
        <p class="mt-4 flex items-start gap-2 rounded-lg bg-amber-500/10 px-3.5 py-2.5 text-sm text-amber-200" data-testid="no-photo-warning">
          <span class="material-symbols-outlined text-[18px] text-amber-300" aria-hidden="true">warning</span>
          Listed without a photo, so the website shows a blank tile. Add one below.
        </p>
      }

      <div class="mt-6 mb-1 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-t border-outline-variant/15 pt-5">
        <h3 class="text-base font-headline font-bold text-on-surface">Photos</h3>
        <span class="text-xs text-on-surface-variant tabular-nums">{{ photos.length }} of {{ maxPhotos }}</span>
      </div>
      <p class="text-sm text-on-surface-variant" [class.mb-5]="!colors.length">
        Shown on the website in this order. The first photo is the main one, on the product card.
      </p>
      @if (colors.length) {
        <p class="mt-1 text-sm text-on-surface-variant">
          Set the colour each photo shows: when a shopper picks a colour, the website shows its photos.
          Photos left on <span class="font-semibold text-on-surface">All colours</span> show with every colour.
        </p>
        <div class="mt-3 mb-5 flex flex-wrap items-center gap-x-4 gap-y-2">
          <ul class="flex flex-wrap gap-1.5" data-testid="colour-counts" aria-label="Photos per colour">
            @for (c of colors; track c) {
              <li
                class="rounded-full px-2.5 py-1 text-xs font-medium"
                [class]="countFor(c) ? 'bg-surface-container-high text-on-surface' : 'bg-amber-500/10 text-amber-200'"
                [attr.title]="countFor(c) ? null : 'No photos of this colour yet, so the website shows the All colours photos'"
              >
                {{ c }} · {{ countFor(c) }}
              </li>
            }
            <li class="rounded-full bg-surface-container-high px-2.5 py-1 text-xs font-medium text-on-surface-variant">All colours · {{ countFor(null) }}</li>
          </ul>
          @if (canEdit) {
            <label class="ml-auto flex items-center gap-2 text-sm text-on-surface-variant">
              New photos show
              <select
                class="rounded-md border border-outline-variant/20 bg-surface-container-high px-2 py-1.5 text-sm text-on-surface focus:border-primary focus:outline-none cursor-pointer"
                [(ngModel)]="uploadColor"
                data-testid="upload-colour"
              >
                <option [ngValue]="null">All colours</option>
                @for (c of colors; track c) {
                  <option [ngValue]="c">{{ c }}</option>
                }
              </select>
            </label>
          }
        </div>
      }

      @if (loading) {
        <p class="text-sm text-on-surface-variant py-6">Loading photos…</p>
      } @else {
        <ul class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-4">
          @for (photo of photos; track photo.id; let i = $index; let last = $last) {
            <li class="flex flex-col rounded-lg bg-surface-container-high overflow-hidden" [attr.data-testid]="'photo-' + photo.id">
              <div class="relative aspect-[3/4] bg-surface-container-highest">
                <img
                  [src]="photo.url"
                  [alt]="photo.alt || productName + ' photo ' + (i + 1)"
                  loading="lazy"
                  class="absolute inset-0 h-full w-full object-cover"
                />
                @if (photo.isPrimary) {
                  <span class="absolute left-2 top-2 rounded-full bg-primary px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-on-primary shadow">
                    Main photo
                  </span>
                }
                @if (photo.color) {
                  <span class="absolute bottom-2 left-2 max-w-[calc(100%-1rem)] truncate rounded-full bg-black/65 px-2 py-0.5 text-[11px] font-semibold text-white shadow" data-testid="photo-colour">
                    {{ photo.color }}
                  </span>
                }
              </div>

              @if (canEdit) {
                <div class="flex flex-col gap-2 p-2.5">
                  <input
                    type="text"
                    maxlength="200"
                    class="w-full rounded-md bg-surface-container px-2 py-1.5 text-xs text-on-surface placeholder:text-on-surface-variant/60 border border-outline-variant/20 focus:border-primary focus:outline-none"
                    placeholder="Describe it (e.g. back view)"
                    [attr.aria-label]="'Description for photo ' + (i + 1)"
                    [ngModel]="photo.alt ?? ''"
                    (ngModelChange)="draftAlt[photo.id] = $event"
                    (blur)="saveAlt(photo)"
                    (keydown.enter)="saveAlt(photo)"
                  />

                  @if (colors.length || photo.color) {
                    <select
                      class="w-full rounded-md border border-outline-variant/20 bg-surface-container px-2 py-1.5 text-xs text-on-surface focus:border-primary focus:outline-none cursor-pointer"
                      [attr.aria-label]="'Colour shown in photo ' + (i + 1)"
                      [ngModel]="photo.color"
                      (ngModelChange)="saveColor(photo, $event)"
                      [disabled]="busy"
                      data-testid="photo-colour-select"
                    >
                      <option [ngValue]="null">All colours</option>
                      @for (c of colorOptions(photo); track c) {
                        <option [ngValue]="c">{{ c }}</option>
                      }
                    </select>
                  }

                  @if (confirmingDelete === photo.id) {
                    <div class="flex items-center justify-between gap-2 rounded-md bg-error/10 px-2 py-1.5">
                      <span class="text-xs font-medium text-error">Delete this photo?</span>
                      <span class="flex gap-1">
                        <button type="button" class="rounded px-2 py-1 text-xs font-semibold text-error hover:bg-error/15 cursor-pointer" [disabled]="busy" (click)="remove(photo)">Delete</button>
                        <button type="button" class="rounded px-2 py-1 text-xs text-on-surface-variant hover:bg-surface-container-highest cursor-pointer" (click)="confirmingDelete = null">Keep</button>
                      </span>
                    </div>
                  } @else {
                    <div class="flex items-center justify-between gap-1">
                      <span class="flex gap-0.5">
                        <button type="button" class="inline-flex h-8 w-8 items-center justify-center rounded-md text-on-surface-variant hover:bg-surface-container-highest hover:text-on-surface disabled:opacity-35 disabled:pointer-events-none cursor-pointer" [disabled]="busy || i === 0" (click)="move(i, -1)" [attr.aria-label]="'Move photo ' + (i + 1) + ' earlier'" title="Move earlier">
                          <span class="material-symbols-outlined text-[18px]" aria-hidden="true">chevron_left</span>
                        </button>
                        <button type="button" class="inline-flex h-8 w-8 items-center justify-center rounded-md text-on-surface-variant hover:bg-surface-container-highest hover:text-on-surface disabled:opacity-35 disabled:pointer-events-none cursor-pointer" [disabled]="busy || last" (click)="move(i, 1)" [attr.aria-label]="'Move photo ' + (i + 1) + ' later'" title="Move later">
                          <span class="material-symbols-outlined text-[18px]" aria-hidden="true">chevron_right</span>
                        </button>
                      </span>
                      <span class="flex gap-0.5">
                        @if (!photo.isPrimary) {
                          <button type="button" class="inline-flex h-8 w-8 items-center justify-center rounded-md text-on-surface-variant hover:bg-surface-container-highest hover:text-on-surface disabled:opacity-35 disabled:pointer-events-none cursor-pointer" [disabled]="busy" (click)="makePrimary(photo)" [attr.aria-label]="'Make photo ' + (i + 1) + ' the main photo'" title="Make main photo">
                            <span class="material-symbols-outlined text-[18px]" aria-hidden="true">star</span>
                          </button>
                        }
                        <button type="button" class="inline-flex h-8 w-8 items-center justify-center rounded-md text-on-surface-variant hover:bg-surface-container-highest disabled:opacity-35 disabled:pointer-events-none cursor-pointer hover:text-error" [disabled]="busy" (click)="confirmingDelete = photo.id" [attr.aria-label]="'Delete photo ' + (i + 1)" title="Delete">
                          <span class="material-symbols-outlined text-[18px]" aria-hidden="true">delete</span>
                        </button>
                      </span>
                    </div>
                  }
                </div>
              } @else if (photo.alt) {
                <p class="px-2.5 py-2 text-xs text-on-surface-variant truncate">{{ photo.alt }}</p>
              }
            </li>
          }

          @for (u of uploads; track u) {
            <li class="flex flex-col rounded-lg bg-surface-container-high overflow-hidden">
              <div class="relative aspect-[3/4] flex flex-col items-center justify-center gap-2 p-3 text-center">
                @if (u.error) {
                  <span class="material-symbols-outlined text-error" aria-hidden="true">error</span>
                  <span class="text-xs text-error">{{ u.error }}</span>
                  <button type="button" class="text-xs text-on-surface-variant underline cursor-pointer" (click)="dismiss(u)">Dismiss</button>
                } @else {
                  <span class="text-xs text-on-surface-variant">{{ u.progress === null ? 'Preparing…' : 'Uploading ' + u.progress + '%' }}</span>
                  <span class="h-1 w-3/4 rounded-full bg-surface-container-highest overflow-hidden">
                    <span class="block h-full bg-primary transition-[width]" [style.width.%]="u.progress ?? 5"></span>
                  </span>
                }
                <span class="w-full truncate text-[11px] text-on-surface-variant/70">{{ u.name }}</span>
              </div>
            </li>
          }

          @if (canEdit && photos.length + activeUploads() < maxPhotos) {
            <li>
              <label
                class="flex aspect-[3/4] h-full w-full cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed p-3 text-center transition-colors"
                [class]="dragOver ? 'border-primary bg-primary/10' : 'border-outline-variant/30 hover:border-primary/60'"
                (dragover)="onDragOver($event)"
                (dragleave)="dragOver = false"
                (drop)="onDrop($event)"
              >
                <span class="material-symbols-outlined text-3xl text-primary" aria-hidden="true">add_photo_alternate</span>
                <span class="text-sm font-semibold text-on-surface">Add photos</span>
                <span class="text-[11px] text-on-surface-variant">Tap to choose or take a picture, or drop files here</span>
                <input type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/*" multiple class="sr-only" data-testid="photo-input" (change)="onPick($event)" />
              </label>
            </li>
          }
        </ul>

        @if (!photos.length && !uploads.length && !canEdit) {
          <p class="text-sm text-on-surface-variant">No photos yet.</p>
        }
      }
    </section>
  `,
})
export class ProductPhotosComponent implements OnChanges {
  @Input({ required: true }) productId!: number;
  @Input() productName = 'Product';
  @Input() canEdit = false;
  /** `products.onlineVisible`. */
  @Input() listed = false;
  /** The website only ever shows active products. */
  @Input() active = true;
  @Input() slug: string | null | undefined = null;
  /** Permanent: <shop>/a/<code> lands on the product page even after a rename. */
  @Input() articleCode: string | null | undefined = null;
  /** The colours the product comes in, which its photos can be tagged with. */
  @Input() colors: string[] = [];
  @Output() listedChange = new EventEmitter<boolean>();

  /**
   * The server's storefront address, from the photo list, so the same build
   * links to the live shop on prod and to the staging shop on staging. The
   * compiled value is only the first paint before the list arrives.
   */
  shopUrl = environment.shopUrl;
  get shopHost(): string {
    return this.shopUrl.replace(/^https?:\/\//, '');
  }
  savingListed = false;
  copied = false;
  private copiedTimer?: ReturnType<typeof setTimeout>;

  readonly maxPhotos = MAX_PHOTOS;
  photos: ProductPhoto[] = [];
  uploads: PendingUpload[] = [];
  draftAlt: Record<number, string> = {};
  /** The colour new uploads are tagged with; null is All colours. */
  uploadColor: string | null = null;
  confirmingDelete: number | null = null;
  loading = true;
  busy = false;
  dragOver = false;

  private queue: File[] = [];
  private draining = false;

  constructor(
    private api: ApiService,
    private http: HttpClient,
    private notify: NotificationService
  ) {}

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['productId'] && this.productId) this.load();
    if (changes['colors'] && this.uploadColor && !this.colors.includes(this.uploadColor)) this.uploadColor = null;
  }

  /** Photos of one colour, or (null) the ones shown with every colour. */
  countFor(color: string | null): number {
    if (color === null) return this.photos.filter((p) => !p.color).length;
    const key = colorKey(color);
    return this.photos.filter((p) => p.color && colorKey(p.color) === key).length;
  }

  /**
   * The product's colours, plus the photo's own tag if the variants no longer
   * carry it (renamed or deactivated), so the picker never silently shows the
   * wrong value.
   */
  colorOptions(photo: ProductPhoto): string[] {
    if (!photo.color || this.colors.some((c) => colorKey(c) === colorKey(photo.color!))) return this.colors;
    return [...this.colors, photo.color];
  }

  private get base(): string {
    return `/products/${this.productId}/images`;
  }

  /** `quiet` refreshes in place, without swapping the grid for "Loading…". */
  load(quiet = false): void {
    if (!quiet) this.loading = true;
    this.api.get<ApiResponse<ProductPhoto[]>>(this.base).subscribe({
      next: (res) => {
        this.photos = res.data;
        if (res.meta?.shopUrl) this.shopUrl = res.meta.shopUrl;
        this.loading = false;
      },
      error: () => {
        this.loading = false;
        this.notify.error('Could not load the photos');
      },
    });
  }

  onWebsite(): boolean {
    return this.listed && this.active;
  }

  toggleListed(): void {
    const next = !this.listed;
    this.savingListed = true;
    this.api.put(`/products/${this.productId}`, { onlineVisible: next }).subscribe({
      next: () => {
        this.savingListed = false;
        this.listed = next;
        this.listedChange.emit(next);
        this.notify.success(next ? 'Listed on the website' : 'Taken off the website');
      },
      error: () => {
        this.savingListed = false;
        this.notify.error('Could not change the website listing');
      },
    });
  }

  articleLink(): string {
    return `${this.shopUrl}/a/${this.articleCode}`;
  }

  copyLink(): void {
    navigator.clipboard.writeText(this.articleLink()).then(
      () => {
        this.copied = true;
        clearTimeout(this.copiedTimer);
        this.copiedTimer = setTimeout(() => (this.copied = false), 2000);
      },
      () => this.notify.error('Could not copy. The link is ' + this.articleLink())
    );
  }

  activeUploads(): number {
    return this.uploads.filter((u) => !u.error).length;
  }

  onPick(event: Event): void {
    const input = event.target as HTMLInputElement;
    this.enqueue(Array.from(input.files ?? []));
    input.value = '';
  }

  onDragOver(event: DragEvent): void {
    event.preventDefault();
    this.dragOver = true;
  }

  onDrop(event: DragEvent): void {
    event.preventDefault();
    this.dragOver = false;
    this.enqueue(Array.from(event.dataTransfer?.files ?? []).filter((f) => f.type.startsWith('image/')));
  }

  dismiss(u: PendingUpload): void {
    this.uploads = this.uploads.filter((x) => x !== u);
  }

  private enqueue(files: File[]): void {
    const room = MAX_PHOTOS - this.photos.length - this.activeUploads();
    if (files.length > room) {
      this.notify.error(room > 0 ? `Only ${room} more photo${room === 1 ? '' : 's'} can be added` : `A product can have ${MAX_PHOTOS} photos at most`);
    }
    this.queue.push(...files.slice(0, Math.max(0, room)));
    this.drain();
  }

  /** One at a time, so the order they were picked in is the order they land in. */
  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    while (this.queue.length) {
      const file = this.queue.shift()!;
      const pending: PendingUpload = { name: file.name, progress: null, error: null };
      this.uploads = [...this.uploads, pending];
      try {
        const prepared = await preparePhoto(file);
        const photo = await this.send(prepared.blob, file.name, pending);
        this.photos = [...this.photos, photo];
        this.dismiss(pending);
      } catch (err: any) {
        pending.error = err?.error?.error || err?.message || 'Upload failed';
        this.uploads = [...this.uploads];
      }
    }
    this.draining = false;
  }

  private send(blob: Blob, name: string, pending: PendingUpload): Promise<ProductPhoto> {
    const form = new FormData();
    const ext = blob.type === 'image/webp' ? 'webp' : 'jpg';
    form.append('file', blob, `${name.replace(/\.[^.]+$/, '') || 'photo'}.${ext}`);
    if (this.uploadColor) form.append('color', this.uploadColor);
    return new Promise((resolve, reject) => {
      this.http
        .post<ApiResponse<ProductPhoto>>(`${environment.apiUrl}${this.base}`, form, { reportProgress: true, observe: 'events' })
        .subscribe({
          next: (event) => {
            if (event.type === HttpEventType.UploadProgress && event.total) {
              pending.progress = Math.round((100 * event.loaded) / event.total);
              this.uploads = [...this.uploads];
            } else if (event.type === HttpEventType.Response && event.body) {
              resolve(event.body.data);
            }
          },
          error: reject,
        });
    });
  }

  saveAlt(photo: ProductPhoto): void {
    const draft = this.draftAlt[photo.id];
    if (draft === undefined || draft.trim() === (photo.alt ?? '')) return;
    delete this.draftAlt[photo.id];
    this.api.patch<ApiResponse<ProductPhoto>>(`${this.base}/${photo.id}`, { alt: draft.trim() || null }).subscribe({
      next: (res) => this.replace(res.data),
      error: () => this.notify.error('Could not save the description'),
    });
  }

  saveColor(photo: ProductPhoto, color: string | null): void {
    if ((color ?? null) === (photo.color ?? null)) return;
    const before = photo.color;
    this.replace({ ...photo, color });
    this.api.patch<ApiResponse<ProductPhoto>>(`${this.base}/${photo.id}`, { color }).subscribe({
      next: (res) => this.replace(res.data),
      error: (err) => {
        this.replace({ ...photo, color: before });
        this.notify.error(err?.error?.error || 'Could not save the colour');
      },
    });
  }

  makePrimary(photo: ProductPhoto): void {
    this.busy = true;
    this.api.patch<ApiResponse<ProductPhoto>>(`${this.base}/${photo.id}`, { isPrimary: true }).subscribe({
      // The main photo moves to the front, so take the new order from the server.
      next: () => {
        this.busy = false;
        this.load(true);
      },
      error: () => {
        this.busy = false;
        this.notify.error('Could not change the main photo');
      },
    });
  }

  move(index: number, by: -1 | 1): void {
    const swapped = [...this.photos];
    [swapped[index], swapped[index + by]] = [swapped[index + by], swapped[index]];
    const next = swapped.map((p, i) => ({ ...p, isPrimary: i === 0 }));
    const before = this.photos;
    this.photos = next;
    this.busy = true;
    this.api.put<ApiResponse<ProductPhoto[]>>(`${this.base}/order`, { ids: next.map((p) => p.id) }).subscribe({
      next: (res) => {
        this.photos = res.data;
        this.busy = false;
      },
      error: (err) => {
        this.photos = before;
        this.busy = false;
        this.notify.error(err?.error?.error || 'Could not reorder the photos');
        if (err?.status === 409) this.load(true);
      },
    });
  }

  remove(photo: ProductPhoto): void {
    this.busy = true;
    this.api.delete<ApiResponse<ProductPhoto[]>>(`${this.base}/${photo.id}`).subscribe({
      next: (res) => {
        this.photos = res.data;
        this.confirmingDelete = null;
        this.busy = false;
      },
      error: () => {
        this.busy = false;
        this.notify.error('Could not delete the photo');
      },
    });
  }

  private replace(updated: ProductPhoto): void {
    this.photos = this.photos.map((p) => (p.id === updated.id ? updated : p));
  }
}
