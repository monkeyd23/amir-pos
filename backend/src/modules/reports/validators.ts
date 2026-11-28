import { z } from 'zod';

// §8.4 — Daily Variance Report (date range) + Monthly Variance Report (YYYY-MM).
export const dailyVarianceSchema = z.object({
  query: z.object({
    startDate: z.string().refine((val) => !isNaN(Date.parse(val)), 'Invalid date'),
    endDate: z.string().refine((val) => !isNaN(Date.parse(val)), 'Invalid date'),
    branchId: z.string().optional(),
    format: z.enum(['json', 'csv']).optional(),
  }),
});

export const monthlyVarianceSchema = z.object({
  query: z.object({
    month: z.string().regex(/^\d{4}-\d{2}$/, 'month must be YYYY-MM'),
    branchId: z.string().optional(),
  }),
});

export const salesReportSchema = z.object({
  query: z.object({
    startDate: z.string().refine((val) => !isNaN(Date.parse(val)), 'Invalid date'),
    endDate: z.string().refine((val) => !isNaN(Date.parse(val)), 'Invalid date'),
    branchId: z.string().optional(),
    productId: z.string().optional(),
    brandId: z.string().optional(),
    groupBy: z.enum(['day', 'week', 'month']).optional(),
    format: z.enum(['json', 'csv']).optional(),
  }),
});

export const inventoryReportSchema = z.object({
  query: z.object({
    branchId: z.string().optional(),
    format: z.enum(['json', 'csv']).optional(),
  }),
});

export const customerReportSchema = z.object({
  query: z.object({
    startDate: z.string().optional(),
    endDate: z.string().optional(),
    format: z.enum(['json', 'csv']).optional(),
  }),
});

export const commissionReportSchema = z.object({
  query: z.object({
    startDate: z.string().refine((val) => !isNaN(Date.parse(val)), 'Invalid date'),
    endDate: z.string().refine((val) => !isNaN(Date.parse(val)), 'Invalid date'),
    branchId: z.string().optional(),
    format: z.enum(['json', 'csv']).optional(),
  }),
});

export const pnlReportSchema = z.object({
  query: z.object({
    startDate: z.string().refine((val) => !isNaN(Date.parse(val)), 'Invalid date'),
    endDate: z.string().refine((val) => !isNaN(Date.parse(val)), 'Invalid date'),
    branchId: z.string().optional(),
    format: z.enum(['json', 'csv', 'xlsx']).optional(),
  }),
});

export const dailySummarySchema = z.object({
  query: z.object({
    date: z.string().optional(),
    branchId: z.string().optional(),
    format: z.enum(['json', 'csv']).optional(),
  }),
});

// Child Birthday Marketing Report (bug #6) — month is an optional numeric string 1-12.
export const childBirthdaySchema = z.object({
  query: z.object({
    month: z
      .string()
      .regex(/^([1-9]|1[0-2])$/, 'month must be 1-12')
      .optional(),
  }),
});
