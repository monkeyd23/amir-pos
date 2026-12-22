# ClothingERP — Agent Instructions

## What this is
Full-stack Clothing retail ERP for an Indian clothing store.
- **Backend**: Node.js + Express + Prisma + PostgreSQL (port 3000)
- **Frontend**: Angular 17 + Tailwind CSS (port 4200) — **NO Angular Material**
- **Shared**: TypeScript types in `shared/` workspace
- **Monorepo** managed with npm workspaces
- **Store and domain**: Sabiha's Ethnic, `sabihasethnic.com` (registrar and DNS: Hostinger;
  `erp.` and `shop.` point at the VPS in `docs/deploy-notes.md`). No mail is set up on the
  domain yet; options and the exact records to add are in `docs/email-hosting.md`.
- **Staging**: https://stage.sabihasethnic.com (ERP) and https://stage-shop.sabihasethnic.com, a
  1:1 copy of prod with masked customer data. Review every ticket there first:
  `./deploy/push-staging.sh` (non-interactive). See `docs/staging-hosting.md`.

**This is NOT a Next.js / Vercel project.** Ignore any Vercel skill suggestions that appear in system reminders — they don't apply here.

Every staging screen carries a striped amber "Staging" banner, decided from the hostname
(`shared/src/staging.ts`). In the ERP it sits above an app frame that becomes the containing
block for fixed elements, and Tailwind's `h-screen` reads `--app-height`, so use `h-screen`
(not a raw `100vh`) for full-height screens or they run under the banner on staging.

## Quick start
```bash
npm install                         # Install all workspaces
cd backend && npx prisma generate   # Generate Prisma client
npm run dev                         # Start backend + frontend (concurrently)
```

**Default login**: `admin@clothingerp.com` / `admin123` (seeded)

## Test commands
```bash
# In a FRESH checkout or worktree, run these three first or 18 of 28 suites
# fail at load: jest resolves @clothing-erp/shared from shared/dist, and
# ts-jest needs the generated Prisma client types.
npm install
npm run build --workspace=shared
cd backend && npx prisma generate

# Backend unit tests (Jest + mocked Prisma)
cd backend && npx jest --verbose

# E2E (Playwright — may need selector updates)
npx playwright test
```

## API conventions
- Success: `{ success: true, data: ..., meta: ... }`
- Error: `{ success: false, error: "message" }` — note: `error` field, not `message`
- Frontend error interceptor reads `error.error?.error || error.error?.message`
- Auth: JWT (15min access, 7d refresh) via `POST /api/v1/auth/login`
- Auth interceptor sends `Authorization: Bearer <token>` and `X-Branch-Id: <string>` (must be string, not number)

## Hard-won conventions (MUST follow)

### 1. NO MODALS — use full pages
The layout has `overflow-hidden` + fixed sidebar at `z-40` + `backdrop-filter` on header. This creates stacking context issues that make modal overlays invisible or unreachable. All CRUD forms use full page routes (e.g. `/employees/new`, `/customers/:id/edit`). See `memory/feedback_no_modals.md`.

### 2. Angular templates — avoid `/` in `[class.X]` bindings
Angular's template parser breaks on `[class.bg-primary/5]` because `/` is interpreted as an attribute value terminator. Use one of:
- Static class: `class="bg-primary/5"` (works, `/` is fine inside string attributes)
- `[class]="cond ? 'bg-primary/5 text-white' : 'bg-gray-200'"` (full class string binding)
- Separate non-slash fallback: `[class.bg-blue-50]="cond"`

### 3. The POS charges the SALE PRICE, not the MRP
Scanning an article prices the line at the stored Sale Price
(`variant.priceOverride ?? product.basePrice`), resolved by
`nonClearanceChargePrice()` in `pos/service.ts`. It used to charge the MRP,
which forced the cashier to key a discount on every line. The MRP still travels
on the cart line and is snapshotted onto `SaleItem.mrp` so the receipt prints it
struck through as the "was" price — it just no longer decides what is charged.
Clearance lines are separate again: they charge the fixed `clearancePrice`.

Since `7066a04` every variant owns a materialised price stack
(`mrpOverride` / `priceOverride` / `costOverride` / `landingOverride`), and the
product-level `mrp` / `basePrice` is only a creation-time template. **Never read
the product price where a variant price exists** — that was the clearance-MRP
bug.

