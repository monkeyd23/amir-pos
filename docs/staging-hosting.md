# Staging environment for amir-pos

Staging is **live** (set up 28-11-2026) as a 1:1 copy of production on the same Contabo box:

- ERP (admin + POS): **https://stage.sabihasethnic.com**
- Storefront: **https://stage-shop.sabihasethnic.com**
- Deploy a ticket: `./deploy/push-staging.sh` (see "Deploying to staging")

The first half of this file is the research that chose the box (free tiers compared); the second
half is how staging is built, every way it differs from production, and how to operate it.
## What staging has to run

Read from the repo (`Dockerfile`, `railway.toml`, `deploy/`, `docs/deploy-notes.md`,
`backend/src`, `storefront/`):

| Piece | How prod runs it | What that means for a host |
|---|---|---|
| ERP API + Angular admin/POS | One Node 20 process (`backend/dist/server.js`, port 3000). With `NODE_ENV=production` Express also serves the Angular build from `backend/public` | A long-running Node server, not serverless functions |
| Storefront | Next.js 14 `output: 'standalone'`, `node server.js` on port 3001, calls the API over loopback (`SHOP_API_BASE`) | A second long-running Node server |
| Database | PostgreSQL 16, Prisma 5, 56 migrations. Prod DB is **17 MB** | Any Postgres 16; tiny |
| Media | Product photos on local disk (`MEDIA_DIR`, 1.4 MB today), served by nginx | Needs a persistent disk or a shared volume |
| Background work | `setInterval` timers: shop sweeper (`modules/shop/sweeper.ts`), loyalty expiry (`modules/loyalty/expiry.ts`) | **Hosts that sleep the app stop these** |
| Live dashboard | Server-Sent Events on `/api/v1/dashboard/stream` | Long-lived connections; serverless platforms cut them |
| Payments, WhatsApp | Cashfree, WhatsApp Graph API, keys in `.env` and the `Setting` table | Staging must never reach real customers or real money |

`Dockerfile` and `railway.toml` exist but are stale: the Dockerfile has no storefront, and Docker
has never been installed on the prod box. A platform-as-a-service would need a new Dockerfile for
the storefront too.

### The production box today (read-only check)

| Item | Value |
|---|---|
| Location | Contabo Asia, **Mumbai** (`147.93.169.149`) |
| CPU / RAM | 6 cores, 11 GB, **about 10 GB free**, load average 0.00 |
| Disk | 193 GB, **185 GB free** |
| Software | Ubuntu 24.04, PostgreSQL 16.15, nginx 1.24, Node 20 |
| Cost | Already paid; a second app adds nothing |

## Comparison

Free-tier facts are from the providers' own docs or pricing pages where they could be read, and
from 2026 reviews otherwise; *(unconfirmed)* marks what could not be checked first-hand.

