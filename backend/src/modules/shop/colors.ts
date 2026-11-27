/**
 * Colours on the product page: which colours an article comes in, and which
 * photos to show for each.
 *
 * A colour is free text on the variant ("Rani pink", "Bottle green"), so every
 * comparison here is on a normalised key. A photo is tagged with a colour in
 * the ERP (`ProductImage.color`); an untagged photo suits every colour. What
 * counts as a colour is shared with the ERP (`@clothing-erp/shared`).
 *
 * Pure, so the rules are tested without a database.
 */

import { colorKey, isNamedColor } from '@clothing-erp/shared';

export { colorKey, isNamedColor };

/**
 * Swatches for shades the ERP's colour master does not list yet. The master's
 * own hex always wins; a shade in neither shows as its name alone.
 */
const FALLBACK_HEX: Record<string, string> = {
  black: '#1a1a1a',
  white: '#ffffff',
  ivory: '#f6f1e3',
  cream: '#f5ecd2',
  beige: '#e5d5b5',
  peach: '#f7c3a3',
  mint: '#a8dcc4',
  'bottle green': '#0f5132',
  green: '#2f8f4e',
  'dark green': '#1f5133',
  olive: '#6b7a2f',
  mustard: '#d4a017',
  yellow: '#eab308',
  orange: '#ea7a1e',
  red: '#c62828',
  maroon: '#7a1f2b',
  wine: '#6d1a36',
  'rani pink': '#d61c74',
  pink: '#ec4899',
  'baby pink': '#f6c1d4',
  lilac: '#c8a2d8',
  lavender: '#c9b6e4',
  purple: '#7e3a9e',
  navy: '#1e2a55',
  blue: '#2563eb',
  'dark blue': '#1e3a8a',
  'sky blue': '#7cc4ec',
  'royal blue': '#2a4fb5',
  teal: '#14757a',
  grey: '#8a8a8a',
  gray: '#8a8a8a',
  silver: '#c0c0c0',
  gold: '#c9a227',
  brown: '#78350f',
};

export interface ColorVariant {
  color: string;
  inStock: boolean;
}

export interface ColorImage {
  url: string;
  alt: string | null;
  width: number | null;
  height: number | null;
  color: string | null;
}

export interface ShopColor {
  name: string;
  /** For the swatch; null when nothing knows this shade. */
  hex: string | null;
  /** Some size of this colour can be bought today. */
  inStock: boolean;
  /** The gallery while this colour is chosen, in the shop's photo order. */
  images: Omit<ColorImage, 'color'>[];
}

/**
 * The photos to show for one colour: its own photos first, then the ones that
 * suit every colour, both in the shop's order. A colour with no photos of its
 * own shows the untagged ones, and if every photo is tagged to some OTHER
 * colour it shows them all: a picture of the style beats a blank gallery.
 */
export function galleryFor<T extends ColorImage>(images: T[], color: string | null): T[] {
  if (!color) return images;
  const key = colorKey(color);
  const own = images.filter((i) => i.color && colorKey(i.color) === key);
  const shared = images.filter((i) => !isNamedColor(i.color));
  const gallery = [...own, ...shared];
  return gallery.length > 0 ? gallery : images;
}

/**
 * The colours an article comes in, in the order its variants arrive (the
 * catalogue sorts them by size), each spelt the way it was first entered.
 */
export function shopColors(
  variants: ColorVariant[],
  images: ColorImage[],
  hexByKey: Map<string, string>
): ShopColor[] {
  const byKey = new Map<string, { name: string; inStock: boolean }>();
  for (const v of variants) {
    if (!isNamedColor(v.color)) continue;
    const key = colorKey(v.color);
    const seen = byKey.get(key);
    if (seen) seen.inStock = seen.inStock || v.inStock;
    else byKey.set(key, { name: v.color.trim(), inStock: v.inStock });
  }

  return [...byKey.entries()].map(([key, c]) => ({
    name: c.name,
    hex: hexByKey.get(key) ?? FALLBACK_HEX[key] ?? null,
    inStock: c.inStock,
    images: galleryFor(images, c.name).map(({ color: _color, ...rest }) => rest),
  }));
}
