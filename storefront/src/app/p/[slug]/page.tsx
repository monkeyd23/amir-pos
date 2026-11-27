import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getProduct, getShopConfig } from '@/lib/api';
import ProductView from '@/components/ProductView';
import ProductCard from '@/components/ProductCard';
import { SITE_URL } from '@/lib/config';

export const revalidate = 60;

type Params = { params: { slug: string } };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const res = await getProduct(params.slug);
  if (!res.success) return { title: 'Not found' };
  const p = res.data;
  return {
    title: p.metaTitle || p.name,
    description:
      p.metaDescription ||
      `${p.name} — sizes ${p.madeInSizes[0]?.size} to ${p.madeInSizes[p.madeInSizes.length - 1]?.size}. Free delivery, 7-day exchange.`,
    alternates: { canonical: `/p/${p.slug}` },
    openGraph: {
      title: p.name,
      images: p.images.length ? [{ url: p.images[0].url }] : [],
      type: 'website',
    },
  };
}

export default async function ProductPage({ params }: Params) {
  const [res, cfg] = await Promise.all([getProduct(params.slug), getShopConfig()]);
  if (!res.success) notFound();
  const p = res.data;
  const checkoutEnabled = Boolean(cfg.success && cfg.data.checkoutEnabled);

  // A sold-out product keeps its URL and returns 200 with an out-of-stock
  // state — a 404 would throw away the search equity every time a size runs out.
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: p.name,
    description: p.description ?? undefined,
    image: p.images.map((i: any) => i.url),
    brand: { '@type': 'Brand', name: p.brand?.name ?? 'Sabiha’s Ethnic' },
    offers: {
      '@type': 'AggregateOffer',
      priceCurrency: 'INR',
      lowPrice: p.priceFrom,
      highPrice: p.priceTo,
      offerCount: p.variants.length,
      availability: p.inStock
        ? 'https://schema.org/InStock'
        : 'https://schema.org/OutOfStock',
      url: `${SITE_URL}/p/${p.slug}`,
    },
  };

  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />

      <div className="shell py-6">
        <nav aria-label="Breadcrumb" className="mb-4 text-[12.5px] text-muted">
          <Link href="/" className="hover:text-ink">Home</Link>
          {p.category && (
            <>
              {' / '}
              <Link href={`/c/${p.category.slug}`} className="hover:text-ink">{p.category.name}</Link>
            </>
          )}
          {' / '}
          <span>{p.name}</span>
        </nav>

        <ProductView
          images={p.images}
          colors={p.colors ?? []}
          productName={p.name}
          articleCode={p.articleCode}
          priceFrom={p.priceFrom}
          priceTo={p.priceTo}
          mrpFrom={p.mrpFrom}
          variants={p.variants}
          codBlocked={p.codBlocked}
          checkoutEnabled={checkoutEnabled}
          header={
            <div>
              <h1 className="text-[28px] leading-tight sm:text-[31px]">{p.name}</h1>
              {p.category && (
                <p className="mt-2 text-[13px] text-muted">
                  {[p.audience, p.category.name].filter(Boolean).join(' · ')}
                </p>
              )}
              {/* Shoppers quote it in a call or a chat, and it finds the piece in search. */}
              <p className="mt-1 text-[12.5px] text-muted">
                Article code <span className="font-medium tracking-wider text-body">{p.articleCode}</span>
              </p>
            </div>
          }
          footer={
            p.description && (
              <p className="border-t border-line pt-5 text-[14.5px] leading-relaxed text-body">
                {p.description}
              </p>
            )
          }
        />

        {p.related?.length > 0 && (
          <section className="mt-14 border-t border-line pt-9">
            <h2 className="mb-6 font-display text-[26px]">You may also like</h2>
            <div className="grid grid-cols-2 gap-5 sm:gap-6 lg:grid-cols-4">
              {p.related.map((r: any) => (
                <ProductCard key={r.id} product={r} />
              ))}
            </div>
          </section>
        )}
      </div>
    </>
  );
}
