import { Component, inject } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { SwUpdate, VersionReadyEvent } from '@angular/service-worker';
import { filter, interval } from 'rxjs';
import { ToastComponent } from './shared/toast/toast.component';
import { StagingBannerComponent, STAGING_BANNER_HEIGHT } from './shared/staging-banner/staging-banner.component';
import { isStagingHost } from '@clothing-erp/shared';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [RouterOutlet, ToastComponent, StagingBannerComponent],
  // On staging the banner takes the top strip and the app runs in the space
  // below it. The frame's transform makes it the containing block for every
  // fixed element inside (the sidebar, drawers, side panels), and the global
  // --app-height (styles.scss) shrinks every "full screen height" to match, so
  // no screen is pushed off the bottom or hidden under the banner. Production
  // renders exactly as it always did.
  template: `
    @if (staging) {
      <div class="staging-shell flex flex-col">
        <app-staging-banner class="shrink-0"></app-staging-banner>
        <div class="app-frame relative min-h-0 flex-1 overflow-auto">
          <router-outlet></router-outlet>
        </div>
      </div>
    } @else {
      <router-outlet></router-outlet>
    }
    <app-toast></app-toast>
  `,
  styles: [
    `:host { display: block; height: 100%; }
     .staging-shell { height: 100dvh; }
     .app-frame { transform: translateZ(0); }`,
  ],
})
export class AppComponent {
  private swUpdate = inject(SwUpdate);
  readonly staging = isStagingHost(window.location.hostname);

  constructor() {
    if (this.staging) {
      document.documentElement.style.setProperty('--app-height', `calc(100dvh - ${STAGING_BANNER_HEIGHT}px)`);
    }

    // Stop mouse-wheel / two-finger scroll from silently changing a focused
    // <input type="number"> value — a data-entry footgun across every form in
    // the app (POS discounts, prices, stock, report filters…). Registered once
    // at the document root so it covers all numeric fields. Capture phase +
    // non-passive so preventDefault() actually blocks the increment; scoped to
    // the number input that currently has focus, so normal page scrolling and
    // scrolling over unfocused fields are unaffected.
    document.addEventListener(
      'wheel',
      (e) => {
        const el = e.target as HTMLElement | null;
        if (el instanceof HTMLInputElement && el.type === 'number' && el === document.activeElement) {
          e.preventDefault();
        }
      },
      { capture: true, passive: false }
    );

    // Service worker update handling. Without this the POS — whose tabs stay
    // open all day — keeps serving the OLD cached bundle after a deploy until
    // every tab is closed, which reads as "flaky after an update" (a plain
    // refresh doesn't help because the SW intercepts it).
    if (this.swUpdate.isEnabled) {
      // Poll for a newer deploy so long-lived tabs notice it without a full close.
      interval(60_000).subscribe(() => this.swUpdate.checkForUpdate().catch(() => {}));

      // New version finished downloading in the background — offer to apply it.
      this.swUpdate.versionUpdates
        .pipe(filter((e): e is VersionReadyEvent => e.type === 'VERSION_READY'))
        .subscribe(() => {
          if (confirm('A new version of the app is available. Reload now to update?')) {
            this.swUpdate.activateUpdate().then(() => document.location.reload());
          }
        });

      // Cache is in an unrecoverable state (a needed file went missing) — a
      // hard reload is the only way out.
      this.swUpdate.unrecoverable.subscribe(() => document.location.reload());
    }
  }
}