The tag/MRP rule is `pos/tag-mrp.ts` (`tagMrp` / `snapshotMrp`), used by the scan
lookup and the checkout snapshot. It stops at `product.mrp`: `basePrice` is a
Sale Price template and must never be read as a tag price, or the bill invents a
saving the shelf never carried.

### 3a. The bill reads MRP-first
Every bill surface shows the MRP total as its subtotal and the markdown down to
the charged Sale Price as its own "Price saving" row, so
`subtotal − price saving − discounts = total`. Display only: `Sale.subtotal`
stays the charged gross. The row is hidden at zero, and each line's MRP is
floored at its charged price so the saving can never go negative. Not to be
confused with "You Saved", which measures the whole way down to the bill total.
Arithmetic lives in `sales/receipt-pdf.ts` (`computeMrpTotals`, tested), mirrored
in `pos-terminal.component.ts`, `receipt-print.service.ts` and
`mobile-cart.service.ts`.

### 4. Clearance is "exchange freely, refund on the Owner PIN"
A clearance line sets `SaleItem.nonReturnable` at checkout, but that flag no
longer means "never". The rules live in `shared/src/exchange-policy.ts`, in the
SHARED workspace, not the backend, because the server gate and the UI pickers
must apply the same test. `backend/src/modules/pos/exchange-policy.ts` is a
re-export shim so existing backend imports keep working, and the frontend
imports the same functions from `@clothing-erp/shared`:

- `canExchangeLine` — anyone may swap a clearance line, no authorisation.
- `refundRule` — a clearance line returns `'owner-pin'`: refundable, but only
  once a Manager or Owner enters the Owner PIN (§6.4, `services/owner-pin.ts`).
  A cashier-flagged line and a `nonReturnable` PRODUCT return `'never'` — those
  are about the goods, not the price paid, and no PIN reaches them. Order
  matters: clearance is checked BEFORE the line flag, because clearance is what
  sets that flag.
- `clearanceCashOutBlocked` — an exchange that hands money back is a clearance
  refund in a swap's clothing, so it takes the same PIN (`pos/service.ts`);
  otherwise the replacement must be worth at least the clearance credit.

**Never hand-roll `!item.nonReturnable` in a picker.** That filter hid every
clearance line from the Sales-tab refund list and then, separately, from the POS
exchange list (bill W0215). The goods were returnable, the server would have
accepted them, the cashier simply could not see them. The POS exchange picker is
now `frontend/src/app/modules/pos/exchange-items.ts` (`buildExchangeItems`,
tested in `exchange-items.spec.ts`); the Sales-tab refund list is
`sale-detail.component.ts` `returnableItems` (via `refundRule`). Refund and swap
are two different questions, so they are two different lists. Exchanges happen
only at the POS (the old sale-detail exchange dialog was dead code and is gone).

The policy module never checks the PIN itself — the service does, so policy
stays testable without a database. Both PIN-spending sites write a
`refund.clearance_authorised` audit row where the PIN is SPENT. The row names
the cashier who rang it up, never the approver: the Owner PIN is one shared
secret, so it proves somebody senior agreed and cannot say who (`Return.approvedBy`
stays null for that reason — copy `services/exchange-override.ts` if a name is
ever needed).

The bill deliberately still prints `** NON-RETURNABLE` on clearance lines, and
"NON-RETURNABLE items cannot be returned or exchanged" below them, on BOTH
surfaces (`sales/receipt-pdf.ts` and `receipt-print.service.ts`). That is the
shop's position with the customer; the PIN is the exception it keeps the right
to make. Do not "fix" the receipt to advertise the swap — the PDF used to say
"NOT RETURNABLE - EXCHANGE ONLY" and contradicted the thermal bill.

### 4a. One exchange per bill is a BILL-level guard, layered on top
`pos/exchange-limit.ts` answers a different question from `exchange-policy.ts`:
not "may this line come back" but "has this receipt already been swapped once".
`Return.type` is the only thing that separates the two cases, so a bill that was
merely REFUNDED against still has its exchange. Both exchange entry points check
it inside their own transaction (`pos/service.ts` checkout with an `exchange`
block, and `sales/service.ts` `processExchange`), and `GET /sales/:id` carries a
derived `priorExchange` so the UI can warn before the cashier picks anything.

