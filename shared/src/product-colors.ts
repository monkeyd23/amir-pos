/**
 * What counts as a colour, and when two spellings are the same colour.
 *
 * A colour is free text on the variant ("Rani pink", "Bottle green"). Photos
 * are tagged with one in the ERP and the website groups sizes by it, so the
 * ERP picker, the server's check and the storefront must agree. Shared for
 * that reason.
 */

/** Case and spacing never make two colours different. */
export const colorKey = (name: string): string => name.trim().toLowerCase().replace(/\s+/g, ' ');

/** Placeholders an import leaves behind. They are not a colour a shopper can pick. */
const NOT_A_COLOR = new Set(['', '-', 'na', 'n/a', 'none', 'default', 'assorted', 'multi']);

export const isNamedColor = (name: string | null | undefined): name is string =>
  !!name && !NOT_A_COLOR.has(colorKey(name));

/**
 * The colours a product comes in, each once, spelt the way it was first
 * entered, in the order given.
 */
export function distinctColors(names: (string | null | undefined)[]): string[] {
  const byKey = new Map<string, string>();
  for (const name of names) {
    if (!isNamedColor(name)) continue;
    const key = colorKey(name);
    if (!byKey.has(key)) byKey.set(key, name.trim());
  }
  return [...byKey.values()];
}
