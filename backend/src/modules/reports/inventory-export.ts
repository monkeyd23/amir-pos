import * as XLSX from 'xlsx';
import {
  AGING_BUCKETS,
  agingBreakdown,
  bucketTotals,
  byAgeDescending,
  DEAD_STOCK_BUCKET,
  formatDdMmYyyy,
  StockRow,
  stockTotals,
} from '@clothing-erp/shared';

type Cell = string | number | null;

/**
 * The Inventory Report as an Excel workbook (KAN-11), for checking what the
 * system holds against the shelf. Built from the very rows the screen shows,
 * with the same shared bucket and size rules, so the two always agree.
 *
 *   Summary            totals, the five aging buckets, category and size breakdowns
 *   Current Stock      every variant in stock, with its age and bucket
 *   Dead Stock (91+)   what has not sold in over 90 days, oldest first
 *   Stock Count        system qty beside an empty "Counted Qty" column; the
 *                      difference fills in as counts are typed
 *   Missing Landing Cost  only when there are any: the rows left out of value
 *
 * Numbers stay numbers and dates read DD-MM-YYYY. A blank landing cost or
 * value stays an empty cell.
 */
export function inventoryWorkbook(report: { asOf: string; rows: StockRow[] }): Buffer {
  const asOf = formatDdMmYyyy(report.asOf);
  const rows = [...report.rows].sort(byArticle);
  const wb = XLSX.utils.book_new();
  const add = (name: string, aoa: Cell[][], widths: number[]) => {
    const sheet = XLSX.utils.aoa_to_sheet(aoa);
    sheet['!cols'] = widths.map((wch) => ({ wch }));
    XLSX.utils.book_append_sheet(wb, sheet, name);
    return sheet;
  };
  const date = (ymd: string | null) => (ymd ? formatDdMmYyyy(ymd) : '');

  // ─── Summary ───
  const all = stockTotals(rows);
  const cards = bucketTotals(rows);
  const bucketHead = AGING_BUCKETS.flatMap((b) => [`${b} days pcs`, `${b} days value`]);
  const breakdown = (view: 'category' | 'size', label: string): Cell[][] => [
    [label, ...bucketHead, 'Total pcs', 'Total value'],
    ...agingBreakdown(rows, view).map((r) => [
      r.key,
      ...AGING_BUCKETS.flatMap((b) => [r.cells[b].pieces, r.cells[b].value]),
      r.total.pieces,
      r.total.value,
    ]),
  ];
  add(
    'Summary',
    [
      [`Inventory as of ${asOf}`],
      [],
      ['Variants in stock', all.rows],
      ['Total pieces', all.pieces],
      ['Stock Value at Landing Cost', all.value],
      ['Articles missing Landing Cost', all.missingLandingCost],
      [],
      ['Aging (days since last sale, or since purchase date if never sold)', 'Pieces', 'Stock Value at Landing Cost'],
      ...AGING_BUCKETS.map((b): Cell[] => [
        b === DEAD_STOCK_BUCKET ? `${b} days (dead stock)` : `${b} days`,
        cards[b].pieces,
        cards[b].value,
      ]),
      [],
      ...breakdown('category', 'Category'),
      [],
      ...breakdown('size', 'Size'),
    ],
    [34, 12, 14, 12, 14, 12, 14, 12, 14, 12, 14, 12, 14]
  );

  // ─── Current Stock ───
  const stockHead = [
    'Article Code', 'Article Name', 'Barcode', 'SKU', 'Category', 'Size', 'Colour', 'Qty', 'Cost Price', 'Landing Cost',
    'Selling Price', 'MRP', 'Purchase Date', 'Last Sale Date', 'Age (days)', 'Bucket', 'Stock Value at Landing Cost',
  ];
  const stockLine = (r: StockRow): Cell[] => [
    r.articleCode, r.name, r.barcode, r.sku, r.category, r.size, r.color, r.qty, r.costPrice, r.landingCost, r.sellingPrice,
    r.mrp, date(r.purchaseDate), r.lastSaleDate ? date(r.lastSaleDate) : 'Never sold', r.ageDays, r.bucket, r.stockValue,
  ];
  const totalLine = (t: ReturnType<typeof stockTotals>): Cell[] => [
    'Total', null, null, null, null, null, null, t.pieces, null, null, null, null, null, null, null, null, t.value,
  ];
  const stockWidths = [12, 30, 14, 18, 14, 10, 14, 6, 11, 12, 12, 10, 13, 14, 10, 8, 16];
  add('Current Stock', [stockHead, ...rows.map(stockLine), totalLine(all)], stockWidths);

  // ─── Dead Stock (91+) ───
  const dead = rows.filter((r) => r.bucket === DEAD_STOCK_BUCKET).sort(byAgeDescending);
  add('Dead Stock (91+)', [stockHead, ...dead.map(stockLine), totalLine(stockTotals(dead))], stockWidths);

  // ─── Stock Count ───
  // Counted Qty starts empty. Difference = Counted − System, shown only once a
  // count is typed, so a blank never reads as "all missing".
  const countSheet = add(
    'Stock Count',
    [
      ['Article Code', 'Article Name', 'Barcode', 'SKU', 'Category', 'Size', 'Colour', 'System Qty', 'Counted Qty', 'Difference', 'Notes'],
      ...rows.map((r): Cell[] => [r.articleCode, r.name, r.barcode, r.sku, r.category, r.size, r.color, r.qty, null, null, null]),
    ],
    [12, 30, 14, 18, 14, 10, 14, 11, 12, 11, 30]
  );
  rows.forEach((_, i) => {
    const n = i + 2;
    // Cached as blank (its real value while nothing is counted); SheetJS drops
    // a formula cell with no cached value.
    countSheet[`J${n}`] = { t: 's', v: '', f: `IF(I${n}="","",I${n}-H${n})` };
  });

  // ─── Missing Landing Cost ───
  const missing = rows.filter((r) => r.stockValue == null);
  if (missing.length) {
    add(
      'Missing Landing Cost',
      [
        ['Article Code', 'Article Name', 'Barcode', 'SKU', 'Category', 'Size', 'Colour', 'Qty', 'Cost Price', 'Selling Price', 'MRP'],
        ...missing.map((r): Cell[] => [r.articleCode, r.name, r.barcode, r.sku, r.category, r.size, r.color, r.qty, r.costPrice, r.sellingPrice, r.mrp]),
      ],
      [12, 30, 14, 18, 14, 10, 14, 6, 11, 12, 10]
    );
  }

  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

/** inventory-28-11-2026.xlsx */
export function inventoryFilename(asOf: string): string {
  return `inventory-${formatDdMmYyyy(asOf)}.xlsx`;
}

/** Category, then article code, size and colour: the order a shelf is counted in. */
function byArticle(a: StockRow, b: StockRow): number {
  const opts = { numeric: true } as const;
  return (
    a.category.localeCompare(b.category) ||
    a.articleCode.localeCompare(b.articleCode, undefined, opts) ||
    a.size.localeCompare(b.size, undefined, opts) ||
    a.color.localeCompare(b.color)
  );
}
