'use client';

/**
 * The product photos: one large, the rest as thumbnails that swap into it.
 *
 * The photos given are the chosen colour's (see `colors` on the product), so
 * picking a colour replaces the whole set and starts again from its first.
 */
import { useEffect, useState } from 'react';

export interface GalleryImage {
  url: string;
  alt: string | null;
}

export default function ProductGallery({ images, name }: { images: GalleryImage[]; name: string }) {
  const [active, setActive] = useState(0);
  // A new colour brings a new set of photos; show its first one.
  useEffect(() => setActive(0), [images]);

  const main = images[active] ?? images[0];

  return (
    <div className="flex flex-col gap-2.5">
      <div className="aspect-[4/5] bg-shell">
        {main ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={main.url} alt={main.alt || name} className="h-full w-full object-cover" />
        ) : (
          <span className="flex h-full items-center justify-center text-[10px] uppercase tracking-[0.2em] text-[#bbaa9c]">
            Photograph
          </span>
        )}
      </div>
      {images.length > 1 && (
        <div className="grid grid-cols-4 gap-2.5 sm:grid-cols-5">
          {images.map((img, i) => (
            <button
              key={img.url}
              type="button"
              onClick={() => setActive(i)}
              aria-label={`Show photo ${i + 1} of ${images.length}`}
              aria-current={i === active}
              className={[
                'aspect-[4/5] overflow-hidden border transition-colors',
                i === active ? 'border-ink' : 'border-transparent hover:border-rule',
              ].join(' ')}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={img.url}
                alt={img.alt || `${name} view ${i + 1}`}
                loading="lazy"
                className="h-full w-full object-cover"
              />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
