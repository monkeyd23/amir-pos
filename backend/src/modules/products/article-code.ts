/**
 * The article code: five characters that name a product (all its sizes) for
 * good, e.g. K7M2Q. The database assigns it (`new_article_code()` in the
 * migration that added it); this module only reads what people type.
 */

/** Digits 2-9 and consonants: no vowels, so a code never spells a word, and no 0 or 1. */
export const ARTICLE_CODE = /^[2-9BCDFGHJKMNPQRSTVWXYZ]{5}$/;

/**
 * The code in its stored form, or null when the input cannot be one. People
 * type codes in lower case and with stray spaces, so both are forgiven.
 */
export function normaliseArticleCode(input: string): string | null {
  const code = input.replace(/\s+/g, '').toUpperCase();
  return ARTICLE_CODE.test(code) ? code : null;
}
