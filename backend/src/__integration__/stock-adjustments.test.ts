/**
 * KAN-28: the Stock Adjustments report against a real database. Only manual
 * stock-outs are listed (stamped ones and the older unstamped ones), never a
 * stock-in, a stock take, the till's top-up or a sale, and stock before/after
 * is worked back exactly from today's stock.
 */
import { MovementType } from '@prisma/client';
import { describeDb, makeFixture, prisma } from './helpers';
import { inventoryService } from '../modules/inventory/service';
import { stockAdjustments } from '../modules/reports/stock-adjustments';

describeDb('stock adjustments report', () => {
  afterAll(async () => prisma.$disconnect());

  it('lists manual removals only, newest first, with stock before and after', async () => {
    const f = await makeFixture(10);
    const inv = { variantId_branchId: { variantId: f.variantId, branchId: f.branchId } };
    const raw = (quantity: number, type: MovementType, notes: string, referenceType: string | null = null) =>
      prisma.$transaction([
        prisma.inventory.update({ where: inv, data: { quantity: { increment: quantity } } }),
        prisma.inventoryMovement.create({
          data: { variantId: f.variantId, branchId: f.branchId, type, quantity, notes, referenceType, createdBy: f.userId },
        }),
      ]);

    await inventoryService.adjustStock({ variantId: f.variantId, branchId: f.branchId, quantity: -3, reason: 'Damaged / write-off' }, f.userId); // 10 -> 7
    await raw(-2, MovementType.adjustment, 'Item lost'); // a pre-KAN-28 hand removal, no stamp: 7 -> 5
    await inventoryService.adjustStock({ variantId: f.variantId, branchId: f.branchId, quantity: 4, reason: 'Found stock (physical recount)' }, f.userId); // stock-in: 9
    await inventoryService.reconcileStock({ branchId: f.branchId, reason: 'Count', counts: [{ variantId: f.variantId, physicalCount: 8 }] }, f.userId); // stock take: 8
    await raw(-1, MovementType.adjustment, 'Count (shrinkage)'); // a pre-KAN-28 stock take: 7
    await raw(1, MovementType.adjustment, 'Auto stock-in — sold while out of stock', 'sale'); // till top-up: 8
    await raw(-2, MovementType.sale, 'Sale', 'sale'); // a sale: 6
    await inventoryService.adjustStock({ variantId: f.variantId, branchId: f.branchId, quantity: -6, reason: 'Item lost' }, f.userId); // 6 -> 0

    const rows = await stockAdjustments(f.branchId);
    expect(rows.map((r) => [r.removed, r.stockBefore, r.stockAfter, r.reason])).toEqual([
      [6, 6, 0, 'Item lost'],
      [2, 7, 5, 'Item lost'],
      [3, 10, 7, 'Damaged / write-off'],
    ]);
    expect(rows[0]).toMatchObject({ size: '24', color: 'Peach', purchasePrice: 800, salePrice: 1450, mrp: 1650, user: 'Test' });

    const zero = await stockAdjustments(f.branchId, { zeroOnly: true });
    expect(zero.map((r) => r.removed)).toEqual([6]);

    // Kept after the stock is gone, and a date range in India time finds it.
    const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
    expect((await stockAdjustments(f.branchId, { from: today, to: today })).length).toBe(3);
    expect((await stockAdjustments(f.branchId, { to: '2000-01-01' })).length).toBe(0);
  });
});
