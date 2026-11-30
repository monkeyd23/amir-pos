-- KAN-12: salary revisions and manual adjustments replace payroll runs;
-- recurring expenses move off the category onto their own table with dated
-- revisions; cash positions are owner-entered balances. Nothing existing is
-- deleted: attendance, salary_periods and every payable stay as history.

-- CreateEnum
CREATE TYPE "SalaryAdjustmentKind" AS ENUM ('addition', 'deduction');

-- CreateEnum
CREATE TYPE "SalaryAdjustmentReason" AS ENUM ('absent', 'paid_leave', 'unpaid_leave', 'late_coming', 'penalty', 'benefit', 'incentive', 'other');

-- AlterTable
ALTER TABLE "users" ADD COLUMN "leavingDate" DATE;

-- CreateTable
CREATE TABLE "recurring_expenses" (
    "id" SERIAL NOT NULL,
    "branchId" INTEGER NOT NULL,
    "categoryId" INTEGER,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "dueDay" INTEGER,
    "startMonth" TEXT NOT NULL,
    "endMonth" TEXT,
    "createdBy" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "recurring_expenses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recurring_expense_revisions" (
    "id" SERIAL NOT NULL,
    "recurringExpenseId" INTEGER NOT NULL,
    "effectiveMonth" TEXT NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "createdBy" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "recurring_expense_revisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cash_positions" (
    "id" SERIAL NOT NULL,
    "branchId" INTEGER NOT NULL,
    "cashInHand" DECIMAL(12,2) NOT NULL,
    "cashInBank" DECIMAL(12,2) NOT NULL,
    "note" TEXT,
    "createdBy" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cash_positions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "salary_revisions" (
    "id" SERIAL NOT NULL,
    "userId" INTEGER NOT NULL,
    "effectiveMonth" TEXT NOT NULL,
    "salaryType" "SalaryType" NOT NULL,
    "monthlySalary" DECIMAL(10,2),
    "perDayRate" DECIMAL(10,2),
    "createdBy" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "salary_revisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "salary_adjustments" (
    "id" SERIAL NOT NULL,
    "userId" INTEGER NOT NULL,
    "date" DATE NOT NULL,
    "kind" "SalaryAdjustmentKind" NOT NULL,
    "reason" "SalaryAdjustmentReason" NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,
    "remarks" TEXT,
    "createdBy" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "salary_adjustments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "recurring_expenses_branchId_idx" ON "recurring_expenses"("branchId");

-- CreateIndex
CREATE UNIQUE INDEX "recurring_expense_revisions_recurringExpenseId_effectiveMon_key" ON "recurring_expense_revisions"("recurringExpenseId", "effectiveMonth");

-- CreateIndex
CREATE INDEX "cash_positions_branchId_createdAt_idx" ON "cash_positions"("branchId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "salary_revisions_userId_effectiveMonth_key" ON "salary_revisions"("userId", "effectiveMonth");

-- CreateIndex
CREATE INDEX "salary_adjustments_userId_date_idx" ON "salary_adjustments"("userId", "date");

-- AddForeignKey
ALTER TABLE "recurring_expenses" ADD CONSTRAINT "recurring_expenses_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recurring_expenses" ADD CONSTRAINT "recurring_expenses_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "expense_categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recurring_expense_revisions" ADD CONSTRAINT "recurring_expense_revisions_recurringExpenseId_fkey" FOREIGN KEY ("recurringExpenseId") REFERENCES "recurring_expenses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cash_positions" ADD CONSTRAINT "cash_positions_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "salary_revisions" ADD CONSTRAINT "salary_revisions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "salary_adjustments" ADD CONSTRAINT "salary_adjustments_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ─── Data: every configured salary becomes its first revision ──────────────
-- Effective from the joining month (else the month the record was created),
-- so the salary commitment covers every month the employee has worked.
INSERT INTO "salary_revisions" ("userId", "effectiveMonth", "salaryType", "monthlySalary", "perDayRate")
SELECT u.id,
       to_char(COALESCE(u."joiningDate", (u."createdAt" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Kolkata')::date), 'YYYY-MM'),
       u."salaryType", u."monthlySalary", u."perDayRate"
FROM "users" u
WHERE u."salaryType" IS NOT NULL;

-- ─── Data: recurring categories become recurring expenses ──────────────────
-- One per (category, branch) that already has recurring rows, else one on the
-- first branch. Starts at its earliest materialised month. The amount is the
-- category's default, else the latest non-zero amount actually entered.
CREATE TEMP TABLE kan12_recurring AS
SELECT c.id AS category_id,
       COALESCE(p."branchId", (SELECT MIN(id) FROM "branches")) AS branch_id,
       c.name, c."dueDay" AS due_day, c."defaultAmount" AS default_amount,
       COALESCE(MIN(p."periodMonth"), to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM')) AS start_month,
       COALESCE(MIN(p."createdBy"), (SELECT MIN(id) FROM "users" WHERE role = 'owner'), (SELECT MIN(id) FROM "users")) AS created_by
FROM "expense_categories" c
LEFT JOIN "payables" p
  ON p."categoryId" = c.id AND p.source = 'recurring_expense' AND p."periodMonth" IS NOT NULL
WHERE c."isRecurring" = true AND c."isSystem" = false
GROUP BY c.id, p."branchId";

INSERT INTO "recurring_expenses" ("branchId", "categoryId", "title", "dueDay", "startMonth", "createdBy", "updatedAt")
SELECT branch_id, category_id, name, due_day, start_month, created_by, CURRENT_TIMESTAMP
FROM kan12_recurring
WHERE created_by IS NOT NULL;

INSERT INTO "recurring_expense_revisions" ("recurringExpenseId", "effectiveMonth", "amount", "createdBy")
SELECT r.id, r."startMonth",
       COALESCE(k.default_amount, (
         SELECT p.amount FROM "payables" p
         WHERE p."categoryId" = r."categoryId" AND p."branchId" = r."branchId"
           AND p.source = 'recurring_expense' AND p.amount > 0
         ORDER BY p."periodMonth" DESC, p.id DESC LIMIT 1
       ), 0),
       r."createdBy"
FROM "recurring_expenses" r
JOIN kan12_recurring k ON k.category_id = r."categoryId" AND k.branch_id = r."branchId";

-- Re-key the months already materialised so they are not created twice.
UPDATE "payables" p
SET "dedupeKey" = 'recurring-expense:' || r.id || ':' || p."periodMonth",
    "sourceRefType" = 'recurring_expense',
    "sourceRefId" = r.id
FROM "recurring_expenses" r
WHERE p."dedupeKey" = 'recurring:' || r."branchId" || ':' || r."categoryId" || ':' || p."periodMonth";

DROP TABLE kan12_recurring;

-- AlterTable
ALTER TABLE "expense_categories" DROP COLUMN "defaultAmount",
DROP COLUMN "dueDay",
DROP COLUMN "isRecurring";

-- Salary payables are raised automatically from the month this runs in. Earlier
-- months stay exactly as the old payroll recorded them (or did not).
INSERT INTO "settings" ("key", "value", "updatedAt")
VALUES ('salaryPayablesFromMonth', to_jsonb(to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM')), CURRENT_TIMESTAMP)
ON CONFLICT ("key") DO NOTHING;
