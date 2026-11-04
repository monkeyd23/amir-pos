/**
 * The article code: a number that names a product (all its sizes) for good,
 * shown padded to three digits (001, 002, …, 999, 1000). The database assigns
 * it (`new_article_code()`); this module only reads what people type.
 */

/** A stored code: at least three digits, zero-padded. */
export const ARTICLE_CODE = /^\d{3,8}$/;

/**
 * The code in its stored form, or null when the input cannot be one. People
 * drop the leading zeros and add stray spaces, so "7", "07" and " 007 " are
 * all article 007.
 */
export function normaliseArticleCode(input: string): string | null {
  const digits = input.replace(/\s+/g, '');
  if (!/^\d{1,8}$/.test(digits)) return null;
  const n = String(parseInt(digits, 10));
  if (n === '0') return null;
  return n.padStart(3, '0');
}
