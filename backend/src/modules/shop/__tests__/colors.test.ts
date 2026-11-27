import { colorKey, galleryFor, isNamedColor, shopColors } from '../colors';

const img = (url: string, color: string | null = null) => ({ url, alt: null, width: 800, height: 1000, color });

describe('isNamedColor', () => {
  it('rejects the placeholders an import leaves behind', () => {
    for (const c of ['', ' ', '-', 'NA', 'n/a', 'Default', 'none', null, undefined]) {
      expect(isNamedColor(c)).toBe(false);
    }
  });

  it('accepts a real colour', () => {
    expect(isNamedColor('Rani pink')).toBe(true);
  });
});

describe('colorKey', () => {
  it('ignores case and spacing', () => {
    expect(colorKey('  Bottle   Green ')).toBe(colorKey('bottle green'));
  });
});

describe('galleryFor', () => {
  const photos = [img('p1', 'Purple'), img('chart'), img('g1', 'Green'), img('p2', 'purple'), img('back')];

  it("shows the colour's own photos first, then the ones that suit every colour", () => {
    expect(galleryFor(photos, 'Purple').map((i) => i.url)).toEqual(['p1', 'p2', 'chart', 'back']);
    expect(galleryFor(photos, 'Green').map((i) => i.url)).toEqual(['g1', 'chart', 'back']);
  });

  it('shows the untagged photos for a colour with none of its own', () => {
    expect(galleryFor(photos, 'Mint').map((i) => i.url)).toEqual(['chart', 'back']);
  });

  it('shows every photo rather than nothing when all are tagged to other colours', () => {
    const tagged = [img('p1', 'Purple'), img('g1', 'Green')];
    expect(galleryFor(tagged, 'Mint').map((i) => i.url)).toEqual(['p1', 'g1']);
  });

  it('treats a placeholder tag as untagged', () => {
    expect(galleryFor([img('x', '-'), img('p1', 'Purple')], 'Green').map((i) => i.url)).toEqual(['x']);
  });

  it('keeps the shop order with no colour chosen', () => {
    expect(galleryFor(photos, null)).toBe(photos);
  });
});

describe('shopColors', () => {
  const variants = [
    { color: 'Purple', inStock: false },
    { color: 'Green', inStock: true },
    { color: 'purple ', inStock: true },
    { color: '-', inStock: true },
    { color: 'Mint', inStock: false },
  ];

  it('lists each colour once, in variant order, spelt as first entered', () => {
    const colors = shopColors(variants, [], new Map());
    expect(colors.map((c) => c.name)).toEqual(['Purple', 'Green', 'Mint']);
  });

  it('marks a colour in stock when any of its sizes is', () => {
    const colors = shopColors(variants, [], new Map());
    expect(colors.map((c) => c.inStock)).toEqual([true, true, false]);
  });

  it("prefers the colour master's swatch, then a known shade, then none", () => {
    const colors = shopColors(
      [{ color: 'Purple', inStock: true }, { color: 'Mint', inStock: true }, { color: 'Sunset haze', inStock: true }],
      [],
      new Map([['purple', '#9333EA']])
    );
    expect(colors.map((c) => c.hex)).toEqual(['#9333EA', '#a8dcc4', null]);
  });

  it("gives each colour its own gallery, without the tag", () => {
    const colors = shopColors(
      [{ color: 'Purple', inStock: true }, { color: 'Green', inStock: true }],
      [img('p1', 'Purple'), img('g1', 'Green'), img('chart')],
      new Map()
    );
    expect(colors[0].images.map((i) => i.url)).toEqual(['p1', 'chart']);
    expect(colors[1].images.map((i) => i.url)).toEqual(['g1', 'chart']);
    expect(colors[0].images[0]).not.toHaveProperty('color');
  });

  it('is empty when no variant carries a real colour', () => {
    expect(shopColors([{ color: '-', inStock: true }], [img('a')], new Map())).toEqual([]);
  });
});
