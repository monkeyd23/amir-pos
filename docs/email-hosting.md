# Email hosting for sabihasethnic.com

Research notes (27-11-2026) on getting free mailboxes like `name@sabihasethnic.com`
for Sabiha's Ethnic. Nothing has been signed up for and no DNS has been changed.

## Where the domain lives today

Checked read-only with `whois` and `dig` on 27-11-2026.

| Item | Value |
|---|---|
| Registrar | **Hostinger** (HOSTINGER operations, UAB, IANA 1636) |
| Registered / expires | 14-05-2026 / **14-05-2027** (renew before then) |
| Nameservers (DNS) | `horizon.dns-parking.com`, `orbit.dns-parking.com`, i.e. **Hostinger DNS** (SOA `dns.hostinger.com`). Records are edited in Hostinger hPanel, Domains, DNS / Nameservers. |
| A records | `sabihasethnic.com`, `erp.`, `shop.` all point to `147.93.169.149` (the Contabo VPS, see `deploy-notes.md`) |
| MX | **none** |
| TXT / SPF | **none** |
| DMARC (`_dmarc`) | **none** |
| CAA | none |

So mail to the domain bounces today, and there is nothing to migrate or conflict with.
The ERP itself sends no email (WhatsApp/SMS only), so no existing SPF include has to be kept.

## Comparison

Facts are from each provider's own pricing or docs page where it could be read (27-11-2026),
otherwise from 2026 reviews; cells marked *(unconfirmed)* could not be checked against an
official page. Prices exclude 18% GST where it applies.

### Real mailboxes (receive and send as @sabihasethnic.com)

| Service | Cost | Mailboxes | Storage | Access | Sending | Catch-all / aliases | India | Main gotchas |
|---|---|---|---|---|---|---|---|---|
| **Purelymail** | **$10 per year for the whole account** (about ₹850) | **Unlimited** users and domains, no per-user charge | No hard limit (soft: pay-per-use beyond ~$10 of resources) | IMAP, POP3, SMTP, webmail; any mail app (Gmail app, iPhone Mail, Outlook, Thunderbird) | Normal person-to-person and transactional mail. No marketing, mailing lists or bulk | Catch-all and routing rules yes | Yes (service is worldwide) | Tiny company, no 24/7 support, UI a bit rough, "obscure servers occasionally block" mail. Banned without refund for marketing/bulk mail |
| **Zoho Mail Forever Free** | Free | 5 users, 1 domain | 5 GB each | Web + Zoho Mail app only. **No IMAP/POP** | Yes, auto-throttled | Aliases, groups | India DC | **Not offered to us in practice**: the pricing page hides it and sign-up via `workplace.zoho.com/signup?type=org&plan=free` still ended on a paid plan picker (from ₹99). "*Available only in select data centers" |
| **Lark Starter** (ByteDance) | Free | Up to 20 users | 100 GB pooled | Lark app, webmail, third-party clients per Lark's help centre | Yes | Public (shared) mailboxes | *(unconfirmed)* | Email is listed in every plan; custom-domain mail on the free plan is claimed by Lark's marketing but not on the plan table. Heavy all-in-one chat/docs app; data held outside India; owned by ByteDance |
| **Migadu Micro** | $19 per year, whole account | Unlimited | 5 GB (soft) | IMAP/SMTP | **20 out/day**, 200 in/day | Yes | Yes | Send cap is tight for a shop. Annual only |
| **Zoho Mail Lite** | about ₹59 per user/month | per user | 5 GB | Web, app, IMAP/SMTP | Yes | Yes | India DC | Per user, so 3 mailboxes is about ₹2,100/year |
| **Hostinger Business Email** | about ₹29 per mailbox/month intro, renews about ₹69 | per mailbox | 10 GB+ | Webmail, app, IMAP/SMTP | Yes | Forwarding, aliases | Yes | Same company as the registrar, so DNS can be set automatically. Renewal price is over double the intro |
| **Spacemail** (Spaceship) | $1.45/month for 1 mailbox, $2.37 for 3 (intro, 30% off) | 1 to 5 | 5 to 15 GB | IMAP/SMTP, apps | Yes | Yes | Yes | Intro pricing; extra mailboxes add up |
| **Rediffmail Pro** | from about ₹270 per mailbox/year | per mailbox | up to 10 GB | Webmail, IMAP | Yes | *(unconfirmed)* | Indian company, data in India | Dated product; pricing *(unconfirmed)* from review sites |
| **Proton Mail Plus** | $3.99/month yearly ($4.99 monthly) | **1 user**, 10 addresses | 15 GB | Proton apps; IMAP only via Bridge on a desktop | Yes | Catch-all yes | Yes | **Proton's free plan does not support custom domains.** Per user, so poor value for several people |
| **MXroute** | $59 per year | Unlimited | 10 GB | IMAP/POP/SMTP | 400/hour per account | Yes | Yes | Good, but 6x Purelymail |
| Google Workspace / Microsoft 365 | about ₹270 / ₹335 per user/month | per user | 30 GB / 50 GB | Everything | Yes | Yes | Yes | The polished choice, priced per user |

