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

  it('gives every new product its own code, without the caller asking', async () => {
    const a = await makeFixture(1);
    const b = await makeFixture(1);
    const [pa, pb] = await Promise.all([
      prisma.product.findUniqueOrThrow({ where: { id: a.productId } }),
      prisma.product.findUniqueOrThrow({ where: { id: b.productId } }),
    ]);
    expect(pa.articleCode).toMatch(ARTICLE_CODE);
    expect(pb.articleCode).toMatch(ARTICLE_CODE);
    expect(pa.articleCode).not.toBe(pb.articleCode);
  });

  it('lands on the product page, however the code was typed, and survives a rename', async () => {
    const { productId } = await makeFixture(1);
    const { articleCode } = await prisma.product.findUniqueOrThrow({ where: { id: productId } });

    await prisma.product.update({ where: { id: productId }, data: { slug: `renamed-${productId}` } });
    expect(await resolveArticleCode(articleCode.toLowerCase())).toEqual({ slug: `renamed-${productId}` });
  });

  it('does not reveal a product that is off the website, or a code that does not exist', async () => {
    const { productId } = await makeFixture(1);
    const { articleCode } = await prisma.product.update({
      where: { id: productId },
      data: { onlineVisible: false },
    });
    await expect(resolveArticleCode(articleCode)).rejects.toThrow('Product not found');
    await expect(resolveArticleCode('not-a-code')).rejects.toThrow('Product not found');
  });

  it('finds the product when a shopper searches for its code', async () => {
    const { productId } = await makeFixture(1);
    // The listing leaves out products without a photo unless told otherwise.
    await prisma.productImage.create({ data: { productId, url: 'https://shop.example.com/media/x.webp', isPrimary: true } });
    const { articleCode } = await prisma.product.findUniqueOrThrow({ where: { id: productId } });
    const { items } = await listProducts({ q: articleCode.toLowerCase() });
    expect(items.map((p: any) => p.id)).toEqual([productId]);
  });
});