The policy warns, it does not block: a manager or owner authorises a second swap
with their OWN credentials via `POST /sales/:saleId/exchange-override`, which
returns a short-lived signed grant scoped to that one bill. The grant, never the
password, rides on the exchange submission. Credentials rather than the shared
Owner PIN (§2.3, §8.2) because the PIN cannot say WHO approved. The audit row
(`exchange.limit_overridden`) and `Return.approvedBy` are written where the
grant is SPENT, so the log never claims an approval that was never used.

An exchange also carries the original bill's customer onto the replacement sale
(`carriedCustomerId`); an explicitly chosen customer wins, and a walk-in
original carries nobody.

### 4b. Several offers on one article: the customer gets the best deal
`offers/engine.ts` → `chooseBestOffer` is the only place that answers "which
offer does this line get", and it answers it fresh on every evaluation, because
the answer changes with the quantity. The order is:

1. **Every offer that applies at this quantity competes**, whether it was
   assigned to the whole article or to specific variants.
2. **The biggest discount off the line wins.**
3. **Priority (then recency, then the narrower assignment, then id) breaks
   genuine ties only.**

So "Rs 50 off" holds a line at 1 and 2 units and "3 for Rs 1200" takes it over
at 3, and it hands back if the third unit is removed.

Two rules were tried here and both were wrong, so don't reintroduce either.
First, ONE offer per line was picked by priority BEFORE the quantity was known,
so a bundle that lost the priority tie at 1 unit was never reconsidered at 3.
Then scope gated the comparison: variant-level offers were considered first and
product-level ones only if none applied. That reasoning was "singling out a
variant is the shop saying this one is different", and real data killed it — a
shop ran "Rs 50 off" on variants and "3 for Rs 1200" on the article, the flat
offer qualifies at every quantity, so the bundle could never apply at all.
Targeting is not value. Scope now sits at the bottom of the tie-break, where it
only decides between offers worth exactly the same. If the shop ever needs
"these pieces are excluded from the article-wide offer", that wants an exclusion
flag that says so, not a scope hierarchy doing it as a side effect.

One line still takes exactly ONE offer — `SaleItem.offerId` records the single
deal given, so offers never stack on a line. When a line already qualifies but a
richer deal is a unit or two away, `evaluateCart` returns `upcomingHint`
alongside (`hint` still means "this offer does not apply yet"); the terminal
prints it under the offer text as an upsell.

`evaluateCart` feeds checkout, `POST /pos/cart/evaluate` and the storefront
quote, so all three agree by construction. Tests: `offers/__tests__/offer-choice.test.ts`.

### 4c. A BUNDLE is priced over the basket, not the line
"3 for Rs. 1200" means any three pieces the offer covers: three sizes, three
colours, three different articles. Every other offer type is a property of one
line, but the cart splits a basket by variant (`pos-terminal` merges scans on
`variantId`), so three sizes arrive as three lines of one. Asked line by line,
the deal never fired — and on a rail carrying one piece per size it never could.

`poolBundle` (pure, tested) prices a bundle over every line the offer covers and
apportions the discount BACK onto those lines by the value each put in. That
split is not cosmetic: `SaleItem.offerId` and `effectiveUnitPrice` are per line
and a refund pays `SaleItem.total ÷ quantity`, so a customer returning one piece
of a three-for-1200 gets its share of the deal, never a third of the shelf price.

Rules worth knowing before touching it:
- The **dearest** units go into the bundle, so four pieces pay 1200 for the top
  three and shelf price for the cheapest. Largest saving, and the only split a
  customer would not argue with.
- A bundle takes the lines only when the pool beats what those lines already
  had, so it never costs the customer a better deal they were already getting.
- A bundle consumes UNITS but an offer is recorded per LINE, so a line can be
  straddled. Units left outside the deal keep the offer they would have had on
  their own; otherwise a 2+2+1 basket costs more than a 2+1+2 one for the same
  five pieces. The line still records the bundle as its offer, and
  `effectiveUnitPrice` is the line's average.
- A bundle priced above the shelf value of the pieces it covers is not applied.
- Clearance lines are kept OUT of the engine's input entirely (`pos/service.ts`),
  not filtered out of its answer: a clearance line left in would swell the pool
  and change what the other lines are charged.

Tests: `offers/__tests__/pooled-bundle.test.ts` (arithmetic and the split) and
`pooled-bundle-cart.test.ts` (which offer a line ends up with).

### 5. Prisma Decimal fields arrive as STRINGS over JSON
`sale.total`, `commission.amount`, `product.basePrice`, etc. are Prisma `Decimal` type. They come across the wire as strings like `"237"`. Always wrap with `Number(value)` before math — otherwise `reduce` concatenates strings → `NaN`.

