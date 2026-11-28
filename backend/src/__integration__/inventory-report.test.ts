/**
 * The Real Time Inventory Report (KAN-11) against a real database: stock as it
 * stands, landing cost with no cost-price fallback, purchase date from when the
 * variant was added into the inventory, and age from the last bill.
 */
import { describeDb, makeFixture, prisma } from './helpers';
import { posService } from '../modules/pos/service';
import { stockReport } from '../modules/reports/inventory-stock';
import { dateOnly } from '../utils/ist';
import { tradingDayAt } from '../utils/business-date';

describeDb('inventory report', () => {
  afterAll(async () => prisma.$disconnect());

  it('values stock at landing cost, ages it from the last sale, and blanks a missing landing cost', async () => {
    const f = await makeFixture(5);
    await prisma.productVariant.update({ where: { id: f.variantId }, data: { landingOverride: 435 } });
    // Added into the inventory 120 days ago (India time).
    const added = new Date(tradingDayAt().getTime() - 120 * 86400_000 + 6 * 3600_000);
    await prisma.inventory.update({
      where: { variantId_branchId: { variantId: f.variantId, branchId: f.branchId } },
      data: { createdAt: added },
    });

    // A second variant of the same article with no landing cost of its own,
    // on an article with none either: listed, but no value.
    const base = await prisma.productVariant.findUniqueOrThrow({ where: { id: f.variantId } });
    await prisma.product.update({ where: { id: f.productId }, data: { landingPrice: null } });
    const bare = await prisma.productVariant.create({
      data: { productId: f.productId, sku: `${base.sku}-B`, barcode: `${base.barcode}-B`, size: '2-3(18)', color: 'Mint', costOverride: 300, landingOverride: null },
    });
    await prisma.inventory.create({ data: { variantId: bare.id, branchId: f.branchId, quantity: 2 } });

    const before = await stockReport(f.branchId);
    const main = before.rows.find((r) => r.variantId === f.variantId)!;
    expect(main).toMatchObject({ qty: 5, landingCost: 435, stockValue: 2175, lastSaleDate: null, ageDays: 120, bucket: '91+' });
    expect(main.purchaseDate).toBe(new Date(added.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10));
    const noLanding = before.rows.find((r) => r.variantId === bare.id)!;
    expect(noLanding).toMatchObject({ qty: 2, costPrice: 300, landingCost: null, stockValue: null });

    // Sell one today: the variant is now 0 days old.
    await prisma.posSession.create({
      data: { userId: f.userId, branchId: f.branchId, openingAmount: 0, status: 'open', businessDate: tradingDayAt() },
    });
    await posService.checkout(
      { items: [{ barcode: base.barcode, quantity: 1 }], clientRef: `inv-${f.variantId}`, payments: [{ method: 'cash', amount: 1450 }] } as any,
      f.userId,
      f.branchId
    );
    const after = (await stockReport(f.branchId)).rows.find((r) => r.variantId === f.variantId)!;
    expect(after).toMatchObject({ qty: 4, stockValue: 1740, ageDays: 0, bucket: '0-30' });
    expect(after.lastSaleDate).toBe(dateOnly(after.lastSaleDate!).toISOString().slice(0, 10));
  });
});
