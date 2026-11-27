import { Component } from '@angular/core';
import { STAGING_BANNER } from '@clothing-erp/shared';

/** Height in px; the app below it is sized from this (app.component.ts). */
export const STAGING_BANNER_HEIGHT = 32;

/**
 * The strip across the top of every staging screen, login and mobile POS
 * included. Staging is a 1:1 copy of the live ERP, so without it the two
 * cannot be told apart. Loud on purpose: striped amber is the one colour the
 * dark app never uses.
 */
@Component({
  selector: 'app-staging-banner',
  standalone: true,
  template: `
    <div
      role="note"
      aria-label="This is staging, a practice copy"
      data-testid="staging-banner"
      class="staging-banner flex h-full items-center justify-center gap-2.5 overflow-hidden whitespace-nowrap px-4 text-[13px] font-semibold text-[#1f1300]"
    >
      <span class="rounded bg-[#1f1300] px-2 py-0.5 text-[11px] font-extrabold uppercase tracking-[0.14em] text-amber-300">
        {{ text.label }}
      </span>
      <span class="truncate">{{ text.message }}</span>
    </div>
  `,
  styles: [
    `:host { display: block; height: ${STAGING_BANNER_HEIGHT}px; position: relative; z-index: 10000; }
     .staging-banner {
       background: repeating-linear-gradient(-45deg, #fbbf24 0 14px, #f59e0b 14px 28px);
       box-shadow: 0 1px 0 rgba(0, 0, 0, 0.35);
     }`,
  ],
})
export class StagingBannerComponent {
  readonly text = STAGING_BANNER;
}