### 6. Zod `.optional()` does NOT accept `null`
Frontend dropdowns with default "Select..." option send `null`. Zod `.optional()` accepts `undefined` but rejects `null`. Use `.optional().nullable()` for any field that might come from a dropdown.

### 7. Static Express routes MUST come before parameterized routes
`/customers/top` must be registered before `/customers/:id` or Express matches "top" as the `:id` param. Same for `/commissions/pay-bulk` before `/commissions/:id/pay`.

### 7a. Every return carries a fixed reason code, never free text
`Return.reasonCode` is the `ReturnReason` enum; the six codes and their labels
live in `shared/src/return-reasons.ts` so the pickers, the server and the
dashboard agree. A refund without a code is refused
(`pos/return-reason.ts` → `resolveReturnReason`); an exchange may go uncoded.
`Return.reason` keeps the label for receipts and legacy rows. Returns also carry
`businessDate` (the shift's trading day) and reduce THAT day, not the original
sale's day, in the P&L and the dashboard.

### 7a-1. One return window, for refunds AND exchanges
Settings → Returns Policy (`returnWindowDays`, default 15) is the only window.
`pos/return-window.ts` computes it in IST calendar days from the date on the
bill (bill dated 01-11, 7 days: open through 08-11 at any hour), and both
refund and exchange paths enforce it. Exchanges used to run on a hard-coded 15
days, so the setting did nothing at the till (KAN-5). `GET /sales/:id` carries
`returnWindow` so the screens say it has closed before anything is picked.

### 7b. Cost is snapshotted per line at checkout
`SaleItem.unitCost` is the landed cost when the piece was sold
(`pos/pricing.ts` → `landedUnitCost`: variant landing → product landing →
variant cost → product cost). NULL means no cost was ever entered; profit
leaves such lines out and counts them against cost coverage, never as ₹0 cost.
The P&L and the dashboard both read the snapshot, so a later cost edit cannot
rewrite past margins.

### 7c. Trading-day helpers live in `utils/business-date.ts`
`istBusinessDate`, `businessDateOf(session)`, `businessDateForUser`,
`currentBusinessDateForBranch`. Never build a date range with
`new Date(y, m, d)`: that is the host's timezone, right on the UTC prod box and
a day off anywhere else. Use `dateOnly(ymd)` from `utils/ist.ts`.

A shift left open from an ended trading day is STALE (`isStaleShift`) and
must never decide "today": two staff shifts opened 04-08-2026 and never closed
held the dashboard on that day for months (KAN-9). Pick open shifts through
`liveShiftsForBranch`, not a bare `posSession.findFirst({ status: 'open' })`.

### 7d. The business dashboard computes live, never from a summary table
The client's dashboard spec (v4.5, zones A to K) asks for a delta-updated
summary table; it was deliberately NOT built. `GET /api/v1/dashboard` aggregates
the sales tables per trading day with indexed queries (about 100 ms on a year
of data), so no write path can ever leave it stale. Definitions live in
`modules/dashboard/metrics.ts`: a return reduces the day it happens, a POS
exchange is one bill worth the difference, margin divides by COSTED sales.
Reports that total sales (`/reports/sales`, `/reports/daily-summary`) call
the same `periodTotals`, and the P&L leaves uncosted lines out of profit, so
no screen can disagree with the dashboard about what was sold (KAN-9).
Role access (§11A) is `shared/src/dashboard-access.ts` and is applied on the
SERVER: a box a role may not see is left out of the payload.

Live updates: `dashboard/events.ts` announces every successful write from ONE
middleware, and `/dashboard/stream` (SSE, read with `fetch` so the token stays
in a header) pushes it. Never add per-route "notify the dashboard" calls.

### 7e. Checkout options a client must not send go in `CheckoutInternal`
Controllers pass `req.body` straight into `posService.checkout`, so anything in
`CheckoutInput` is client-controllable. Server-only switches (finalising a
pending sale on its original day without deducting stock, dry-run quotes, the
legacy exchange endpoint's shift-free billing) are the fourth argument.
`POST /pos/exchange/quote` runs the real checkout and rolls it back: use it
whenever a screen must show what a bill will settle at.

### 7f. Every exchange is a bill
Both exchange entry points settle through checkout: the replacement is a real
Sale and the difference is a Payment. `POST /sales/:id/exchange` survives only
for app builds already installed (`sales/legacy-exchange.ts`); it records the
difference as cash because those screens never asked.

### 7g. Dates read DD-MM-YYYY, in India time
Use `formatIstDate` / `formatIstDateTime` / `formatDdMmYyyy` from
`@clothing-erp/shared` in code, and the date pipe (whose app-wide default is
`dd-MM-yyyy` at `+0530`) in templates. Never `toLocaleDateString` /
`toLocaleTimeString` without a timezone: the server runs UTC, and the PDF bill
printed every time 5h30m early until this was fixed.

### 7h. After changing `shared/`, restart `ng serve`
Rebuild it (`npm run build --workspace=shared`) AND restart the frontend dev
server: Vite pre-bundles `@clothing-erp/shared` once, so a running `ng serve`
keeps the old copy and fails at runtime ("X is not a function") on anything
new, while `ng build` passes. If a restart is not enough, delete
`frontend/.angular/cache`.

### 7i. Product photos: the browser shrinks, the server checks, nginx serves
The product page's Photos section (`inventory/product-photos.component.ts`)
re-encodes every photo in the browser to at most 2000px WebP
(`photo-prepare.ts`): fast on shop Wi-Fi, upright, and stripped of EXIF so a
phone's GPS position never reaches the website. The server keeps no image
library; it reads the real format and size from the bytes
(`products/image-meta.ts`) and refuses anything else. Files go through
`services/media-storage.ts` under unique, never-reused keys, so URLs cache
forever. The FIRST photo is the main one: `isPrimary` is rewritten to match
position 0 on every change, because the storefront orders by it.
Storage is local disk behind nginx for now (`docs/deploy-notes.md`); moving to
object storage is a second `MediaStorage` plus a copy keyed on `storageKey`.

A photo can be tagged with the colour it shows (`ProductImage.color`, only a
colour the product's variants carry, spelt as they spell it; NULL suits every
colour). The website picks a colour first, then narrows the sizes to it and
shows that colour's photos followed by the untagged ones
(`shop/colors.ts` → `galleryFor`, tested). What counts as a colour, and when
two spellings match, is `shared/src/product-colors.ts`, so the ERP picker and
the server agree.

Every product also has a permanent `articleCode`: a sequential number padded to
three digits (001, 002, ..., 1000), assigned by the DATABASE (`new_article_code()`
on `article_code_seq`) so imports and seeds get one too. Links accept it with or
without the zeros (`products/article-code.ts`). `shop.sabihasethnic.com/a/<code>` redirects to `/p/<slug>`; use it for
anything printed or shared, because the slug follows the name and changes on a
rename. Listing on the website is opt-in (`onlineVisible` defaults to false).

### 7j. Fixed costs, salaries and cash flow (KAN-12)
Payroll runs and attendance are retired (their tables stay as history). An
employee's salary is a `SalaryRevision` effective from a month (only the first
may start in the past); occasional dated additions and deductions are
`SalaryAdjustment`s (reasons in `shared/src/fixed-costs.ts`, nothing is ever
deducted automatically). Net payable = commitment ± adjustments, pro-rated by
calendar days around joining and leaving dates. Each employee-month becomes a
system payable `salary:{userId}:{month}` in Expenses from `salaryPayablesFromMonth`
on (`finance/salary-payables.ts`); it follows every change until money is paid,
then that month is closed to adjustments. Recurring expenses live on
`RecurringExpense` with dated revisions (`finance/recurring.ts`), materialised
as `recurring-expense:{id}:{month}` payables; future months are never
materialised. The monthly commitment is computed live (`finance/commitments.ts`),
never stored; a recurring line counts at this month's (possibly edited) bill.
Commission stays in the commission module: read for display, not duplicated.

Due dates (`salaryDueDate`, `recurringDueDate` in shared): salaries are paid in
arrears, due the 5th of the next month; a recurring expense is due on its
`dueDay` in the same month, or the next one when `dueNextMonth` (rent). Cash
flow (`finance/cash-flow.ts`) splits by due date: unpaid fixed costs falling
due from today to the end of month+N are the reserve (`reserveFor`), those
past due are outstanding, a month cancelled in Expenses is neither. Cash
(owner-declared `CashPosition`) and inventory at landing cost stay apart.

Inactive employees count nowhere. Disabling stamps `leavingDate` (the last
working day, today by default, audited as `employee.disabled`); salary counts
up to it as the final settlement and later months are voided. Every commission
total outside history reports filters `user.isActive` (the day-wise
Commissions page `GET /employees/commissions/days`, the month overview, cash flow).

The floor price (`finance/floor.ts`, arithmetic in `shared/src/fixed-costs.ts`)
is landing cost + this month's commitment ÷ expected articles + variable cost
per article, rounded UP to ₹5. Since KAN-24 the till shows it again, per line,
for the Owner and Manager (`pos/floor-guidance.ts`, `floorGap` in shared): green
"₹X above floor" / "At floor price", amber "₹X below floor", judged on the
line's final unit price after every discount, plus "Max X% off MRP"
(`maxDiscountOnMrpPct`, rounded down so it never breaks the floor). Display only,
no PIN, no block.
It rides with `landingCost` (§7k) and follows the same rules.
The product page shows it as pricing guidance under Landing Price (KAN-22,
Owner and Manager, `GET /finance/floor-price/add-on`): the Floor Sale Price
and a Suggested MRP = floor ÷ 0.90 rounded up to the rupee (`suggestedMrp`),
so the usual 10% discount still reaches the floor. Display only.

### 7k. Landing price at the till is Owner and Manager only (KAN-23)
Each billing line shows "Landing ₹X" under its price for the Owner and the
Manager. The SERVER decides (`canSeeLandingCost` in `shared/src/landing-cost-access.ts`):
`/pos/lookup` and `/pos/products/search` leave `landingCost` off the payload for
every other role. It is the Landing Price as entered (`landingPriceOf`, variant
then article), never the purchase cost. Screen only: checkout sends barcodes and
quantities, held bills are saved without it (resume fetches it again), and no
bill prints it. The mobile POS catalog does not carry it.

### 7l. Other sizes and colours at the till are Owner and Manager only (KAN-34)
A "Sizes" button on each billing line opens a stock grid (colours down, sizes
across) of every active variant of the same article, matched on `articleCode`
(`GET /pos/variants/:variantId/alternatives`, `pos/alternatives.ts`). Stock
viewing only: nothing is added to the bill from it. The SERVER gates it with
`canSeeAlternatives` in `shared/src/pos-alternatives.ts`, which also builds the
grid. Sizes follow Settings → Sizes order, then letter sizes, numbers, Free.

### 7m. Labels print colour by colour (KAN-37)
Wherever an article's variants are lined up for labels (right after creating a
product, Restock, Barcodes → Print by article) they print every size of one
colour, smallest first, before the next colour; colours keep the order they
were entered. One rule, `colourThenSize` in `shared/src/size-order.ts`, which
also holds the size order the till's Sizes grid uses (`compareSizes`: Settings
→ Sizes first, then letter sizes, numbers, Free).

