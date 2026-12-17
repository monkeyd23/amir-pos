import { colourThenSize, sizeOrderFrom } from '@clothing-erp/shared';

/**
 * KAN-37: labels print all sizes of one colour, smallest first, before the
 * next colour. Colours keep the order they were entered in.
 */
const v = (size: string, color: string, article = 1) => ({ size, color, article });
const seq = (list: { size: string; color: string }[]) => list.map((x) => `${x.color} ${x.size}`);

describe('colourThenSize', () => {
  it('groups by colour, then sizes ascending, colours in the order they first appear', () => {
    // As created by the generator in size-first order.
    const created = ['20', '22', '24', '26', '28'].flatMap((s) => [v(s, 'Red'), v(s, 'Green'), v(s, 'Blue')]);
    expect(seq(colourThenSize(created))).toEqual([
      'Red 20', 'Red 22', 'Red 24', 'Red 26', 'Red 28',
      'Green 20', 'Green 22', 'Green 24', 'Green 26', 'Green 28',
      'Blue 20', 'Blue 22', 'Blue 24', 'Blue 26', 'Blue 28',
    ]);
  });

  it('sorts numeric sizes by value, letter sizes in garment order, Free last', () => {
    expect(seq(colourThenSize([v('100', 'Red'), v('8', 'Red'), v('22', 'Red')]))).toEqual(['Red 8', 'Red 22', 'Red 100']);
    expect(seq(colourThenSize([v('Free', 'Red'), v('XL', 'Red'), v('S', 'Red'), v('M', 'Red')]))).toEqual([
      'Red S', 'Red M', 'Red XL', 'Red Free',
    ]);
  });

  it('follows the Settings size order where it names the sizes', () => {
    const order = sizeOrderFrom([{ name: 'Kids', sortOrder: 1 }, { name: 'Adult', sortOrder: 2 }]);
    expect(seq(colourThenSize([v('Adult', 'Red'), v('Kids', 'Red')], order))).toEqual(['Red Kids', 'Red Adult']);
  });

  it('treats two spellings of one colour as the same colour', () => {
    expect(seq(colourThenSize([v('22', 'Rani Pink'), v('20', 'Navy'), v('20', 'rani pink')]))).toEqual([
      'rani pink 20', 'Rani Pink 22', 'Navy 20',
    ]);
  });

  it('keeps different articles apart, in the order given', () => {
    const list = [v('22', 'Red', 2), v('20', 'Blue', 1), v('20', 'Red', 2), v('22', 'Blue', 1)];
    expect(colourThenSize(list, undefined, (x) => x.article).map((x) => `${x.article} ${x.color} ${x.size}`)).toEqual([
      '2 Red 20', '2 Red 22', '1 Blue 20', '1 Blue 22',
    ]);
  });
});