### Forwarding only (receive at @sabihasethnic.com, read in Gmail)

| Service | Cost | Limits | Gotchas |
|---|---|---|---|
| **Cloudflare Email Routing** | Free | 200 rules per domain, 200 destination addresses, 25 MiB per message | Needs the nameservers moved from Hostinger to Cloudflare. Outbound only to verified addresses on the free plan |
| **ImprovMX** | Free | 1 domain, 25 aliases, 500 mails/day, no SMTP | Forwarding pauses when the daily limit is hit |
| **Forward Email** | Free | Unlimited domains, catch-all | "Email forwarding only, which means you cannot send mail" |

All three depend on Gmail "Send mail as" for replies, and **Google removes "Send mail as" for
third-party addresses in January 2027** (new setups may already be refused). After that the
shop could receive at its domain but would reply from a personal Gmail address.

### Not options

- **Proton Mail free, Tuta free**: no custom domain on the free plans.
- **Yandex 360**: free business tier ended 17-04-2023; unpaid orgs drop to read-only.
- **Hostinger free mail**: only bundled with a Hostinger *hosting* plan, and only for 12 months.
  The site runs on Contabo, so there is no such plan.
- **Self-hosting on the Contabo VPS** (Mailcow, Stalwart): free in money, but it puts mail on the
  production box, VPS IP ranges are often on blocklists so mail lands in spam, and someone has
  to patch and watch it. Not worth it for a few mailboxes.

## Recommendation: Purelymail ($10 a year)

Zoho's free plan was the first choice, but it is not actually offered to new sign-ups here
(the plan picker after sign-up started at ₹99). There is no truly free provider left that gives
several real mailboxes on a custom domain with sending and a normal mail app, so the honest
answer is "nearly free":

- **$10 a year covers every mailbox** (`sabiha@`, `orders@`, `accounts@`, ...), unlike Zoho Lite,
  Proton, Google or Microsoft which charge per person. Five mailboxes cost the same as one.
- **Full IMAP/SMTP**, so staff read it in the Gmail app, the phone's own mail app or Outlook.
  This also keeps working after Google's January 2027 change, which only affects Gmail
  *fetching* and *sending as* outside addresses, not IMAP accounts added to the Gmail app.
- **Catch-all**, so anything sent to a mistyped address still arrives.
- Moving away later is just new MX/SPF/DKIM records; the addresses stay the same.

Trade-off accepted: a small company with slower support. For a shop sending normal customer
mail that is fine; it is not for newsletters (use a marketing tool for those).

**Free fallback if paying nothing is a hard rule:** Lark Starter (up to 20 users). Confirm at
sign-up that it accepts `sabihasethnic.com` before adding any DNS records.

**If a known brand matters more than price:** Zoho Mail Lite (about ₹59 per user per month,
India data centre). Its records are kept further down.

If the ERP ever has to send email itself (bills, password resets), use a transactional sender
(Amazon SES, Resend, Zoho ZeptoMail) and add its include to the same SPF record.

### Purelymail setup steps (not done yet)

