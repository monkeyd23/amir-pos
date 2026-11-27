/**
 * Is this the staging copy? Staging is a 1:1 copy of production, so the only
 * thing that tells the two apart is the address: `stage.sabihasethnic.com` for
 * the ERP and `stage-shop.sabihasethnic.com` for the website
 * (docs/staging-hosting.md). Both screens show a banner when this is true, so
 * nobody bills, edits stock or changes settings on the wrong one.
 *
 * Read from the hostname rather than a setting on purpose: staging's database
 * and `.env` are copies of prod's, so a flag stored in either would travel
 * back and forth with every refresh. `stage.localhost` counts too, for trying
 * the banner on a laptop.
 */
export function isStagingHost(hostname: string | null | undefined): boolean {
  return !!hostname && /^stag(e|ing)(-shop)?\./i.test(hostname.trim());
}

/** The banner's words, the same on the ERP and the website. */
export const STAGING_BANNER = {
  label: 'Staging',
  message: 'Practice copy. Nothing done here reaches the real shop.',
} as const;
