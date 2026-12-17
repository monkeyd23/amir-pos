import { colorKey } from './product-colors';

/**
 * How sizes and colours are ordered wherever an article's variants are lined
 * up: the stock grid at the till (KAN-34) and every label print list (KAN-37).
 */

const sizeKey = (name: string): string => (name || '').toLowerCase().replace(/\s+/g, '');

const LETTER_SIZES = ['xxs', 'xs', 's', 'm', 'l', 'xl', 'xxl', 'xxxl', '4xl', '5xl'];
const LETTER_ALIASES: Record<string, string> = { '2xl': 'xxl', '3xl': 'xxxl' };

/**
 * Where a size falls when Settings → Sizes does not name it: letter sizes in
 * their usual order, then numeric sizes by value, then anything else ("Free").
 */
export function fallbackSizeRank(size: string): number {
  const key = sizeKey(size);
  const letter = LETTER_SIZES.indexOf(LETTER_ALIASES[key] ?? key);
  if (letter >= 0) return letter;
  if (/^\d+(\.\d+)?$/.test(key)) return 100 + Number(key);
  return 100_000;
}

/**
 * Compare two sizes smallest first. Sizes listed in Settings (`settingsOrder`,
 * size name to sort order) come first in that order; the rest follow by
 * `fallbackSizeRank`.
 */
export function compareSizes(a: string, b: string, settingsOrder?: ReadonlyMap<string, number>): number {
  const la = settingsOrder?.get(sizeKey(a));
  const lb = settingsOrder?.get(sizeKey(b));
  if (la != null && lb != null) return la - lb;
  if (la != null) return -1;
  if (lb != null) return 1;
  return fallbackSizeRank(a) - fallbackSizeRank(b);
}

/** Settings → Sizes as the lookup `compareSizes` takes. */
export function sizeOrderFrom(sizes: { name: string; sortOrder: number }[]): Map<string, number> {
  return new Map(sizes.map((s) => [sizeKey(s.name), s.sortOrder]));
}

/**
 * KAN-37: the label print order. All sizes of one colour, smallest first,
 * before the next colour; colours keep the order they first appear in (the
 * order they were entered). Different articles stay in the order given, each
 * kept together. Stable, and returns a new array.
 */
export function colourThenSize<T extends { size?: string | null; color?: string | null }>(
  variants: readonly T[],
  settingsOrder?: ReadonlyMap<string, number>,
  articleOf: (v: T) => unknown = () => 0
): T[] {
  const articleRank = new Map<unknown, number>();
  const colourRank = new Map<string, number>();
  for (const v of variants) {
    const article = articleOf(v);
    if (!articleRank.has(article)) articleRank.set(article, articleRank.size);
    const ck = `${articleRank.get(article)}|${colorKey(v.color || '')}`;
    if (!colourRank.has(ck)) colourRank.set(ck, colourRank.size);
  }
  return variants
    .map((v, i) => ({ v, i }))
    .sort((x, y) => {
      const ax = articleRank.get(articleOf(x.v))!;
      const ay = articleRank.get(articleOf(y.v))!;
      if (ax !== ay) return ax - ay;
      const cx = colourRank.get(`${ax}|${colorKey(x.v.color || '')}`)!;
      const cy = colourRank.get(`${ay}|${colorKey(y.v.color || '')}`)!;
      if (cx !== cy) return cx - cy;
      return compareSizes(x.v.size || '', y.v.size || '', settingsOrder) || x.i - y.i;
    })
    .map(({ v }) => v);
}
