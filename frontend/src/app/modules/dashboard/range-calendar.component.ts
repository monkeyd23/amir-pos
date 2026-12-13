import { ChangeDetectionStrategy, Component, EventEmitter, Input, OnChanges, Output, SimpleChanges, signal } from '@angular/core';
import { CalendarDay, DateRange, addMonths, monthGrid, monthOf, monthTitle, pickDay } from './calendar-month';

/**
 * Two-month calendar for picking a dashboard date range (KAN-33). Click a
 * start day, then an end day; days after `max` (today's trading day) cannot
 * be picked. On a phone only the later month shows.
 */
@Component({
  selector: 'app-range-calendar',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="flex items-start gap-6" data-testid="range-calendar">
      @for (month of months(); track month; let i = $index) {
        <div [class]="i === 0 ? 'hidden w-[15.5rem] sm:block' : 'w-[15.5rem]'">
          <div class="mb-2 flex h-8 items-center justify-between">
            @if (i === 0) {
              <button type="button" class="grid h-8 w-8 place-items-center rounded-lg text-on-surface-variant hover:bg-surface-container-high hover:text-on-surface"
                aria-label="Previous month" (click)="shift(-1)">
                <span class="material-symbols-outlined text-[20px]">chevron_left</span>
              </button>
            } @else {
              <button type="button" class="grid h-8 w-8 place-items-center rounded-lg text-on-surface-variant hover:bg-surface-container-high hover:text-on-surface sm:invisible"
                aria-label="Previous month" (click)="shift(-1)">
                <span class="material-symbols-outlined text-[20px]">chevron_left</span>
              </button>
            }
            <span class="text-[13px] font-semibold text-on-surface" data-testid="calendar-month">{{ title(month) }}</span>
            @if (i === months().length - 1) {
              <button type="button" class="grid h-8 w-8 place-items-center rounded-lg text-on-surface-variant hover:bg-surface-container-high hover:text-on-surface disabled:opacity-30 disabled:hover:bg-transparent"
                aria-label="Next month" [disabled]="!canGoForward()" (click)="shift(1)">
                <span class="material-symbols-outlined text-[20px]">chevron_right</span>
              </button>
            } @else {
              <span class="h-8 w-8"></span>
            }
          </div>
          <div class="grid grid-cols-7 text-center text-[11px] font-semibold uppercase tracking-wider text-on-surface-variant/70">
            @for (d of weekdays; track d) { <span class="py-1">{{ d }}</span> }
          </div>
          @for (week of grid(month); track $index) {
            <div class="grid grid-cols-7">
              @for (day of week; track day.ymd) {
                @if (day.inMonth) {
                  <button type="button"
                    class="relative h-8 text-[13px] tabular-nums transition-colors disabled:cursor-not-allowed disabled:text-on-surface-variant/30"
                    [class]="cellClass(day)"
                    [disabled]="isDisabled(day)"
                    [attr.aria-label]="day.ymd"
                    [attr.aria-pressed]="isEnd(day)"
                    [attr.data-ymd]="day.ymd"
                    (click)="pick(day)"
                    (mouseenter)="hover.set(day.ymd)"
                    (mouseleave)="hover.set(null)">
                    {{ day.day }}
                  </button>
                } @else {
                  <span class="h-8"></span>
                }
              }
            </div>
          }
        </div>
      }
    </div>
  `,
})
export class RangeCalendarComponent implements OnChanges {
  @Input() from: string | null = null;
  @Input() to: string | null = null;
  /** The last day that can be picked, as 'YYYY-MM-DD' (today's trading day). */
  @Input() max: string | null = null;
  @Output() rangeChange = new EventEmitter<DateRange>();

  readonly weekdays = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
  /** The later of the two months on show, as 'YYYY-MM-01'. */
  readonly view = signal<string>(monthOf(new Date().toISOString().slice(0, 10)));
  readonly hover = signal<string | null>(null);

  ngOnChanges(changes: SimpleChanges): void {
    // Bring the chosen range into view when it is set from outside (typed dates).
    if (changes['to'] || changes['from'] || changes['max']) {
      const anchor = this.to ?? this.from ?? this.max;
      if (anchor && !this.months().includes(monthOf(anchor))) this.view.set(monthOf(anchor));
    }
  }

  months(): string[] {
    return [addMonths(this.view(), -1), this.view()];
  }

  grid(month: string): CalendarDay[][] {
    return monthGrid(month);
  }

  title(month: string): string {
    return monthTitle(month);
  }

  canGoForward(): boolean {
    return !this.max || this.view() < monthOf(this.max);
  }

  shift(delta: number): void {
    if (delta > 0 && !this.canGoForward()) return;
    this.view.set(addMonths(this.view(), delta));
  }

  isDisabled(day: CalendarDay): boolean {
    return !!this.max && day.ymd > this.max;
  }

  isEnd(day: CalendarDay): boolean {
    return day.ymd === this.from || day.ymd === this.to;
  }

  pick(day: CalendarDay): void {
    if (this.isDisabled(day)) return;
    this.rangeChange.emit(pickDay({ from: this.from, to: this.to }, day.ymd));
  }

  /** The range to paint: the chosen one, or start to the hovered day while picking the end. */
  private painted(): { from: string; to: string } | null {
    if (this.from && this.to) return { from: this.from, to: this.to };
    if (this.from && this.hover()) {
      const h = this.hover()!;
      return h < this.from ? { from: h, to: this.from } : { from: this.from, to: h };
    }
    return null;
  }

  cellClass(day: CalendarDay): string {
    if (this.isEnd(day)) return 'rounded-lg bg-primary text-on-primary font-semibold';
    const r = this.painted();
    if (r && day.ymd > r.from && day.ymd < r.to) return 'bg-primary/15 text-on-surface';
    if (day.ymd === this.max) return 'rounded-lg text-primary font-semibold ring-1 ring-inset ring-primary/40 hover:bg-surface-container-high';
    return 'rounded-lg text-on-surface hover:bg-surface-container-high';
  }
}
