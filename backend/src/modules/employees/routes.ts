import { Router } from 'express';
import { authenticate, authorize } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import { employeeController } from './controller';
import {
  createEmployeeSchema,
  updateEmployeeSchema,
  salaryMonthSchema,
  createAdjustmentSchema,
  updateAdjustmentSchema,
  deleteAdjustmentSchema,
  listCommissionsSchema,
  calculateCommissionsSchema,
  payCommissionSchema,
  commissionSummarySchema,
  commissionDaysSchema,
} from './validators';

const router = Router();

router.use(authenticate);

// Employee CRUD
router.get('/', (req, res, next) => employeeController.list(req, res, next));
router.post('/', authorize('owner', 'manager'), validate(createEmployeeSchema), (req, res, next) => employeeController.create(req, res, next));

// ─── Salary and adjustments (KAN-12) ─────────────────
// Payroll runs and attendance are gone. What an employee is paid, and the
// occasional dated addition or deduction, are owner/manager only.

router.get('/:id/salary', authorize('owner', 'manager'), validate(salaryMonthSchema), (req, res, next) =>
  employeeController.getSalaryMonth(req, res, next)
);

router.post('/:id/salary/adjustments', authorize('owner', 'manager'), validate(createAdjustmentSchema), (req, res, next) =>
  employeeController.createAdjustment(req, res, next)
);

router.put('/:id/salary/adjustments/:adjustmentId', authorize('owner', 'manager'), validate(updateAdjustmentSchema), (req, res, next) =>
  employeeController.updateAdjustment(req, res, next)
);

router.delete('/:id/salary/adjustments/:adjustmentId', authorize('owner', 'manager'), validate(deleteAdjustmentSchema), (req, res, next) =>
  employeeController.deleteAdjustment(req, res, next)
);

// ─── Commissions ─────────────────────────────────────

router.get('/commissions', authorize('owner', 'manager'), validate(listCommissionsSchema), (req, res, next) =>
  employeeController.listCommissions(req, res, next)
);

// Day by day for one month, active employees only (the Commissions page).
router.get('/commissions/days', authorize('owner', 'manager'), validate(commissionDaysSchema), (req, res, next) =>
  employeeController.commissionDays(req, res, next)
);

router.get('/commissions/calculate', authorize('owner', 'manager'), validate(calculateCommissionsSchema), (req, res, next) =>
  employeeController.calculateCommissions(req, res, next)
);

router.get('/commissions/summary', authorize('owner', 'manager'), validate(commissionSummarySchema), (req, res, next) =>
  employeeController.getCommissionSummary(req, res, next)
);

// §9.2 — commission statement (original → deductions → net per employee).
router.get('/commissions/statement', authorize('owner', 'manager'), validate(commissionSummarySchema), (req, res, next) =>
  employeeController.getCommissionStatement(req, res, next)
);

router.post('/commissions/pay-bulk', authorize('owner', 'manager'), (req, res, next) =>
  employeeController.payCommissionsBulk(req, res, next)
);

router.put('/commissions/:id/pay', authorize('owner', 'manager'), validate(payCommissionSchema), (req, res, next) =>
  employeeController.payCommission(req, res, next)
);

// Employee update stays LAST: '/:id' would otherwise swallow '/commissions' etc.
router.put('/:id', authorize('owner', 'manager'), validate(updateEmployeeSchema), (req, res, next) => employeeController.update(req, res, next));

export default router;
