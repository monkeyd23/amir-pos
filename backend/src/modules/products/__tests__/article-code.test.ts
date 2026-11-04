import { normaliseArticleCode } from '../article-code';

describe('normaliseArticleCode', () => {
  it('reads a code with or without its leading zeros', () => {
    expect(normaliseArticleCode('007')).toBe('007');
    expect(normaliseArticleCode('7')).toBe('007');
    expect(normaliseArticleCode(' 0 7 ')).toBe('007');
    expect(normaliseArticleCode('200')).toBe('200');
    expect(normaliseArticleCode('1000')).toBe('1000');
    expect(normaliseArticleCode('01000')).toBe('1000');
  });

  it('refuses what can never be a code', () => {
    for (const bad of ['', '0', '000', 'K7M2Q', '12a', '-5', '1.5', 'organza-cut-slevee', '123456789']) {
      expect(normaliseArticleCode(bad)).toBeNull();
    }
  });
});