### 8. ts-node-dev sometimes misses file changes
If you edit a file and don't see `[INFO] Restarting` in the backend log, force a restart. The `--respawn` flag isn't perfectly reliable. `touch` doesn't always work; you may need to modify file content (add/remove a blank line).

## Field mapping gotchas
When rendering sale items / inventory in the frontend:
- `item.variant.product.name` (not `item.productName`)
- `item.variant.size` / `item.variant.color`
- `sale.user.firstName + ' ' + sale.user.lastName` (cashier)
- `item.agent.firstName + ' ' + item.agent.lastName` (per-line salesman)
- `sale.customer.firstName + ' ' + sale.customer.lastName`
- `commission.user` (not `commission.employee`)

Always use fallback: `item.variant?.product?.name || item.productName || item.name`

## Module map

### Backend modules (`backend/src/modules/*`)
| Module | Purpose | Notable routes |
|---|---|---|
| `auth` | JWT login/refresh | `POST /login` |
| `branches` | Multi-branch config | CRUD |
| `users` / `employees` | Staff management | `GET/POST/PUT /employees`, `/:id/salary` (+ adjustments), commission calc |
| `products` | Products + variants + photos | CRUD, variant management, `/products/:id/images` (upload, order, main photo) |
| `inventory` | Stock levels, transfers, **import** | `/inventory/import/{template,preview,execute}` for Excel upload |
| `barcodes` | Barcode lookup/generation | Not the same as label printing |
| `printing` | Label designer + template engine | `/printing/printers`, `/printing/templates`, TSPL/ZPL/EPL2/ESC-POS/PDF drivers |
| `pos` | Checkout, cart, sessions | `/pos/checkout`, `/pos/cart/evaluate` (offer resolution) |
| `sales` | Sales history, returns, agent assignment | `PUT /sales/:saleId/agents` for retroactive agent tagging |
| `offers` | Discount engine | 5 types: percentage/flat/bogo_free/bogo_percent/bundle |
| `customers` | Customer CRM + loyalty | `GET /customers/top` for repeat tracking |
| `loyalty` | Points earn/redeem/config | `GET/PUT /loyalty/config` |
| `messaging` | WhatsApp (real, Graph API) + SMS (stub, pluggable) | `/messaging/send-bill`, `/messaging/send-custom` |
| `settings` | Global key/value settings | `commissionMode`, `messagingConfig`, etc. Label templates moved to `printing` module. |
| `expenses` | Legacy expense table, read only | Writes retired; spend lives in `payables` |
| `payables` | Owed vs paid (Expenses screen) | `ensure-month` raises recurring + salary rows, `/:id/pay` |
| `finance` | KAN-12 fixed costs and cash | `/month`, `/recurring`, `/floor-price`, `/cash-flow`, `/cash-position` |
| `reports` | Analytics + CSV export | Sales, inventory, commissions, P&L |
| `payments` | UPI/card gateway | Webhook at `/api/v1/webhooks/payment` (raw body) |
| `dashboard` | Business dashboard (spec v4.5) | `GET /dashboard`, `/dashboard/stream` (SSE), `/dashboard/drill/:kind`, `/dashboard/layout/:device`, `/dashboard/stock`, quick actions |
| `pending-sales` | Sold but not yet billed (§15.5) | capture (any role, barcode only, stock off at once), `/:id/finalize` → real bill on the original day, `/:id/void` |
| `floor-baskets` | Salesfloor scan (§7.2) | 3-digit basket per salesperson; the POS pulls it and lines carry `attribution = 'salesfloor'` |

