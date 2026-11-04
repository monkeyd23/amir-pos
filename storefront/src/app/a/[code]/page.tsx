import { notFound, redirect } from 'next/navigation';
import { resolveArticle } from '@/lib/api';

/**
 * shop.sabihasethnic.com/a/<article code>: the short, permanent address of a
 * product. It sends the shopper on to the product page, whose own address
 * follows the product's name and so changes when the product is renamed.
 */
export default async function ArticlePage({ params }: { params: { code: string } }) {
  const res = await resolveArticle(params.code);
  if (!res.success) notFound();
  redirect(`/p/${res.data.slug}`);
}
