-- Run against the STAGING copy of the production database, never against prod.
-- deploy/staging/refresh-data.sh applies it right after the restore.
--
-- Staging is a 1:1 copy of prod. This file is the complete list of what is
-- changed in the data, and every change has one purpose: nothing done on
-- staging may reach a real customer or move real money. Anything not listed
-- here (names, prices, stock, bills, staff logins, the Owner PIN) is left
-- exactly as prod has it. docs/staging-hosting.md lists the same changes.
\set ON_ERROR_STOP on

-- Refuse to run anywhere but the staging database.
DO $$
BEGIN
  IF current_database() NOT LIKE 'amir_pos_staging%' THEN
    RAISE EXCEPTION 'scrub.sql refused: connected to %, not a staging database', current_database();
  END IF;
END $$;

BEGIN;

-- Customer phones become numbers no phone network will route: Indian mobiles
-- start with 6-9, these start with 0. Built from the row id so the unique
-- index on customers.phone still holds. Emails go to the reserved .invalid TLD.
UPDATE customers SET phone = '0' || lpad(id::text, 9, '0');
UPDATE customers SET email = 'customer' || id || '@example.invalid' WHERE email IS NOT NULL;

-- The same people appear again as delivery contacts.
UPDATE addresses   SET phone = '0' || lpad(id::text, 9, '0');
UPDATE shop_orders SET "shipPhone" = '0' || lpad(id::text, 9, '0');

-- Suppliers are real people too, and can be messaged from the ERP.
UPDATE vendors SET phone = '0' || lpad(id::text, 9, '0') WHERE phone IS NOT NULL;
UPDATE vendors SET email = 'vendor' || id || '@example.invalid' WHERE email IS NOT NULL;

-- One-time codes and customer refresh sessions are live credentials for
-- prod's storefront accounts. They mean nothing on staging; drop them.
DELETE FROM customer_otps;
DELETE FROM customer_sessions;

-- Messaging: no WhatsApp or SMS from staging, whatever prod has configured.
UPDATE settings
   SET value = jsonb_build_object(
         'whatsappEnabled', false, 'whatsappPhoneNumberId', '', 'whatsappAccessToken', '',
         'smsEnabled', false, 'smsProvider', 'none', 'smsApiKey', '', 'smsSenderId', '')
 WHERE key = 'messagingConfig';

-- UPI: a QR printed on a staging bill must not be payable to the shop's real
-- account. Every VPA is replaced with one in the .invalid domain, which every
-- UPI app rejects, so the QR still renders and no money can move.
UPDATE settings
   SET value = jsonb_set(value::jsonb, '{accounts}', COALESCE((
         SELECT jsonb_agg(a || jsonb_build_object('vpa', 'staging' || ord || '@invalid'))
           FROM jsonb_array_elements(value::jsonb->'accounts') WITH ORDINALITY AS t(a, ord)
       ), '[]'::jsonb))
 WHERE key = 'upiConfig' AND jsonb_typeof(value::jsonb->'accounts') = 'array';
UPDATE settings
   SET value = jsonb_set(value::jsonb, '{vpa}', '"staging@invalid"')
 WHERE key = 'upiConfig' AND value::jsonb ? 'vpa';

-- Photos: prod stores each photo's absolute prod URL. Point them at staging's
-- own copy of the media folder (refresh-data.sh copies the files), so staging
-- never loads anything from prod. Not a customer/money switch: this one keeps
-- the two copies apart.
UPDATE product_images
   SET url = 'https://stage-shop.sabihasethnic.com/media/' || substr(url, length('https://shop.sabihasethnic.com/media/') + 1)
 WHERE url LIKE 'https://shop.sabihasethnic.com/media/%';

COMMIT;

-- Proof for the refresh log.
SELECT 'customers with a routable phone' AS check, count(*) FROM customers WHERE phone ~ '^\+?(91)?[6-9]'
UNION ALL
SELECT 'customers with a real email', count(*) FROM customers WHERE email IS NOT NULL AND email NOT LIKE '%@example.invalid'
UNION ALL
SELECT 'vendors with a routable phone', count(*) FROM vendors WHERE phone ~ '^\+?(91)?[6-9]'
UNION ALL
SELECT 'upi accounts with a real vpa', count(*) FROM settings, jsonb_array_elements(CASE WHEN jsonb_typeof(value::jsonb->'accounts') = 'array' THEN value::jsonb->'accounts' ELSE '[]'::jsonb END) a
 WHERE key = 'upiConfig' AND a->>'vpa' NOT LIKE '%@invalid'
UNION ALL
SELECT 'photos still loading from prod', count(*) FROM product_images WHERE url LIKE 'https://shop.sabihasethnic.com/%';
