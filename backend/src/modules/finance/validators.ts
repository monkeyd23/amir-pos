import { z } from 'zod';
import { MAX_RESERVE_MONTHS_AHEAD } from '@clothing-erp/shared';

const ym = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Month must be YYYY-MM');
const id = z.string().regex(/^\d+$/);
const emptyToNull = (v: unknown) => (v === '' || v == null ? null : v);
const money = z.number().min(0).max(100000000);

export const monthQuerySchema = z.object({ query: z.object({ month: ym.optional() }) });

export const createRecurringSchema = z.object({
  body: z.object({
    title: z.string().trim().min(1, 'Name the expense').max(120),
    categoryId: z.number().int().positive().optional().nullable(),
    description: z.preprocess(emptyToNull, z.string().max(500).nullable().optional()),
    dueDay: z.number().int().min(1).max(31).optional().nullable(),
    dueNextMonth: z.boolean().optional(),
    startMonth: ym,
    endMonth: z.preprocess(emptyToNull, ym.nullable().optional()),
    amount: money,
  }),
});

export const updateRecurringSchema = z.object({
  params: z.object({ id }),
  body: z.object({
    title: z.string().trim().min(1).max(120).optional(),
    categoryId: z.number().int().positive().optional().nullable(),
    description: z.preprocess(emptyToNull, z.string().max(500).nullable().optional()),
    dueDay: z.number().int().min(1).max(31).optional().nullable(),
    dueNextMonth: z.boolean().optional(),
    endMonth: z.preprocess(emptyToNull, ym.nullable().optional()),
  }),
});

export const reviseRecurringSchema = z.object({
  params: z.object({ id }),
  body: z.object({ effectiveMonth: ym, amount: money }),
});

export const idParamSchema = z.object({ params: z.object({ id }) });

export const floorConfigSchema = z.object({
  body: z.object({
    expectedMonthlyArticles: z.number().int().min(1).max(1000000).nullable().optional(),
    variableCostPerArticle: z.number().min(0).max(100000).optional(),
  }),
});

export const floorListSchema = z.object({
  query: z.object({
    search: z.string().max(100).optional(),
    belowOnly: z.enum(['true', 'false']).optional(),
    page: z.string().regex(/^\d+$/).optional(),
    limit: z.string().regex(/^\d+$/).optional(),
  }),
});

export const cashPositionSchema = z.object({
  body: z.object({
    cashInHand: money,
    cashInBank: money,
    note: z.preprocess(emptyToNull, z.string().max(300).nullable().optional()),
  }),
});

export const cashFlowConfigSchema = z.object({
  body: z.object({
    additionalReserve: money.optional(),
    reserveMonthsAhead: z.number().int().min(0).max(MAX_RESERVE_MONTHS_AHEAD).optional(),
  }),
});
