#!/usr/bin/env bash
# Replace the staging data with a fresh, masked copy of production.
# Run as root ON THE BOX (it reads prod, so it is never run by the deploy user):
#
#   amir-staging-refresh      (installed to /usr/local/sbin by setup-server.sh)
#
# 1. pg_dump the prod database (read-only for prod).
# 2. Restore it into amir_pos_staging_tpl and apply scrub.sql to it.
# 3. Recreate amir_pos_staging from that template. push-staging.sh --reset-db
#    does step 3 on its own, so a ticket's migrations never outlive the ticket.
# 4. Copy the product photos.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 1; }
psql_su() { sudo -u postgres psql -X -P pager=off -v ON_ERROR_STOP=1 "$@"; }

DUMP=/root/db-backups/staging-src.dump
echo "▶ Dumping prod"
sudo -u postgres pg_dump -Fc amir_pos > "$DUMP"

echo "▶ Stopping staging"
systemctl stop amir-shop-staging amir-pos-staging 2>/dev/null || true

echo "▶ Rebuilding the template"
psql_su -d postgres -c "DROP DATABASE IF EXISTS amir_pos_staging_tpl WITH (FORCE)"
psql_su -d postgres -c "CREATE DATABASE amir_pos_staging_tpl OWNER amir_staging"
sudo -u postgres pg_restore --no-owner --no-privileges --role=amir_staging --exit-on-error \
  -d amir_pos_staging_tpl < "$DUMP"
psql_su -d amir_pos_staging_tpl -f /usr/local/share/amir-staging/scrub.sql

echo "▶ Recreating amir_pos_staging from the template"
psql_su -d postgres -c "DROP DATABASE IF EXISTS amir_pos_staging WITH (FORCE)"
psql_su -d postgres -c "CREATE DATABASE amir_pos_staging TEMPLATE amir_pos_staging_tpl OWNER amir_staging"

echo "▶ Copying product photos"
rsync -a --delete /opt/amir-pos/media/ /opt/amir-pos-staging/media/
chown -R amir-staging:amir-staging /opt/amir-pos-staging/media

if [ -d /opt/amir-pos-staging/backend/dist ]; then
  echo "▶ Starting staging"
  systemctl start amir-pos-staging amir-shop-staging
fi
rm -f "$DUMP"
echo "✓ Staging data refreshed from prod and masked"
