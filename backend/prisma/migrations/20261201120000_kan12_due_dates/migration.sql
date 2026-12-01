-- KAN-12 review: rent and salaries for a month are paid by the 5th of the
-- following month, and recurring expenses start where salary payables do.

-- AlterTable
ALTER TABLE "recurring_expenses" ADD COLUMN "dueNextMonth" BOOLEAN NOT NULL DEFAULT false;

-- Rent is paid in arrears, by the 5th of the next month.
UPDATE "recurring_expenses" r
SET "dueNextMonth" = true, "dueDay" = COALESCE(r."dueDay", 5)
FROM "expense_categories" c
WHERE c.id = r."categoryId" AND lower(c.name) = 'rent';

-- Recurring expenses carried over from the old categories start in the month
-- salary payables start (the month KAN-12 went live), not at the first month
-- the old screen happened to create. Earlier rows stay in Expenses as history.
-- The revision in force at that month moves to it; older ones go.
WITH f AS (
  SELECT value #>> '{}' AS m FROM "settings" WHERE key = 'salaryPayablesFromMonth'
), moved AS (
  SELECT r.id, f.m FROM "recurring_expenses" r, f WHERE r."startMonth" < f.m
), keep AS (
  SELECT DISTINCT ON (v."recurringExpenseId") v.id, moved.m
  FROM "recurring_expense_revisions" v JOIN moved ON moved.id = v."recurringExpenseId"
  WHERE v."effectiveMonth" <= moved.m
  ORDER BY v."recurringExpenseId", v."effectiveMonth" DESC
), dropped AS (
  DELETE FROM "recurring_expense_revisions" v
  USING moved
  WHERE v."recurringExpenseId" = moved.id AND v."effectiveMonth" < moved.m
    AND v.id NOT IN (SELECT id FROM keep)
)
UPDATE "recurring_expense_revisions" v SET "effectiveMonth" = keep.m
FROM keep WHERE v.id = keep.id;

WITH f AS (SELECT value #>> '{}' AS m FROM "settings" WHERE key = 'salaryPayablesFromMonth')
UPDATE "recurring_expenses" r SET "startMonth" = f.m FROM f WHERE r."startMonth" < f.m;

-- Unpaid salary months fall due on the 5th of the next month.
UPDATE "payables"
SET "dueDate" = (to_date("periodMonth" || '-01', 'YYYY-MM-DD') + interval '1 month' + interval '4 days')::date
WHERE source = 'payroll' AND "sourceRefType" = 'salary_month' AND "paidAmount" = 0
  AND status IN ('pending', 'part_paid') AND "periodMonth" IS NOT NULL;

-- Unpaid months of an arrears expense move to the following month's due day.
UPDATE "payables" p
SET "dueDate" = (
  to_date(p."periodMonth" || '-01', 'YYYY-MM-DD') + interval '1 month'
  + (LEAST(r."dueDay", EXTRACT(DAY FROM (to_date(p."periodMonth" || '-01', 'YYYY-MM-DD') + interval '2 months' - interval '1 day'))::int) - 1) * interval '1 day'
)::date
FROM "recurring_expenses" r
WHERE p."sourceRefType" = 'recurring_expense' AND p."sourceRefId" = r.id
  AND r."dueNextMonth" = true AND r."dueDay" IS NOT NULL
  AND p."paidAmount" = 0 AND p.status IN ('pending', 'part_paid') AND p."periodMonth" >= r."startMonth";
