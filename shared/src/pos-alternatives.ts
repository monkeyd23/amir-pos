import { colorKey } from './product-colors';

/**
 * KAN-34: once an article is on the bill, the Owner and the Manager can look
 * up its other sizes and colours and how many of each are in stock, to offer
 * the customer an alternative without leaving the till. Stock viewing only:
 * nothing is ever added to the bill from it. The SERVER applies the role rule,
 * the till only uses it to decide whether to show the button.
 */
export const ALTERNATIVES_ROLES: readonly string[] = ['owner', 'manager'];

export function canSeeAlternatives(role: string | null | undefined): boolean {
  return !!role && ALTERNATIVES_ROLES.includes(role);
}

export interface AlternativeVariant {
  variantId: number;
  size: string;
  color: string;
  barcode: string;
  /** What the till would charge for it (the clearance price on a clearance piece). */
  price: number;
  mrp: number | null;
  clearance: boolean;
  /** On hand at this branch. */
  stock: number;
  /** On hand at every other branch together. */
  stockElsewhere: number;
}

export interface ArticleAlternatives {
  articleCode: string;
  productName: string;
  /** The variant that was scanned. */
  variantId: number;
  variants: AlternativeVariant[];
}

export interface AlternativesGrid {
  sizes: string[];
  colors: string[];
  /** cells[colourIndex][sizeIndex], null where the article has no such variant. */
  cells: (AlternativeVariant | null)[][];
}

const sizeKey = (s: string) => s.trim().toLowerCase().replace(/\s+/g, '');

/**
 * Colours down, sizes across. `variants` arrive in size order from the server;
 * that order is kept for the columns. Two spellings of one colour share a row.
 */
export function alternativesGrid(variants: AlternativeVariant[]): AlternativesGrid {
  const sizes: string[] = [];
  const sizeIndex = new Map<string, number>();
  const colors: string[] = [];
  const colorIndex = new Map<string, number>();
  for (const v of variants) {
    const sk = sizeKey(v.size || '');
    if (!sizeIndex.has(sk)) {
      sizeIndex.set(sk, sizes.length);
      sizes.push(v.size || '');
    }
    const ck = colorKey(v.color || '');
    if (!colorIndex.has(ck)) {
      colorIndex.set(ck, colors.length);
      colors.push((v.color || '').trim());
    }
  }
  const cells = colors.map(() => sizes.map((): AlternativeVariant | null => null));
  for (const v of variants) {
    const row = colorIndex.get(colorKey(v.color || ''))!;
    const col = sizeIndex.get(sizeKey(v.size || ''))!;
    const existing = cells[row][col];
    // Two variants in one cell (duplicate size + colour) show their stock together.
    cells[row][col] = existing
      ? { ...existing, stock: existing.stock + v.stock, stockElsewhere: existing.stockElsewhere + v.stockElsewhere }
      : v;
  }
  return { sizes, colors, cells };
}
