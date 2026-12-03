-- KAN-12: start salary and recurring tracking from November 2026 on prod.
--
-- HISTORICAL. Applied to production once, right after the KAN-12 release, and
-- kept as the record of that data repair. Run as:
--
--   psql "<amir_pos url without ?schema>" -v ON_ERROR_STOP=1 -f 20261203_kan12_track_from_november_prod.sql
--
-- Why: 20261130120000_fixed_costs_cash_flow starts tracking from the month it
-- runs in. Staging migrated on 30-11-2026 (November), prod on 03-12-2026
-- (December), so on prod November's salaries and rent, due 05-12-2026, were
-- missing. The old payroll stopped after August, so nothing else covers them.
-- Separately, the old system had already raised the November and December Rent
-- and Utilities entries at Rs 0; a live entry counts as that month's bill, so
-- December's rent read as 0.
--
-- Idempotent, and never touches an entry with money paid against it.
-- Take a dump first regardless.

BEGIN;

-- 1. Salaries are raised from November.
UPDATE "settings" SET "value" = to_jsonb('2026-11'::text), "updatedAt" = CURRENT_TIMESTAMP
WHERE "key" = 'salaryPayablesFromMonth' AND "value" #>> '{}' = '2026-12';

-- 2. Recurring expenses run from November, at the amount the migration carried over.
UPDATE "recurring_expense_revisions" r SET "effectiveMonth" = '2026-11'
FROM "recurring_expenses" e
WHERE e."id" = r."recurringExpenseId" AND e."startMonth" = '2026-12' AND r."effectiveMonth" = '2026-12'
  AND NOT EXISTS (SELECT 1 FROM "recurring_expense_revisions" o
                  WHERE o."recurringExpenseId" = r."recurringExpenseId" AND o."effectiveMonth" < '2026-12');
UPDATE "recurring_expenses" SET "startMonth" = '2026-11', "updatedAt" = CURRENT_TIMESTAMP
WHERE "startMonth" = '2026-12';

-- 3. Re-price the unpaid Rs 0 November and December entries and put them on
--    their due date (dueDay of the same month, or of the next when dueNextMonth).
WITH due AS (
  SELECT p."id",
         rev."amount",
         (date_trunc('month', to_date(p."periodMonth", 'YYYY-MM'))
            + make_interval(months => CASE WHEN e."dueNextMonth" THEN 1 ELSE 0 END))::date AS m0,
         e."dueDay"
  FROM "payables" p
  JOIN "recurring_expenses" e ON e."id" = p."sourceRefId"
  JOIN LATERAL (SELECT r."amount" FROM "recurring_expense_revisions" r
                WHERE r."recurringExpenseId" = e."id" AND r."effectiveMonth" <= p."periodMonth"
                ORDER BY r."effectiveMonth" DESC LIMIT 1) rev ON TRUE
  WHERE p."sourceRefType" = 'recurring_expense'
    AND p."periodMonth" IN ('2026-11', '2026-12')
    AND p."status" = 'pending' AND p."paidAmount" = 0 AND p."amount" = 0
)
UPDATE "payables" p
SET "amount" = due."amount",
    "dueDate" = CASE WHEN due."dueDay" IS NULL THEN p."dueDate"
                     ELSE LEAST(due.m0 + (due."dueDay" - 1),
                                (due.m0 + INTERVAL '1 month - 1 day')::date) END,
    "updatedAt" = CURRENT_TIMESTAMP
FROM due
WHERE p."id" = due."id";

COMMIT;
