#!/usr/bin/env bash
# One-time, idempotent setup of the staging copy on the production box.
# Run as root ON THE BOX from a folder holding the files in deploy/staging/
# plus deploy_key.pub (the staging deploy key's public half):
#
#   bash setup-server.sh /root/amir-staging-setup
#
# It never touches a production service, the production nginx vhosts, the
# production .env or the production database. What it creates:
#   Unix user   amir-staging (SSH key only, no password)
#   folders     /opt/amir-pos-staging, /opt/amir-shop-staging
#   database    role amir_staging, databases amir_pos_staging(_tpl)
#   systemd     amir-pos-staging (:3100), amir-shop-staging (:3101)
#   nginx       stage.sabihasethnic.com, stage-shop.sabihasethnic.com (TLS via certbot,
#               shop behind basic auth user "stage", both noindex)
#   sudoers     amir-staging may start/stop/restart those two units, nothing else
# See docs/staging-hosting.md.
set -euo pipefail
SRC=${1:?usage: setup-server.sh <folder with the staging files>}
[ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 1; }
psql_su() { sudo -u postgres psql -X -P pager=off -v ON_ERROR_STOP=1 -At "$@"; }

echo "▶ Unix user"
id amir-staging >/dev/null 2>&1 || useradd --create-home --shell /bin/bash amir-staging
passwd -l amir-staging >/dev/null
install -d -o amir-staging -g amir-staging -m 700 /home/amir-staging/.ssh
install -o amir-staging -g amir-staging -m 600 "$SRC/deploy_key.pub" /home/amir-staging/.ssh/authorized_keys

echo "▶ Folders"
install -d -o amir-staging -g amir-staging -m 755 \
  /opt/amir-pos-staging /opt/amir-pos-staging/backend /opt/amir-pos-staging/media /opt/amir-shop-staging
# Root runs both of these (the SQL as the postgres superuser), so they are
# root-owned and outside anything the staging user can write to.
install -d -m 755 /usr/local/share/amir-staging
install -o root -g root -m 644 "$SRC/scrub.sql" /usr/local/share/amir-staging/scrub.sql
install -o root -g root -m 755 "$SRC/refresh-data.sh" /usr/local/sbin/amir-staging-refresh

echo "▶ Database role"
PWFILE=/root/.amir-staging-db-password
if [ "$(psql_su -c "select count(*) from pg_roles where rolname='amir_staging'")" = 0 ]; then
  ( umask 077; openssl rand -hex 24 > "$PWFILE" )
  psql_su -c "CREATE ROLE amir_staging LOGIN CREATEDB CONNECTION LIMIT 30 PASSWORD '$(cat "$PWFILE")'"
fi
[ -s "$PWFILE" ] || { echo "role amir_staging exists but $PWFILE is missing" >&2; exit 1; }

echo "▶ Staging .env (a copy of prod's, with the staging overrides appended)"
ENVF=/opt/amir-pos-staging/backend/.env
if [ ! -f "$ENVF" ]; then
  TMP=$(mktemp)
  # Keep every prod setting except the ones that name prod's host, database,
  # secrets, media folder, or a third-party key that could reach customers or money.
  grep -vE '^(DATABASE_URL|PORT|FRONTEND_URL|JWT_SECRET|JWT_REFRESH_SECRET|SHOP_JWT_SECRET|MEDIA_DIR|MEDIA_PUBLIC_URL|SHOP_SITE_URL|SHOP_HOST|WEBHOOK_BASE_URL|WHATSAPP_[A-Z_]*|SMS_API_KEY|CASHFREE_[A-Z_]*|PAYMENT_PROVIDER)=' \
    /opt/amir-pos/backend/.env > "$TMP"
  cat >> "$TMP" <<EOF

