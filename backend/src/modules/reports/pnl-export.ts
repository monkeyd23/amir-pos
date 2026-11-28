import * as XLSX from 'xlsx';
import { formatDdMmYyyy } from '@clothing-erp/shared';
import type { ReportService } from './service';

type PnlReport = Awaited<ReturnType<ReportService['getPnlReport']>>;
type Row = PnlReport['rows'][number];

/**
 * The P&L register as an Excel workbook (KAN-10). It is built from the very
 * result the screen shows, for the same dates, so the file can never disagree
 * with the report: same rows, same columns in the same order, same totals.
 *
 * The bill's number, customer and payment are repeated on every line (the
 * screen prints them once per bill) so the sheet still reads right after
 * sorting or filtering in Excel. Numbers stay numbers; a line with no cost
 * leaves its cost and profit cells empty, as the screen shows a dash.
 */
export function pnlWorkbook(report: PnlReport): Buffer {
  const cols: { header: string; value: (r: Row) => string | number | null }[] = [
    { header: 'SNo', value: (r) => r.sno },
    { header: 'Bill No', value: (r) => r.billNo },
    { header: 'Customer Name', value: (r) => r.customerName },
    { header: 'Customer Mobile', value: (r) => r.customerPhone },
    { header: 'Payment Mode', value: (r) => r.paymentMode },
    { header: 'Item Name', value: (r) => r.itemName },
    { header: 'Barcode', value: (r) => r.barcode },
    { header: 'SKU', value: (r) => r.sku },
    { header: 'Qty', value: (r) => r.quantity },
    { header: 'Purchase Rate', value: (r) => r.purchaseRate },
    { header: 'Sale Rate', value: (r) => r.saleRate },
    { header: 'Gross Amount', value: (r) => r.grossAmount },
    { header: 'Net Amount', value: (r) => r.netAmount },
    { header: 'Total Purchase Value', value: (r) => r.totalPurchaseValue },
    ...(report.showGst
      ? [
          { header: 'Total Sale Value', value: (r: Row) => r.totalSaleValue },
          { header: 'GST', value: (r: Row) => r.gst },
        ]
      : []),
    { header: 'Landing Cost', value: (r) => r.landingCost },
    { header: 'Gross Profit', value: (r) => r.profitLoss },
    { header: 'Markup %', value: (r) => r.markupPct },
    { header: 'Actual Markup %', value: (r) => r.profitLossPct },
    { header: 'GP Margin %', value: (r) => r.grossProfitMarginPct },
    { header: 'Discount %', value: (r) => r.discountPct },
  ];

  const t = report.totals;
  const totalsByHeader: Record<string, number | null> = {
    Qty: t.quantity,
    'Gross Amount': t.grossAmount,
    'Net Amount': t.netAmount,
    'Total Purchase Value': t.totalPurchaseValue,
    'Total Sale Value': t.totalSaleValue,
    GST: t.gst,
    'Gross Profit': t.profitLoss,
    'Markup %': t.markupPct,
    'Actual Markup %': t.profitLossPct,
    'GP Margin %': t.grossProfitMarginPct,
    'Discount %': t.discountPct,
  };

  const from = formatDdMmYyyy(report.period.startDate);
  const to = formatDdMmYyyy(report.period.endDate);
  const aoa: (string | number | null)[][] = [
    [`Profit & Loss, ${from} to ${to}`],
    t.uncostedLines > 0
      ? [`${t.uncostedLines} ${t.uncostedLines === 1 ? 'line has' : 'lines have'} no cost recorded and ${t.uncostedLines === 1 ? 'is' : 'are'} left out of Gross Profit and the margins.`]
      : [],
    cols.map((c) => c.header),
    ...report.rows.map((r) => cols.map((c) => c.value(r))),
    cols.map((c, i) => (i === 0 ? 'Grand Totals · Wtd Avg' : totalsByHeader[c.header] ?? null)),
  ];

  const sheet = XLSX.utils.aoa_to_sheet(aoa);
  sheet['!cols'] = cols.map((c) => ({ wch: Math.max(10, c.header.length + 2) }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheet, 'Profit & Loss');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

/** pnl-01-11-2026-to-28-11-2026.xlsx */
export function pnlFilename(report: PnlReport): string {
  return `pnl-${formatDdMmYyyy(report.period.startDate)}-to-${formatDdMmYyyy(report.period.endDate)}.xlsx`;
}