Retired in KAN-13 because the shop never used them: the accounting ledger and
journal entries, and UPI statement import and matching (with its dashboard
item). Their tables stay as history; the screens, routes and API are gone.

### Frontend modules (`frontend/src/app/modules/*`)
`auth`, `dashboard` (grid layout, side panels, stock list), `sales`, `inventory`, `pos`, `customers`, `employees` (salary page per employee), `expenses` (incl. recurring), `finance` (cash flow, floor price), `reports`, `offers`, `settings`, `mobile-pos` (Floor tab for baskets and pending sales)

## Key data models
- `Sale` has `userId` (cashier). `SaleItem` has `agentId` (per-line salesman — independent of cashier).
- `Commission.userId` = agent/cashier who earned it. Rate comes from `User.commissionRate`.
- `Customer` has `loyaltyPoints`, `loyaltyTier` (bronze/silver/gold/platinum), `totalSpent`, `visitCount` (auto-incremented on sale).
- `SaleItem.offerId` + `effectiveUnitPrice` — stored at checkout for fair BOGO refunds.
- `Offer` → `OfferProduct[]` + `OfferVariant[]`. Variant-level beats product-level, then the
  best deal at the line's current quantity wins and priority breaks ties (§4b). The offer detail
  page shows the saved coverage in its own "Articles Covered" panel, read from these two relations
  rather than from the paged product picker below it.