# ---- STAGING overrides, see docs/staging-hosting.md ----
DATABASE_URL=postgresql://amir_staging:$(cat "$PWFILE")@127.0.0.1:5432/amir_pos_staging
PORT=3100
FRONTEND_URL=https://stage.sabihasethnic.com
JWT_SECRET=$(openssl rand -hex 32)
JWT_REFRESH_SECRET=$(openssl rand -hex 32)
SHOP_JWT_SECRET=$(openssl rand -hex 32)
MEDIA_DIR=/opt/amir-pos-staging/media
MEDIA_PUBLIC_URL=https://stage-shop.sabihasethnic.com/media
SHOP_SITE_URL=https://stage-shop.sabihasethnic.com
EOF
  install -o amir-staging -g amir-staging -m 600 "$TMP" "$ENVF"
  rm -f "$TMP"
fi

echo "▶ sudoers"
cat > /etc/sudoers.d/amir-staging <<'EOF'
# Staging deploy user: may control the two staging units and read their logs. Nothing else.
Cmnd_Alias STAGING_UNITS = \
  /usr/bin/systemctl start amir-pos-staging, /usr/bin/systemctl stop amir-pos-staging, \
  /usr/bin/systemctl restart amir-pos-staging, /usr/bin/systemctl is-active amir-pos-staging, \
  /usr/bin/systemctl start amir-shop-staging, /usr/bin/systemctl stop amir-shop-staging, \
  /usr/bin/systemctl restart amir-shop-staging, /usr/bin/systemctl is-active amir-shop-staging, \
  /usr/bin/journalctl -u amir-pos-staging -n 40 --no-pager, \
  /usr/bin/journalctl -u amir-shop-staging -n 40 --no-pager
amir-staging ALL=(root) NOPASSWD: STAGING_UNITS
EOF
chmod 440 /etc/sudoers.d/amir-staging
visudo -cf /etc/sudoers.d/amir-staging

echo "▶ systemd units"
install -m 644 "$SRC/amir-pos-staging.service"  /etc/systemd/system/amir-pos-staging.service
install -m 644 "$SRC/amir-shop-staging.service" /etc/systemd/system/amir-shop-staging.service
systemctl daemon-reload
systemctl enable amir-pos-staging amir-shop-staging

echo "▶ Storefront password (basic auth)"
# User "stage". The plain password is kept root-only on the box so it can be
# handed to reviewers; nginx only ever sees the hash.
SHOP_PW=/root/.amir-staging-shop-password
if [ ! -s /etc/nginx/amir-staging.htpasswd ]; then
  ( umask 077; openssl rand -base64 18 | tr -d '/+=' | cut -c1-20 > "$SHOP_PW" )
  printf 'stage:%s\n' "$(openssl passwd -apr1 -in "$SHOP_PW")" > /etc/nginx/amir-staging.htpasswd
fi
chown root:www-data /etc/nginx/amir-staging.htpasswd
chmod 640 /etc/nginx/amir-staging.htpasswd

echo "▶ nginx vhosts (and their certificates)"
# The vhosts in the repo are the final, TLS-included files. A host without a
# certificate yet first gets a bare port-80 block so certbot can prove the
# domain, then the real file replaces it.
for pair in "nginx-stage.conf:amir-pos-staging:stage.sabihasethnic.com" \
            "nginx-stage-shop.conf:amir-shop-staging:stage-shop.sabihasethnic.com"; do
  IFS=: read -r f name host <<<"$pair"
  if [ ! -f "/etc/letsencrypt/live/$host/fullchain.pem" ]; then
    printf 'server {\n    listen 80;\n    listen [::]:80;\n    server_name %s;\n    return 404;\n}\n' "$host" \
      > "/etc/nginx/sites-available/$name"
    ln -sf "/etc/nginx/sites-available/$name" "/etc/nginx/sites-enabled/$name"
    nginx -t && systemctl reload nginx
    certbot certonly --nginx --non-interactive --cert-name "$host" -d "$host"
  fi
  install -m 644 "$SRC/$f" "/etc/nginx/sites-available/$name"
  ln -sf "/etc/nginx/sites-available/$name" "/etc/nginx/sites-enabled/$name"
done
nginx -t
systemctl reload nginx

echo "✓ Staging scaffolding in place. Next: amir-staging-refresh, then deploy/push-staging.sh."