1. Sign up at https://purelymail.com/signup/ and pay the $10.
2. In the Purelymail dashboard, **Add New Domain**, `sabihasethnic.com`. It shows the ownership
   record value (#3 below).
3. Add the records below in **Hostinger hPanel, Domains, sabihasethnic.com, DNS records**. There
   are no existing MX or TXT records, so nothing has to be removed. Leave the A records alone.
4. Wait for Purelymail to show the domain as verified, then create the users and a catch-all
   routing rule, and add each account to the phone (https://purelymail.com/docs/deviceSetup).

### DNS records for Purelymail

From https://purelymail.com/docs/domainDocs (the Add New Domain page shows the same list with
the real ownership value).

| # | Type | Name / Host | Value | Priority |
|---|---|---|---|---|
| 1 | MX | `@` | `mailserver.purelymail.com` | 50 |
| 2 | TXT | `@` | `v=spf1 include:_spf.purelymail.com ~all` | |
| 3 | TXT | `@` | `purelymail_ownership_proof=<value shown on the Add New Domain page>` | |
| 4 | CNAME | `purelymail1._domainkey` | `key1.dkimroot.purelymail.com` | |
| 5 | CNAME | `purelymail2._domainkey` | `key2.dkimroot.purelymail.com` | |
| 6 | CNAME | `purelymail3._domainkey` | `key3.dkimroot.purelymail.com` | |
| 7 | CNAME | `_dmarc` | `dmarcroot.purelymail.com` | |

TTL 3600 for all. DKIM and DMARC are CNAMEs, not TXT: Purelymail rotates the three signing keys
itself and publishes the DMARC policy for you. If you would rather own the DMARC policy (to get
reports), use a TXT on `_dmarc` instead of #7:
`v=DMARC1; p=none; rua=mailto:dmarc@sabihasethnic.com; adkim=r; aspf=r; pct=100`, then tighten
to `p=quarantine` after a few weeks of clean reports.

### Alternative: Zoho Mail (Lite, or Free if it is ever offered)

Sign up at https://www.zoho.com/en-in/mail/zohomail-pricing.html with **India** as the country,
so the org lands in the India data centre (`zoho.in` now redirects there). Then in Hostinger:

| Type | Name / Host | Value | Priority |
|---|---|---|---|
| TXT | `@` | `zoho-verification=zbXXXXXXXX.zmverify.zoho.in` (value shown by Zoho) | |
| MX | `@` | `mx.zoho.in` | 10 |
| MX | `@` | `mx2.zoho.in` | 20 |
| MX | `@` | `mx3.zoho.in` | 50 |
| TXT | `@` | `v=spf1 include:zoho.in ~all` | |
| TXT | `zmail._domainkey` (the selector you type in Zoho) | `v=DKIM1; k=rsa; p=<key generated in Zoho admin console>` | |
| TXT | `_dmarc` | `v=DMARC1; p=none; rua=mailto:dmarc@sabihasethnic.com; adkim=r; aspf=r; pct=100` | |

If the org lands on the global data centre, use `mx.zoho.com` etc. and `include:zoho.com`; the
Zoho admin console is the source of truth. DKIM must be **Verified** and **Enabled** in the
console; publishing the record alone does not turn signing on.

### Rules for whichever provider is picked

- **One SPF record only.** Extend it (`v=spf1 include:A include:B ~all`), never add a second
  `v=spf1` TXT.
- Hostinger's editor takes `@` for the apex and the bare host for the rest (`_dmarc`, not
  `_dmarc.sabihasethnic.com`).
- `dmarc@` must exist (a catch-all covers it).

### Check after setup

```sh
dig +short MX sabihasethnic.com
dig +short TXT sabihasethnic.com
dig +short CNAME purelymail1._domainkey.sabihasethnic.com
dig +short _dmarc.sabihasethnic.com TXT
```

Then send a test mail to a Gmail address and confirm "Show original" says SPF, DKIM and DMARC
all **PASS**.

## Sources

- Purelymail: https://purelymail.com/pricing, https://purelymail.com/, https://purelymail.com/docs/domainDocs
- Zoho Mail: https://www.zoho.com/en-in/mail/zohomail-pricing.html, https://www.zoho.com/mail/help/adminconsole/rates-and-limits.html, https://zoho.com/mail/help/adminconsole/old/dkim-configuration.html, India prices https://appadvisor.in/software/zoho-mail
- Lark: https://www.larksuite.com/en_us/plans, https://www.larksuite.com/en_us/product/email
- Proton: https://proton.me/mail/pricing
- Spacemail: https://www.spaceship.com/email/
- Hostinger: https://docs.hostinger.com/emails/overview, https://www.hostinger.com/support/?p=10136, India price https://zoutons.com/news/hostinger-business-email-price-india-2026
- Rediffmail Pro: https://www.capterra.in/software/1012728/rediffmail-pro
- Google Workspace / Microsoft 365 India: https://cloudfysystems.com/blog/google-workspace-pricing-plans-india, https://www.microsoft.com/en-in/microsoft-365/exchange/exchange-online
- Cloudflare: https://developers.cloudflare.com/email-service/platform/limits/, https://developers.cloudflare.com/email-service/platform/pricing/
- Gmail send-as and POP removal: https://support.google.com/mail/answer/22370, https://support.google.com/mail/answer/17101213, https://support.google.com/mail/answer/16604719
- ImprovMX: https://www.improvmx.com/pricing
- Forward Email: https://forwardemail.net/en/pricing
- Migadu: https://migadu.com/pricing/
- MXroute: https://mxroute.com/
- Yandex 360: https://www.yandex.com/support/business/payment/plans.html
