/**
 * shopConfig.identity.siteUrl is where the ERP's "View on website" links go.
 * Prod leaves SHOP_SITE_URL unset and must keep linking to the live shop;
 * staging sets it and must link to the staging shop, from the same build.
 */
const load = (env: Record<string, string | undefined>) => {
  const saved = { ...process.env };
  Object.assign(process.env, env);
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k];
  try {
    let url = '';
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      url = require('../shop').shopConfig.identity.siteUrl;
    });
    return url;
  } finally {
    process.env = saved;
  }
};

describe('shopConfig.identity.siteUrl', () => {
  it('falls back to the live shop when nothing is set (prod)', () => {
    expect(load({ SHOP_SITE_URL: undefined, SHOP_HOST: undefined })).toBe('https://shop.sabihasethnic.com');
  });

  it('uses SHOP_SITE_URL when set (staging), without a trailing slash', () => {
    expect(load({ SHOP_SITE_URL: 'https://stage-shop.sabihasethnic.com/' })).toBe('https://stage-shop.sabihasethnic.com');
  });

  it('follows SHOP_HOST when only the host is overridden', () => {
    expect(load({ SHOP_SITE_URL: undefined, SHOP_HOST: 'shop.example.in' })).toBe('https://shop.example.in');
  });
});
