import { normaliseArticleCode } from '../article-code';

describe('normaliseArticleCode', () => {
  it('accepts a code however it was typed', () => {
    expect(normaliseArticleCode('K7M2Q')).toBe('K7M2Q');
    expect(normaliseArticleCode('k7m2q')).toBe('K7M2Q');
    expect(normaliseArticleCode(' k7m 2q ')).toBe('K7M2Q');
  });

  it('refuses what can never be a code', () => {
    for (const bad of ['', 'K7M2', 'K7M2QX', 'KAM2Q', 'K0M2Q', 'K1M2Q', 'organza-cut-slevee', 'K7M2-']) {
      expect(normaliseArticleCode(bad)).toBeNull();
    }
  });
});
