'use client';

/**
 * Colour and size selection, stock, hold countdown and add-to-bag.
 *
 * The interactive half of the product page. Everything above it is server
 * rendered so Google sees the product; this part needs state.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import SizePicker, { SizeOption } from './SizePicker';
import ColorPicker, { ColorOption } from './ColorPicker';
import { rupees, percentOff, sizeWithAge } from '@/lib/format';
import { SHOP_IDENTITY, DELIVERY, COMMERCE } from '@clothing-erp/shared';

export interface BuyPanelProps {
  productName: string;
  articleCode: string;
  /** One per size and colour. */
  variants: SizeOption[];
  /** The colours it comes in; empty when its variants carry none. */
  colors: ColorOption[];
  /** The chosen colour, shared with the gallery. */
  color: string | null;
  onColorChange: (color: string) => void;
  codBlocked: boolean;
  /** False while the shop is browse-only — see shop-config `checkoutEnabled`. */
  checkoutEnabled: boolean;
  /** Shown only until a size is chosen; after that the size's own price is. */
  priceFrom: number;
  priceTo: number;
  mrpFrom: number;
}

export default function BuyPanel({
  productName,
  articleCode,
  variants,
  codBlocked,
  checkoutEnabled,
  priceFrom,
  priceTo,
  mrpFrom,
  colors,
  color,
  onColorChange,
}: BuyPanelProps) {
  const router = useRouter();
  // The sizes on offer are the chosen colour's.
  const sizes = useMemo(
    () => (colors.length && color ? variants.filter((v) => v.color === color) : variants),
    [variants, colors.length, color]
  );
  const firstInStock = useMemo(() => sizes.find((v) => v.inStock) ?? null, [sizes]);
  const [selectedId, setSelectedId] = useState<number | null>(firstInStock?.id ?? null);

  // A new colour keeps the size the shopper had picked when that colour has it
  // in stock, and otherwise moves to its first size that can be bought.
  const lastColor = useRef(color);
  useEffect(() => {
    if (lastColor.current === color) return;
    lastColor.current = color;
    setSelectedId((prevId) => {
      const prevSize = variants.find((v) => v.id === prevId)?.size;
      const same = sizes.find((v) => v.size === prevSize && v.inStock);
      return (same ?? firstInStock)?.id ?? null;
    });
    setAdded(false);
    setError(null);
  }, [color, sizes, firstInStock, variants]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState(false);

  const selected = sizes.find((v) => v.id === selectedId) ?? null;
  const anyInStock = sizes.some((v) => v.inStock);

  // The price follows the chosen size, because sizes of one article are often
  // priced differently (the ERP prices every size on its own). Before a size
  // is chosen the cheapest leads, marked "From" when the others cost more.
  const pricesVary = priceTo > priceFrom;
  const price = selected ? selected.price : priceFrom;
  const mrp = selected ? selected.mrp : mrpFrom;
  const off = percentOff(mrp, price);

  // With a size chosen, the message carries it — so the shop can answer in one
  // reply instead of asking which one. The article code finds the piece in the
  // ERP's product search, which a display name may not.
  const article = `"${productName}" (article ${articleCode})`;
  const inColor = colors.length && color ? ` in ${color}` : '';
  const enquiry = selected
    ? `Hello! I'd like the ${article}${inColor}, size ${selected.size}${
        selected.ageLabel ? ` (${selected.ageLabel})` : ''
      }, at ${rupees(selected.price)}. Is it available?`
    : `Hello! I'm looking at the ${article}${inColor} on your website. Could you help me pick the right size?`;
  const whatsappHref = `https://wa.me/${SHOP_IDENTITY.whatsappNumber}?text=${encodeURIComponent(enquiry)}`;

  async function addToBag(goToCheckout = false) {
    if (!selected) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/shop/cart/items', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ variantId: selected.id, quantity: 1 }),
      });
      const body = await res.json();
      if (!body.success) {
        // A 409 here means the piece went while the shopper was deciding —
        // say so plainly and refresh the page's stock.
        setError(body.error || 'That size has just gone. Please pick another.');
        router.refresh();
        return;
      }
      setAdded(true);
      window.dispatchEvent(new Event('cart:changed'));
      if (goToCheckout) router.push('/cart');
    } catch {
      setError('We could not reach the shop. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <div>
        <div className="flex flex-wrap items-baseline gap-3" aria-live="polite">
          {!selected && pricesVary && <span className="text-[15px] text-muted">From</span>}
          <span className="tnum text-[30px] font-medium" data-testid="price">{rupees(price)}</span>
          {off > 0 && (
            <>
              <span className="tnum text-[17px] text-[#a49a90] line-through">{rupees(mrp)}</span>
              <span className="bg-brand px-2 py-0.5 text-[12px] text-white">{off}% off</span>
            </>
          )}
        </div>
        {selected && pricesVary && (
          <p className="mt-1 text-[13px] text-body">
            Price for size {selected.size}
            {selected.ageLabel ? ` (${selected.ageLabel})` : ''}. Sizes are priced differently.
          </p>
        )}
        <p className="mt-1.5 text-[13px] text-muted">
          Inclusive of all taxes · {COMMERCE.prepaidDiscountPercent}% more off on prepaid
        </p>
      </div>

      {selected && (
        <div className="flex items-center gap-2.5">
          {selected.inStock ? (
            <>
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="#1f7a5c" strokeWidth="1.6" aria-hidden>
                <circle cx="12" cy="12" r="9" />
                <path d="M8.4 12.2 11 14.8 15.8 9.6" />
              </svg>
              <span className="text-[14px] text-ok">
                In stock — dispatched from {DELIVERY.originCity} within {DELIVERY.dispatchDays} days
              </span>
            </>
          ) : (
            <span className="text-[14px] text-muted">This size is sold out just now</span>
          )}
        </div>
      )}

      <ColorPicker colors={colors} selected={color} onSelect={onColorChange} />

      <SizePicker variants={sizes} selectedId={selectedId} onSelect={setSelectedId} />

      {/* Measurements for the chosen size — the second half of the size answer */}
      {selected && (selected.chestInches || selected.lengthInches) && (
        <div className="border border-line bg-sand px-4 py-4">
          <div className="mb-2.5 text-[12.5px] uppercase tracking-[0.1em] text-muted">
            Size {sizeWithAge(selected.size, selected.ageLabel)} measurements
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {selected.chestInches != null && (
              <Measure value={`${selected.chestInches} in`} label="Chest" />
            )}
            {selected.lengthInches != null && (
              <Measure value={`${selected.lengthInches} in`} label="Length" />
            )}
          </div>
          <p className="mt-2.5 text-[12.5px] text-muted">
            Between sizes? Take the larger one — ethnic wear is worn a few times a year and a
            little room is better than none.
          </p>
        </div>
      )}

      {error && (
        <p role="alert" className="border border-brand bg-[#fdf2f5] px-4 py-3 text-[14px] text-brand">
          {error}
        </p>
      )}

      {checkoutEnabled ? (
        <div className="flex flex-col gap-2.5">
          <button
            type="button"
            className="btn-primary"
            disabled={!selected || !selected.inStock || busy}
            onClick={() => addToBag(false)}
          >
            {busy ? 'Adding…' : added ? 'Added — add another?' : anyInStock ? 'Add to bag' : 'Sold out'}
          </button>
          <button
            type="button"
            className="btn-brand"
            disabled={!selected || !selected.inStock || busy}
            onClick={() => addToBag(true)}
          >
            Buy it now
          </button>
          <a href={whatsappHref} target="_blank" rel="noreferrer" className="btn-ghost flex items-center justify-center gap-2.5">
            <WhatsAppIcon />
            Tell us your child&rsquo;s age and we&rsquo;ll pick the size
          </a>
        </div>
      ) : (
        /* Browse-only. Rather than a dead button, send the shopper somewhere
           that actually works — the shop answers WhatsApp all day. */
        <div className="flex flex-col gap-3">
          <a
            href={whatsappHref}
            target="_blank"
            rel="noreferrer"
            className="btn-brand flex items-center justify-center gap-2.5 no-underline"
          >
            <WhatsAppIcon light />
            {selected?.inStock ? 'Reserve this on WhatsApp' : 'Ask about this on WhatsApp'}
          </a>
          <p className="text-center text-[13px] text-muted">
            Online payment is opening soon. For now we take orders on WhatsApp and
            put the piece aside for you.
          </p>
        </div>
      )}

      {added && checkoutEnabled && (
        <a href="/cart" className="text-center text-[14px] underline hover:text-brand">
          Go to your bag
        </a>
      )}

      {codBlocked && (
        <p className="text-[12.5px] text-muted">This item is prepaid only.</p>
      )}
    </div>
  );
}

function WhatsAppIcon({ light }: { light?: boolean }) {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none"
         stroke={light ? 'currentColor' : '#1f7a5c'} strokeWidth="1.4" aria-hidden>
      <path d="M20 11.5a8 8 0 0 1-11.9 7L4 20l1.6-4A8 8 0 1 1 20 11.5Z" />
    </svg>
  );
}

function Measure({ value, label }: { value: string; label: string }) {
  return (
    <div className="flex flex-col">
      <span className="tnum text-[15px]">{value}</span>
      <span className="text-[12px] text-muted">{label}</span>
    </div>
  );
}