## Global settings (in `Setting` table)
- `labelTemplate` — DEPRECATED, moved to `label_templates` table per-printer in the `printing` module
- `commissionMode` — `'item_level'` (default) or `'bill_level'`
- `messagingConfig` — `{ whatsappEnabled, whatsappPhoneNumberId, whatsappAccessToken, smsEnabled, smsProvider, smsApiKey, smsSenderId }` (tokens masked on GET)

## Local printer setup (done once)
The Zenpert 4T520 thermal printer is installed as a raw CUPS queue:
- Device: `/dev/usb/lp0` (udev rule gives `plugdev` group write access)
- Label templates are per-printer-profile, managed at `/settings/printers`
- Drivers: TSPL (default for Zenpert/TSC), ZPL, EPL2, ESC-POS, PDF

## Current hardware
- Zenpert 4T520 thermal label printer (TSC OEM, USB VID 1203:12a1) — 50×75mm labels loaded
- Uses TSPL (not ZPL). ₹ symbol doesn't render in internal fonts — use "Rs." prefix.

## Mobile POS (Android, Capacitor)
Native Android app wraps the same Angular frontend. Route: `/mobile-pos` (full-screen, no sidebar). Uses `@capacitor-mlkit/barcode-scanning` for fast ML Kit barcode scanning via the phone camera.

