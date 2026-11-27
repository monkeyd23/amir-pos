'use client';

/**
 * The product page's two columns, sharing one choice: the colour. The gallery
 * shows the chosen colour's photos and the buy panel its sizes.
 *
 * The title and description arrive already rendered from the server (as
 * `header` and `footer`), so only the parts that react to the colour run here.
 */
import { ReactNode, useMemo, useState } from 'react';
import ProductGallery, { GalleryImage } from './ProductGallery';
import BuyPanel, { BuyPanelProps } from './BuyPanel';
import { ColorOption } from './ColorPicker';

export interface ProductColor extends ColorOption {
  images: GalleryImage[];
}

interface Props extends Omit<BuyPanelProps, 'colors' | 'color' | 'onColorChange'> {
  images: GalleryImage[];
  colors: ProductColor[];
  header: ReactNode;
  footer: ReactNode;
}

export default function ProductView({ images, colors, header, footer, ...buy }: Props) {
  // Open on the colour of the first size that can be bought, so the page never
  // leads with a sold-out colour when another is on the shelf.
  const initial = useMemo(() => {
    const firstInStock = buy.variants.find((v) => v.inStock && v.color);
    return firstInStock?.color ?? colors.find((c) => c.inStock)?.name ?? colors[0]?.name ?? null;
  }, [buy.variants, colors]);
  const [color, setColor] = useState<string | null>(initial);

  const gallery = colors.find((c) => c.name === color)?.images ?? images;

  return (
    <div className="grid gap-10 lg:grid-cols-[1.15fr_1fr]">
      <ProductGallery images={gallery} name={buy.productName} />
      <div className="flex flex-col gap-5">
        {header}
        <BuyPanel {...buy} colors={colors} color={color} onColorChange={setColor} />
        {footer}
      </div>
    </div>
  );
}
