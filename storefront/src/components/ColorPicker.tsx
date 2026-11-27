'use client';

/**
 * The colour selector, above the sizes: a shopper picks the colour first, and
 * the sizes and photos follow it.
 *
 * A colour with nothing in stock stays visible and choosable, struck through,
 * for the same reason a sold-out size does: its photos still sell the style,
 * and the shop can be asked when it is back.
 */

export interface ColorOption {
  name: string;
  hex: string | null;
  inStock: boolean;
}

export default function ColorPicker({
  colors,
  selected,
  onSelect,
}: {
  colors: ColorOption[];
  selected: string | null;
  onSelect: (name: string) => void;
}) {
  if (colors.length === 0) return null;

  return (
    <div>
      <div className="mb-2.5 text-[12.5px] uppercase tracking-[0.1em] text-muted">
        Colour{selected ? <span className="ml-1.5 normal-case tracking-normal text-body">· {selected}</span> : null}
      </div>
      <div role="radiogroup" aria-label="Choose a colour" className="flex flex-wrap gap-2">
        {colors.map((c) => {
          const isSelected = c.name === selected;
          return (
            <button
              key={c.name}
              type="button"
              role="radio"
              aria-checked={isSelected}
              aria-label={`${c.name}${c.inStock ? '' : ' — sold out'}`}
              onClick={() => onSelect(c.name)}
              className={[
                'flex min-h-[44px] items-center gap-2 border px-3 py-2 text-[14px] transition-colors',
                isSelected ? 'border-ink bg-ink text-white' : 'border-rule hover:border-ink',
                !c.inStock && !isSelected ? 'text-[#a49a90]' : '',
              ].join(' ')}
            >
              {c.hex && (
                <span
                  aria-hidden
                  className="h-4 w-4 shrink-0 rounded-full border border-black/15"
                  style={{ backgroundColor: c.hex }}
                />
              )}
              <span className={c.inStock ? '' : 'line-through'}>{c.name}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