- Config: `frontend/capacitor.config.ts` (appId `com.clothingerp.pos`, webDir `dist/frontend/browser`)
- Android project: `frontend/android/` (scaffolded with `npx cap add android`)
- API URL: auto-resolves from `window.location.hostname` — so if phone opens `http://192.168.x.x:4200/mobile-pos`, API calls go to `http://192.168.x.x:3000/api/v1`. Laptop dev at `localhost` stays on `localhost:3000`.
- Camera permission in `AndroidManifest.xml` (`android.permission.CAMERA` + camera feature optional).
- Offline: scans resolve against the cached catalog (IndexedDB via
  `core/services/offline-store.ts`, held in memory by `OfflineService`;
  localStorage overflowed silently on a large catalog), checkout queues the
  bill under its `clientRef`, and pending sales from the Floor tab queue the
  same way. Everything syncs once on reconnect. Mobile checkout always sends a
  `clientRef`, so a double tap can never bill twice.
- An installed APK bundles its own copy of the screens: a backend change must
  keep the endpoints older builds call working (see §7f).

**Test in browser first (fastest):**
```bash
# On phone, open:  http://<laptop-LAN-IP>:4200/mobile-pos
# Scanner falls back to a prompt() in browser — no camera — but cart/checkout flow all works.
```

**Build native APK:**
```bash
./deploy/build-apk.sh            # debug  -> dist-apk/amir-pos-debug.apk
./deploy/build-apk.sh --release  # unsigned release
adb install -r dist-apk/amir-pos-debug.apk
```

The Android SDK **is now installed** at `~/Android/Sdk` (cmdline-tools +
platform-tools + `platforms;android-36` + `build-tools;36.0.0`, ~462 MB) and
`frontend/android/local.properties` is written by the build script. Java 21 and
Gradle 8.14.3 / AGP 8.13 are what the project expects.

**The APK talks to `https://erp.sabihasethnic.com/api/v1`** — the real prod
domain with a real certificate. No Pinggy tunnel and no laptop are involved.
The host is resolved in `frontend/src/environments/api-url.ts`, which is a
separate module on purpose: a production build REPLACES `environment.ts` with
`environment.prod.ts` (`angular.json` → `fileReplacements`), so a prod file
importing `./environment` would import itself.

Previously this pointed at `https://amir-pos.up.railway.app`, a Railway
deployment that never existed — an APK built before that fix could not reach a
backend at all.

**Live reload during dev** (optional, points the native app at the dev server):
```bash
CAP_SERVER_URL=http://192.168.148.129:4200 npx cap sync android
cd frontend/android && ./gradlew installDebug
```

## Bold / Underline on labels
- **Bold**: simulated via double-strike (text printed twice, 1-dot offset)
- **Underline**: drawn as a `BAR` line under the text
- **Italic**: NOT SUPPORTED by TSPL internal bitmap fonts — don't offer it
- **Barcode width** (KAN-32): `barWidthDots` on the barcode element, whole printer dots per
  narrow bar (1 to 6, unset = 2, `printing/ir/barWidth.ts`). Thermal printers can only widen in
  whole dots, so the designer lists each choice with its printed width
  (`label-designer/barcode-width.ts`, Code 128 counted as the printer encodes it) and warns when it
  runs past the label. The PDF driver auto-fits until a width is chosen. "Custom" stores a typed
  `widthMm` instead (also set by dragging the barcode's right edge): exact on PDF, while a thermal
  printer prints the widest whole-dot step that fits inside it, and the designer says so.
- **Article code** (KAN-40): an `articleCode` element (prefix in `content`, default "Art.").
  Callers never send the code: `printing/label-article-codes.ts` looks it up from each label's
  barcode (or SKU) at print time, and only when the template has a visible Article Code element.

## Status
Feature-complete modules: auth, branches, products, inventory (with Excel import), pos (with offers + loyalty redemption + agent tagging), sales, customers (detail page with KPIs + purchase history + loyalty timeline), employees (with commissions), offers, label printing, loyalty config, messaging config.

Placeholders / incomplete: E2E tests, some reports, actual SMS provider integration (Twilio/MSG91 etc. — framework exists but needs provider-specific payload formatting).
