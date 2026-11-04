/**
 * Article codes against a real database: the database assigns them, and
 * shop.sabihasethnic.com/a/<code> resolves only for a product on the website.
 */
import { describeDb, makeFixture, prisma } from './helpers';
import { ARTICLE_CODE } from '../modules/products/article-code';
import { resolveArticleCode, listProducts } from '../modules/shop/catalog';

describeDb('article codes', () => {
  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('numbers new products in order, without the caller asking', async () => {
    const a = await makeFixture(1);
    const b = await makeFixture(1);
    const [pa, pb] = await Promise.all([
      prisma.product.findUniqueOrThrow({ where: { id: a.productId } }),
      prisma.product.findUniqueOrThrow({ where: { id: b.productId } }),
    ]);
    expect(pa.articleCode).toMatch(ARTICLE_CODE);
    expect(pb.articleCode).toMatch(ARTICLE_CODE);
    expect(Number(pb.articleCode)).toBe(Number(pa.articleCode) + 1);
  });

  it('pads to three digits and grows past 999 instead of cutting it short', async () => {
    const [{ last }] = await prisma.$queryRaw<{ last: bigint }[]>`SELECT last_value AS last FROM article_code_seq`;
    try {
      await prisma.$queryRaw`SELECT setval('article_code_seq', 6)`;
      const [{ code: seven }] = await prisma.$queryRaw<{ code: string }[]>`SELECT new_article_code() AS code`;
      await prisma.$queryRaw`SELECT setval('article_code_seq', 998)`;
      const [{ code: nines }] = await prisma.$queryRaw<{ code: string }[]>`SELECT new_article_code() AS code`;
      const [{ code: thousand }] = await prisma.$queryRaw<{ code: string }[]>`SELECT new_article_code() AS code`;
      expect([seven, nines, thousand]).toEqual(['007', '999', '1000']);
    } finally {
      await prisma.$queryRaw`SELECT setval('article_code_seq', ${Number(last)})`;
    }
  });

  it('lands on the product page with or without the leading zeros, and survives a rename', async () => {
    const { productId } = await makeFixture(1);
    const { articleCode } = await prisma.product.findUniqueOrThrow({ where: { id: productId } });

    await prisma.product.update({ where: { id: productId }, data: { slug: `renamed-${productId}` } });
    expect(await resolveArticleCode(String(Number(articleCode)))).toEqual({ slug: `renamed-${productId}` });
  });

  it('does not reveal a product that is off the website, or a code that does not exist', async () => {
    const { productId } = await makeFixture(1);
    const { articleCode } = await prisma.product.update({
      where: { id: productId },
      data: { onlineVisible: false },
    });
    await expect(resolveArticleCode(articleCode)).rejects.toThrow('Product not found');
    await expect(resolveArticleCode('not-a-code')).rejects.toThrow('Product not found');
    await expect(resolveArticleCode('99999999')).rejects.toThrow('Product not found');
  });

  it('finds the product when a shopper searches for its code', async () => {
    const { productId } = await makeFixture(1);
    // The listing leaves out products without a photo unless told otherwise.
    await prisma.productImage.create({ data: { productId, url: 'https://shop.example.com/media/x.webp', isPrimary: true } });
    const { articleCode } = await prisma.product.findUniqueOrThrow({ where: { id: productId } });
    const { items } = await listProducts({ q: articleCode });
    expect(items.map((p: any) => p.id)).toEqual([productId]);
  });
});
