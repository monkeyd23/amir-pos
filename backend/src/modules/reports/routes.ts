import { Router } from 'express';
import { authenticate, authorize, AuthRequest } from '../../middleware/auth';
import { stockReport } from './inventory-stock';
import { inventoryFilename, inventoryWorkbook } from './inventory-export';
import { stockAdjustments, stockAdjustmentsLabel, stockAdjustmentsWorkbook } from './stock-adjustments';
import { validate } from '../../middleware/validate';
import { reportController } from './controller';
import {
  salesReportSchema,
  inventoryReportSchema,
  customerReportSchema,
  commissionReportSchema,
  pnlReportSchema,
  dailySummarySchema,
  dailyVarianceSchema,
  monthlyVarianceSchema,
  childBirthdaySchema,
} from './validators';

const router = Router();

router.use(authenticate);

router.get('/sales', validate(salesReportSchema), (req, res, next) =>
  reportController.salesReport(req, res, next)
);

// KAN-11: the Real Time Inventory Report. Landing cost and stock value are
// Owner and Manager only (CLAUDE.md §3b).
router.get('/inventory-stock', authorize('owner', 'manager'), async (req: AuthRequest, res, next) => {
  try {
    const report = await stockReport(req.user!.branchId);
    if (req.query.format === 'xlsx') {
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${inventoryFilename(report.asOf)}"`);
      return res.send(inventoryWorkbook(report));
    }
    res.json({ success: true, data: report });
  } catch (e) {
    next(e);
  }
});

// KAN-28: every manual stock-out adjustment, kept for good. Prices include
// landing cost, so Owner and Manager only, like the inventory report above.
router.get('/stock-adjustments', authorize('owner', 'manager'), async (req: AuthRequest, res, next) => {
  try {
    const ymd = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
    const query = {
      from: ymd(req.query.from),
      to: ymd(req.query.to),
      zeroOnly: req.query.zeroOnly === 'true',
      search: typeof req.query.search === 'string' ? req.query.search : undefined,
    };
    const rows = await stockAdjustments(req.user!.branchId, query);
    if (req.query.format === 'xlsx') {
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', 'attachment; filename="stock-adjustments.xlsx"');
      return res.send(stockAdjustmentsWorkbook(rows, stockAdjustmentsLabel(query)));
    }
    res.json({ success: true, data: rows });
  } catch (e) {
    next(e);
  }
});

router.get('/inventory', validate(inventoryReportSchema), (req, res, next) =>
  reportController.inventoryReport(req, res, next)
);

router.get('/customers', validate(customerReportSchema), (req, res, next) =>
  reportController.customerReport(req, res, next)
);

router.get('/commissions', validate(commissionReportSchema), (req, res, next) =>
  reportController.commissionReport(req, res, next)
);

// Landing cost, profit and customers' mobile numbers: Owner and Manager only
// (CLAUDE.md §3b, KAN-10).
router.get('/pnl', authorize('owner', 'manager'), validate(pnlReportSchema), (req, res, next) =>
  reportController.pnlReport(req, res, next)
);

router.get('/daily-summary', validate(dailySummarySchema), (req, res, next) =>
  reportController.dailySummary(req, res, next)
);

// §10 — business performance (profit summary, day-of-week, monthly + insights).
router.get('/performance', (req, res, next) =>
  reportController.performance(req, res, next)
);

// §2.3 — monthly Owner Discretion Discount review (owner/manager).
router.get('/discretionary-discounts', authorize('owner', 'manager'), (req, res, next) =>
  reportController.discretionaryDiscounts(req, res, next)
);

// Child Birthday Marketing Report (bug #6) — month optional (defaults to current).
router.get('/child-birthdays', validate(childBirthdaySchema), (req, res, next) =>
  reportController.childBirthdays(req, res, next)
);

// §8.4 — Daily + Monthly Variance Reports (per-mode; owner/manager only).
router.get('/variance/daily', authorize('owner', 'manager'), validate(dailyVarianceSchema), (req, res, next) =>
  reportController.dailyVariance(req, res, next)
);
router.get('/variance/monthly', authorize('owner', 'manager'), validate(monthlyVarianceSchema), (req, res, next) =>
  reportController.monthlyVariance(req, res, next)
);

export default router;
