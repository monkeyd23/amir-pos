import { isStagingHost, STAGING_BANNER } from '@clothing-erp/shared';
import { SITE_URL } from '@/lib/config';

/**
 * The strip across the top of every page of the staging website, which is
 * otherwise identical to the live shop. Decided from the site's own address
 * (baked in at build, `SHOP_SITE_URL`), so it is in the server-rendered HTML
 * and never flickers in. Sticky, so it stays in view while scrolling.
 */
export default function StagingBanner() {
  if (!isStagingHost(new URL(SITE_URL).hostname)) return null;
  return (
    <div
      role="note"
      aria-label="This is staging, a practice copy"
      data-testid="staging-banner"
      className="sticky top-0 z-50 flex h-8 items-center justify-center gap-2.5 overflow-hidden whitespace-nowrap px-4 text-[13px] font-semibold text-[#1f1300] shadow-[0_1px_0_rgba(0,0,0,0.25)]"
      style={{ background: 'repeating-linear-gradient(-45deg, #fbbf24 0 14px, #f59e0b 14px 28px)' }}
    >
      <span className="rounded bg-[#1f1300] px-2 py-0.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-amber-300">
        {STAGING_BANNER.label}
      </span>
      <span className="truncate">{STAGING_BANNER.message}</span>
    </div>
  );
}