| Option | Free limits | Sleep / cold start | Database | Custom subdomain | Latency from India | Per-ticket previews | Gotchas |
|---|---|---|---|---|---|---|---|
| **Second app on the Contabo VPS** | Whatever the box has: about 10 GB RAM, 5 idle cores, 185 GB disk | **Never sleeps** | Same Postgres 16 cluster, separate database and role | Yes: `staging.` + `staging-shop.sabihasethnic.com`, Let's Encrypt | **Mumbai, same as prod** | Yes, as fixed slots (see below); not automatic per pull request | Shares a machine with the live till: needs resource caps and care with nginx reloads. Root SSH is password-only today, so agents need their own restricted user |
| **Render** | Free web services: 512 MB, 750 instance hours per workspace per month | Spins down after **15 min** idle, about **1 min** to wake | Free Postgres, 1 GB, **expires** (30 days per Render's free page; some pages say 90) | Yes | Singapore region | Preview environments *(unconfirmed on free)* | Two services running all month need 1,488 hours, over the 750. Timers and SSE die while asleep. Needs a storefront Dockerfile |
| **Railway** | 30-day trial with a one-time $5, then Free plan: **$1 of usage per month** | Services sleep when idle | Postgres as a paid-usage service | Yes | Singapore region | **Yes**, PR environments are a core feature | $1/month does not run two Node apps and Postgres; realistically the $5 Hobby plan |
| **Fly.io** | **No free tier for new customers** (2-hour / 7-day trial) | Machines can autostop | Paid | Yes | Asia regions | Via scripts | Not free |
| **Koyeb** | **One** free web service: 512 MB, 0.1 vCPU | Scales to zero after 1 h, 1 to 5 s to wake | Free Postgres: 1 GB, **5 compute hours per month**, sleeps after 5 min | Yes | Free instances only in some regions *(unconfirmed which)* | No (one service) | One service cannot hold API and storefront; 5 DB hours a month is a few review sessions |
| **Northflank** | Developer sandbox: 2 services, 1 database, 2 cron jobs, always on | No sleep | 1 small DB | Yes | US/EU regions *(unconfirmed)* | Preview environments exist *(unconfirmed on free)* | Very small resources; a card may be required; not for production |
| **Cloudflare Pages / Workers** | Static: unlimited requests, 500 builds/month. Functions share Workers Free: 100k requests/day, **10 ms CPU** | No sleep (edge) | None (D1 is SQLite, not Postgres) | Yes | Excellent (edge) | **Yes, every branch gets a URL** | Can host the Angular build only. Express, Prisma, timers and SSE do not run on Workers; Next.js needs Cloudflare's own adapter |
| **Vercel Hobby** | Generous | Serverless | None built in | Yes | Mumbai edge | **Yes**, per PR | **Hobby is non-commercial use only**; a shop's ERP staging needs Pro. Express API does not fit |
| **Netlify Free** | 300 credits per month | Serverless | None | Yes | Edge | Yes, deploy previews | Same problem: static plus functions, not a Node server |
| **Neon** (DB only) | 1 GB per project, 100 CU-hours per project per month, 10 branches per project | Scales to zero, sub-second wake | Postgres, **branching** | n/a | Singapore region | **Yes, a DB branch per ticket** | Database only; still needs somewhere to run Node |
| **Supabase** (DB only) | 500 MB, 2 free projects | **Pauses after 7 days** without a request | Postgres | n/a | Mumbai region | Branching is paid | Database only; pausing means a dead staging after a quiet week |
| **Oracle Cloud Always Free** | Ampere A1 now reported as **2 OCPU / 12 GB** (cut in Aug 2026), plus 2 tiny AMD VMs | No sleep, but idle VMs are **reclaimed** (p95 CPU under 20% for 7 days) | Self-managed | Yes | Mumbai / Hyderabad regions | Self-built | A1 capacity in Mumbai and Hyderabad is notoriously unavailable; card verification rejects many Indian (RuPay) cards; a mostly idle staging box is exactly what gets reclaimed |

## Decision: a second app on the existing Contabo VPS

**Zero cost, the same machine, always on, in Mumbai.** The box was 90% idle with 10 GB of free
memory, and it runs exactly the OS, Postgres, nginx and Node versions production runs. Every PaaS
option above either sleeps (killing the sweeper timers and the live dashboard), cannot run two
long-lived Node servers, or is not free for a business. The cost is sharing a machine with the
live till, contained by a separate Unix user, a separate database role, systemd resource caps,
and a deploy user that can restart staging and nothing else.

## How staging mirrors production

Staging exists so that a ticket that passes on staging passes on prod. So it is built the same
way, in production mode, with prod's data:

| | Production | Staging |
|---|---|---|
| Build | Built on the laptop by `push.sh` / `push-shop.sh` | Built on the laptop by `push-staging.sh`, same commands |
| Mode | `NODE_ENV=production`, Express serves the Angular build | Same |
| Node, Postgres, nginx | Node 20, PostgreSQL 16.15, nginx 1.24 on this box | Same binaries, same box |
| Layout | `/opt/amir-pos` (app, workspace `node_modules`), `/opt/amir-shop/app` (standalone) | `/opt/amir-pos-staging`, `/opt/amir-shop-staging/app`, same structure |
| Services | `amir-pos.service`, `amir-shop.service` | `amir-pos-staging.service`, `amir-shop-staging.service`, copies of prod's units |
| nginx | `erp` vhost proxies everything to Node; `shop` vhost proxies Next, serves `/media/` from disk, routes webhooks to Express; certbot-managed TLS and redirect | Same two vhosts, same locations, certbot-managed TLS and redirect |
| Schema | `prisma migrate deploy`, 55 migrations | Same migrations, applied by every deploy |
| Data | Live | Fresh `pg_dump` of prod, restored, then masked |
| Photos | `/opt/amir-pos/media` | Copied from prod on every data refresh |

### Every difference from production

The rule is: only what stops staging reaching a real customer or real money, plus what two copies
on one box cannot share. This list is complete.

**Stops staging reaching customers or money** (`deploy/staging/scrub.sql`, applied to the data):

1. Customer phones are replaced with `0` + the row id padded to 10 digits (`0000000001`). Indian
   mobiles start with 6 to 9, so no message can be delivered. The same mask applies to delivery
   addresses (`addresses.phone`, `shop_orders.shipPhone`) and to vendor phones.
2. Customer and vendor emails become `customer<id>@example.invalid` / `vendor<id>@example.invalid`.
3. The `messagingConfig` setting is reset: WhatsApp and SMS disabled, every key blank. (Prod has
   both disabled and no token today; staging stays that way even if prod changes.)
4. Every UPI ID in the `upiConfig` setting becomes `staging<n>@invalid`, so a QR printed on a
   staging bill renders but no UPI app will pay it.
5. Storefront one-time codes and customer refresh sessions (`customer_otps`,
   `customer_sessions`) are deleted: they are live credentials for prod accounts.
6. The staging `.env` is prod's `.env` with any WhatsApp, SMS, Cashfree or payment-provider key
   removed. (Prod has none set today, so in practice nothing is removed.)

**Two copies on one box** (names, ports, secrets, isolation):

7. Hostnames `stage.` / `stage-shop.sabihasethnic.com`; `FRONTEND_URL`, `SHOP_SITE_URL` and
   `MEDIA_PUBLIC_URL` point at them. The storefront bakes `SHOP_SITE_URL` in at build time, so
   that one string differs inside the storefront build.
8. Ports 3100 (API) and 3101 (storefront) instead of 3000 and 3001, both blocked from the
   internet by the firewall, like prod's.
9. Database `amir_pos_staging`, owned by role `amir_staging`, which has no rights on `amir_pos`.
10. New `JWT_SECRET`, `JWT_REFRESH_SECRET`, `SHOP_JWT_SECRET`, so a staging login token is
    worthless on prod (staff passwords are prod's, since the users table is copied).
11. Unix user `amir-staging` instead of `amir`: it cannot read prod's files or `.env`.
12. systemd caps on the staging units only: `Nice=10`, `CPUQuota=200%` / `100%`, `MemoryMax=3G` /
    `1G`. The Node heap limits are prod's. These only matter if staging misbehaves, and then they
    protect the till.
13. Staging migrates automatically on every deploy; prod is migrated by hand before `push.sh`.
    Same migrations, same result.

**Kept private and apart from prod** (asked for on 28-11-2026):

14. Both staging sites send `X-Robots-Tag: noindex, nofollow` on every response.
15. The staging storefront is behind a password (nginx basic auth, user `stage`). The plain
    password is on the box in `/root/.amir-staging-shop-password` (root only); nginx holds only
    the hash in `/etc/nginx/amir-staging.htpasswd`. Two paths stay open: `/media/` (the staging
    ERP shows those photos on its own pages) and the payment webhook (a gateway cannot type a
    password and the webhook checks its own signature). The staging ERP has no basic auth: its
    API calls carry their own `Authorization: Bearer` header, which would collide with it, and the
    ERP login guards every screen already.
16. Product photos: prod stores each photo's absolute prod URL, so `scrub.sql` rewrites
    `https://shop.sabihasethnic.com/media/...` to `https://stage-shop.sabihasethnic.com/media/...`
    and the refresh copies the files into staging's own folder (`/opt/amir-pos-staging/media`).
    Staging never loads a photo from prod, and photos uploaded or deleted on staging touch only
    staging's folder.

**Told apart on screen** (KAN-7):

17. Every staging screen, ERP and website, carries a striped amber "Staging" banner along the top.
    It is decided from the hostname (`isStagingHost` in `shared/src/staging.ts`), not from data or
    `.env`, because those are copies of prod's. Nothing has to be set on the box. The website reads
    its baked `SHOP_SITE_URL`, so the banner is in the server-rendered HTML.

What is deliberately **not** different: payment provider (prod has none configured, staging the
same), `NODE_ENV`, `SHOP_CHECKOUT_ENABLED` (false on both), staff accounts and the Owner PIN,
prices, stock, bills, customer names.

The ERP's "View on website" links follow the server: the photos endpoint
(`GET /products/:id/images`) returns `meta.shopUrl`, which is `SHOP_SITE_URL` when set (staging:
`https://stage-shop.sabihasethnic.com`) and otherwise the live shop (prod sets nothing, so prod
is unchanged). That keeps one Angular build for both and is not a staging mode: it is the shop
address read from config instead of compiled in.

Known effect of the masking: storefront login on staging cannot receive a code (the phones are
masked and WhatsApp is off, exactly as intended), so customer-account flows on the staging shop
cannot be completed end to end. Browsing, cart and product pages work. The storefront's "Order on
WhatsApp" link opens the shop's real WhatsApp number, as on prod (accepted).

## What is on the server

| What | Where |
|---|---|
| Unix user (key login only, password locked) | `amir-staging` |
| ERP app | `/opt/amir-pos-staging` (`backend/.env` is `600 amir-staging`) |
| Storefront | `/opt/amir-shop-staging/app` (previous build in `app.prev`) |
| Photos | `/opt/amir-pos-staging/media` |
| Units | `/etc/systemd/system/amir-pos-staging.service`, `amir-shop-staging.service` (enabled) |
| nginx | `/etc/nginx/sites-available/amir-pos-staging`, `amir-shop-staging` (full files from `deploy/staging/nginx-stage*.conf`, certbot certs `stage.`, `stage-shop.`) |
| Shop password | user `stage`; hash in `/etc/nginx/amir-staging.htpasswd`, plain text in `/root/.amir-staging-shop-password` (root only) |
| Databases | `amir_pos_staging` (live), `amir_pos_staging_tpl` (masked prod copy, used by `--reset-db`) |
| DB password | `/root/.amir-staging-db-password` (root only) and the staging `.env` |
| sudoers | `/etc/sudoers.d/amir-staging`: start / stop / restart / is-active of the two staging units, last 40 log lines |
| Root-only tools | `/usr/local/sbin/amir-staging-refresh`, `/usr/local/share/amir-staging/scrub.sql` (root-owned, because root runs them) |
| Deploy key (laptop) | `~/work/personal/.ssh/amir_staging_ed25519`, known hosts next to it |

Sources for all of it are in `deploy/staging/`. `setup-server.sh` is idempotent and recreates
everything above, requesting a certificate first for any staging host that has none.

## Deploying to staging

From `~/work/personal/amir-pos`, on the branch to review:

```sh
./deploy/push-staging.sh                # build HEAD, ship, migrate, restart, smoke check
./deploy/push-staging.sh --reset-db     # start from the masked prod copy (use when switching
                                        # between tickets that carry migrations)
./deploy/push-staging.sh --allow-dirty  # review uncommitted work
```

It never prompts (SSH `BatchMode`, `sudo -n`), so an agent can run it unattended. Steps: build
exactly as prod does; ship one tarball as `amir-staging`; `npm ci` only when `package-lock.json`
changed; swap the build in, keeping `.prev`; `prisma generate`; optional DB reset;
`prisma migrate deploy`; restart both units; roll back automatically if either fails to start;
smoke check that `https://stage.sabihasethnic.com/api/health` reports the shipped commit as
`release`, then `/` and the storefront. The SHA and branch on staging are in
`/opt/amir-pos-staging/.release-commit`; `/api/health` shows the short commit.

The deploy user cannot read prod's `.env`, cannot connect to the prod database, and its sudo
stops at the two staging units.

## Refreshing staging data from prod

On the box, as root (it reads prod, so it is never run by the deploy user):

```sh
amir-staging-refresh
```

It dumps prod, rebuilds `amir_pos_staging_tpl`, applies `scrub.sql` (which refuses to run on any
database not named `amir_pos_staging*` and prints a check that no routable phone, real email or
real UPI ID is left), recreates `amir_pos_staging` from it, copies the photos and restarts staging.

## Production change made with this work: firewall

Approved separately on 28-11-2026. Before it, the prod API listened on every interface (`*:3000`)
with the firewall off, so `http://147.93.169.149:3000/api/v1/health` answered **200** from the
internet over plain HTTP, bypassing nginx and TLS.

Done: `ufw` enabled with default deny incoming and only `22/tcp`, `80/tcp`, `443/tcp` allowed
(IPv4 and IPv6). A 5-minute auto-disable timer guarded the change until a fresh SSH login had been
confirmed, then it was cancelled. No production service, unit, vhost or code was changed.

| Check | Before | After |
|---|---|---|
| `https://erp.sabihasethnic.com/api/v1/health` | 200 | 200 |
| `https://erp.sabihasethnic.com/` | 200 | 200 |
| `https://shop.sabihasethnic.com/` | 200 | 200 |
| `https://sabihasethnic.com/` | 200 | 200 |
| `http://147.93.169.149:3000/api/v1/health` from outside | **200** | **no answer** |
| On the box, `http://127.0.0.1:3000/api/v1/health` | 200 | 200 |
| New SSH login | ok | ok |

Staging's 3100 / 3101 are covered by the same rules. Express still binds to all interfaces in
code (`server.ts` calls `app.listen(port)`); binding it to `127.0.0.1` would be a second layer
but needs a prod deploy, so it is left for a separate change.

## Sources

- Render free tier: https://render.com/docs/free
- Railway: https://docs.railway.com/pricing/free-trial, https://docs.railway.com/pricing/plans
- Fly.io: https://fly.io/docs/about/discontinued-plans/
- Koyeb: https://www.koyeb.com/docs/databases, https://www.koyeb.com/blog/top-postgresql-database-free-tiers-in-2026
- Northflank: https://northflank.com/pricing, https://northflank.com/docs/v1/application/billing/project-types
- Cloudflare: https://developers.cloudflare.com/pages/platform/limits, https://developers.cloudflare.com/workers/platform/pricing/
- Vercel: https://vercel.com/docs/plans/hobby, https://vercel.com/docs/limits/fair-use-policy
- Netlify: https://docs.netlify.com/manage/accounts-and-billing/billing/billing-for-credit-based-plans/credit-based-pricing-plans/
- Neon: https://neon.com/pricing, https://neon.com/docs/introduction/plans
- Supabase: https://supabase.com/docs/guides/platform/free-project-pausing
- Oracle: https://docs.oracle.com/iaas/Content/FreeTier/resourceref.htm, https://infoq.com/news/2026/07/oracle-cloud-free-tier-limits/, https://dev.to/ashish-codejourney/getting-a-free-oracle-cloud-vps-from-india-the-full-guide-and-the-rupay-wall-nobody-warns-you-4p5o
- Box location: https://ipinfo.io/147.93.169.149
