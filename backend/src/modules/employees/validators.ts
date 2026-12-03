import { z } from 'zod';
import { SALARY_ADJUSTMENT_REASON_VALUES, SalaryAdjustmentReasonValue } from '@clothing-erp/shared';

const roleEnum = z.enum(['owner', 'manager', 'supervisor', 'cashier', 'staff']);

// Blank strings from the form mean "not provided" for optional fields.
const emptyToNull = (v: unknown) => (v === '' || v == null ? null : v);

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be YYYY-MM-DD');
const ym = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Month must be YYYY-MM');

const salaryTypeEnum = z.enum(['fixed_monthly', 'daily_wage']);

/**
 * Salary on the employee master (KAN-12). Every one of these arrives from a
 * dropdown or an optional field, so they are .optional().nullable(): zod's
 * .optional() alone REJECTS the null the frontend sends for "not set".
 * salaryEffectiveMonth says from which month a changed salary applies.
 */
const salaryFields = {
  joiningDate: z.preprocess(emptyToNull, ymd.nullable().optional()),
  leavingDate: z.preprocess(emptyToNull, ymd.nullable().optional()),
  salaryType: z.preprocess(emptyToNull, salaryTypeEnum.nullable().optional()),
  monthlySalary: z.number().min(0).optional().nullable(),
  perDayRate: z.number().min(0).optional().nullable(),
  salaryEffectiveMonth: z.preprocess(emptyToNull, ym.nullable().optional()),
};

export const createEmployeeSchema = z.object({
  body: z.object({
    firstName: z.string().min(1, 'First name is required').max(100),
    // Last name and email are NOT mandatory — many employees are just
    // salespeople tracked for commission who never log in.
    lastName: z.preprocess(emptyToNull, z.string().max(100).nullable().optional()),
    email: z.preprocess(emptyToNull, z.string().email('Invalid email').nullable().optional()),
    phone: z.string().max(20).optional().nullable(),
    role: roleEnum.default('staff'),
    branchId: z.number().int().positive().optional().nullable(),
    commissionRate: z.number().min(0).max(100).optional().nullable(),
    // Per-employee minimum daily-sales target (₹) for commission.
    commissionThreshold: z.number().min(0).optional().nullable(),
    // Password is mandatory at creation — whoever adds the employee sets it.
    password: z.string().min(6, 'Password must be at least 6 characters').max(100),
    ...salaryFields,
  }),
});

export const updateEmployeeSchema = z.object({
  params: z.object({
    id: z.string().regex(/^\d+$/),
  }),
  body: z.object({
    firstName: z.string().min(1).max(100).optional(),
    lastName: z.preprocess(emptyToNull, z.string().max(100).nullable().optional()),
    email: z.preprocess(emptyToNull, z.string().email('Invalid email').nullable().optional()),
    phone: z.string().max(20).optional().nullable(),
    role: roleEnum.optional(),
    branchId: z.number().int().positive().optional().nullable(),
    commissionRate: z.number().min(0).max(100).optional().nullable(),
    commissionThreshold: z.number().min(0).optional().nullable(),
    isActive: z.boolean().optional(),
    // Optional on edit — blank means keep the current password.
    password: z.preprocess(emptyToNull, z.string().min(6, 'Password must be at least 6 characters').max(100).nullable().optional()),
    ...salaryFields,
  }),
});

// ─── Salary adjustments (KAN-12) ─────────────────────

const idParams = z.object({ id: z.string().regex(/^\d+$/) });

export const salaryMonthSchema = z.object({
  params: idParams,
  query: z.object({ month: ym.optional() }),
});

const adjustmentBody = z.object({
  date: ymd,
  kind: z.enum(['addition', 'deduction']),
  reason: z.enum(SALARY_ADJUSTMENT_REASON_VALUES as [SalaryAdjustmentReasonValue, ...SalaryAdjustmentReasonValue[]]),
  amount: z.number().min(0).max(10000000),
  remarks: z.preprocess(emptyToNull, z.string().max(500).nullable().optional()),
});

export const createAdjustmentSchema = z.object({ params: idParams, body: adjustmentBody });

export const updateAdjustmentSchema = z.object({
  params: idParams.extend({ adjustmentId: z.string().regex(/^\d+$/) }),
  body: adjustmentBody,
});

export const deleteAdjustmentSchema = z.object({
  params: idParams.extend({ adjustmentId: z.string().regex(/^\d+$/) }),
});

export const listCommissionsSchema = z.object({
  query: z.object({
    page: z.string().optional(),
    limit: z.string().optional(),
    userId: z.string().optional(),
    status: z.string().optional(),
    startDate: z.string().optional(),
    endDate: z.string().optional(),
  }),
});

export const calculateCommissionsSchema = z.object({
  query: z.object({
    startDate: z.string().refine((val) => !isNaN(Date.parse(val)), 'Invalid date'),
    endDate: z.string().refine((val) => !isNaN(Date.parse(val)), 'Invalid date'),
    branchId: z.string().optional(),
  }),
});

export const payCommissionSchema = z.object({
  params: z.object({
    id: z.string().regex(/^\d+$/),
  }),
});

export const commissionSummarySchema = z.object({
  query: z.object({
    startDate: z.string().refine((val) => !isNaN(Date.parse(val)), 'Invalid date'),
    endDate: z.string().refine((val) => !isNaN(Date.parse(val)), 'Invalid date'),
    branchId: z.string().optional(),
  }),
});

export const commissionDaysSchema = z.object({
  query: z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Month must be YYYY-MM') }),
});
