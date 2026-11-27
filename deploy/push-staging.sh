#!/usr/bin/env bash
# Deploy the current checkout to STAGING (stage.sabihasethnic.com and
# stage-shop.sabihasethnic.com), non-interactively.
#
#   ./deploy/push-staging.sh                # build HEAD here, ship, migrate, restart, smoke check
#   ./deploy/push-staging.sh --reset-db     # first recreate the staging DB from the masked prod copy
#   ./deploy/push-staging.sh --allow-dirty  # deploy the working tree as-is
#   ./deploy/push-staging.sh --skip-build   # reuse the last local build
#
# Staging is a 1:1 copy of prod (docs/staging-hosting.md), so this is push.sh
# and push-shop.sh run against the staging folders, with two differences:
#
# - It logs in as the restricted `amir-staging` user with an SSH key
#   (STAGING_SSH_KEY), never as root. That user can restart the two staging
#   services and nothing else, cannot read prod's .env and has no rights on the
#   prod database. BatchMode means it fails instead of ever prompting.
# - It runs `prisma migrate deploy` on staging every time. On prod that is a
#   manual step taken before push.sh; on staging, finding a broken migration
#   before prod does is the point.
set -euo pipefail

cd "$(dirname "$0")/.."
ROOT=$(pwd)
ALLOW_DIRTY=0
SKIP_BUILD=0
RESET_DB=0
for a in "$@"; do
  case "$a" in
    --allow-dirty) ALLOW_DIRTY=1 ;;
    --skip-build)  SKIP_BUILD=1 ;;
    --reset-db)    RESET_DB=1 ;;
    *) echo "unknown flag: $a" >&2; exit 2 ;;
  esac
done

HOST="${STAGING_HOST:-147.93.169.149}"
KEY="${STAGING_SSH_KEY:-$HOME/work/personal/.ssh/amir_staging_ed25519}"
KNOWN="${STAGING_KNOWN_HOSTS:-$(dirname "$KEY")/known_hosts}"
ERP_URL=https://stage.sabihasethnic.com
SHOP_URL=https://stage-shop.sabihasethnic.com
[ -f "$KEY" ] || { echo "✗ staging deploy key not found at $KEY" >&2; exit 1; }

SSH_OPTS=(-o BatchMode=yes -o IdentitiesOnly=yes -i "$KEY" -o UserKnownHostsFile="$KNOWN"
          -o StrictHostKeyChecking=accept-new -o ConnectTimeout=20 -o ServerAliveInterval=15)
remote_run() { ssh "${SSH_OPTS[@]}" "amir-staging@$HOST" "$1" </dev/null; }
remote_put() { scp -q "${SSH_OPTS[@]}" "$1" "amir-staging@$HOST:$2"; }
# macOS tar otherwise adds AppleDouble ._ files to every archive.
export COPYFILE_DISABLE=1

# ---------------------------------------------------------------- preflight --
SHA=$(git rev-parse HEAD)
SHORT=$(git rev-parse --short HEAD)
BRANCH=$(git rev-parse --abbrev-ref HEAD)
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  if [ "$ALLOW_DIRTY" -eq 0 ]; then
    echo "✗ Uncommitted changes present. Commit them, or pass --allow-dirty." >&2
    exit 1
  fi
  SHORT="$SHORT-dirty"
fi
echo "▶ Deploying $BRANCH @ $SHORT to staging"
remote_run 'true' || { echo "✗ cannot reach amir-staging@$HOST with $KEY" >&2; exit 1; }

# -------------------------------------------------------------------- build --
# Exactly the prod build (push.sh, push-shop.sh). The storefront bakes its own
# URL into robots.txt and canonical links at build time, so that one value is
# the staging hostname.
if [ "$SKIP_BUILD" -eq 0 ]; then
  [ -d node_modules ] || { echo "▶ Installing dependencies"; npm ci; }
  echo "▶ Building shared";              npm run build --workspace=shared
  echo "▶ Generating Prisma client";     ( cd backend && npx prisma generate )
  echo "▶ Building backend (tsc)";       npm run build --workspace=backend
  echo "▶ Building frontend (production)"; npm run build --workspace=frontend
  echo "▶ Building storefront (SHOP_SITE_URL=$SHOP_URL)"
  SHOP_SITE_URL="$SHOP_URL" npm run build --workspace=storefront
fi
for d in backend/dist frontend/dist/frontend/browser shared/dist storefront/.next/standalone; do
  [ -d "$d" ] || { echo "✗ $d missing, build first" >&2; exit 1; }
done

# ------------------------------------------------------------------ package --
STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT
R="$STAGE/release"
mkdir -p "$R/app/backend" "$R/app/shared" "$R/app/frontend" "$R/app/storefront" "$R/shop"
cp -a backend/dist "$R/app/backend/dist"
mkdir -p "$R/app/backend/public"
cp -a frontend/dist/frontend/browser/. "$R/app/backend/public/"
cp -a backend/prisma "$R/app/backend/prisma"
cp backend/package.json "$R/app/backend/"
cp -a shared/dist "$R/app/shared/dist"
cp shared/package.json "$R/app/shared/"
# npm ci needs every workspace manifest, even for workspaces not run here.
cp frontend/package.json "$R/app/frontend/"
cp storefront/package.json "$R/app/storefront/"
cp package.json package-lock.json "$R/app/"
echo "$SHA $BRANCH" > "$R/.release-commit"
# Storefront: the same standalone bundle push-shop.sh ships.
cp -a storefront/.next/standalone/. "$R/shop/"
mkdir -p "$R/shop/storefront/.next"
cp -a storefront/.next/static "$R/shop/storefront/.next/static"
[ -d storefront/public ] && cp -a storefront/public "$R/shop/storefront/public"
cp "$R/.release-commit" "$R/shop/.release-commit"

TAR="$STAGE/staging-release.tar.gz"
tar --no-mac-metadata --no-xattrs -czf "$TAR" -C "$STAGE" release
echo "▶ Packaged release: $(du -h "$TAR" | cut -f1)"
remote_put "$TAR" /tmp/staging-release.tar.gz

# -------------------------------------------------------- release on the box --
remote_run "set -euo pipefail
APP=/opt/amir-pos-staging
SHOP=/opt/amir-shop-staging
S=/tmp/staging-release
rm -rf \$S && mkdir -p \$S
tar --warning=no-unknown-keyword --strip-components=1 -xzf /tmp/staging-release.tar.gz -C \$S
rm -f /tmp/staging-release.tar.gz

echo '▶ Dependencies'
cp \$S/app/package.json \$S/app/package-lock.json \$APP/
for w in backend shared frontend storefront; do mkdir -p \$APP/\$w; cp \$S/app/\$w/package.json \$APP/\$w/; done
NEW_LOCK=\$(sha256sum \$APP/package-lock.json | cut -d' ' -f1)
if [ ! -d \$APP/node_modules ] || [ \"\$(cat \$APP/.lock-hash 2>/dev/null)\" != \"\$NEW_LOCK\" ]; then
  echo '  package-lock.json changed: npm ci (a few minutes)'
  ( cd \$APP && npm ci --no-audit --no-fund --loglevel=error )
  echo \"\$NEW_LOCK\" > \$APP/.lock-hash
else
  echo '  unchanged'
fi

echo '▶ Swapping in the new build (previous kept as .prev)'
rm -rf \$APP/backend/dist.prev \$APP/backend/public.prev \$APP/shared/dist.prev \$APP/backend/prisma.prev
for d in backend/dist backend/public shared/dist backend/prisma; do
  if [ -d \$APP/\$d ]; then mv \$APP/\$d \$APP/\$d.prev; fi
  mv \$S/app/\$d \$APP/\$d
done
if [ -f \$APP/.release-commit ]; then cp \$APP/.release-commit \$APP/.release-commit.prev; fi
cp \$S/.release-commit \$APP/.release-commit

echo '▶ Prisma client'
( cd \$APP/backend && npx prisma generate >/dev/null )

if [ '$RESET_DB' = '1' ]; then
  echo '▶ Resetting the staging database from the masked prod copy'
  sudo -n systemctl stop amir-shop-staging
  sudo -n systemctl stop amir-pos-staging
  URL=\$(grep '^DATABASE_URL=' \$APP/backend/.env | cut -d= -f2-)
  psql -X -v ON_ERROR_STOP=1 -q \"\${URL%/*}/postgres\" \
    -c 'DROP DATABASE IF EXISTS amir_pos_staging WITH (FORCE)' \
    -c 'CREATE DATABASE amir_pos_staging TEMPLATE amir_pos_staging_tpl'
fi

echo '▶ Migrations (prisma migrate deploy)'
OUT=\$(cd \$APP/backend && npx prisma migrate deploy 2>&1) || { echo "\$OUT"; echo '✗ migrate deploy failed'; exit 1; }
echo "\$OUT" | grep -E 'migrations? found|Applying|applied|No pending' || true

echo '▶ Storefront bundle'
rm -rf \$SHOP/app.prev
if [ -d \$SHOP/app ]; then mv \$SHOP/app \$SHOP/app.prev; fi
mv \$S/shop \$SHOP/app

echo '▶ Restarting staging'
sudo -n systemctl restart amir-pos-staging
sudo -n systemctl restart amir-shop-staging
sleep 6
if ! sudo -n systemctl is-active amir-pos-staging >/dev/null || ! sudo -n systemctl is-active amir-shop-staging >/dev/null; then
  echo '✗ A staging service did not come up. Last log lines:'
  sudo -n journalctl -u amir-pos-staging -n 40 --no-pager | tail -15
  sudo -n journalctl -u amir-shop-staging -n 40 --no-pager | tail -8
  if [ -d \$APP/backend/dist.prev ]; then
    echo '  rolling back to the previous staging build'
    for d in backend/dist backend/public shared/dist backend/prisma; do
      rm -rf \$APP/\$d; mv \$APP/\$d.prev \$APP/\$d
    done
    if [ -f \$APP/.release-commit.prev ]; then mv \$APP/.release-commit.prev \$APP/.release-commit; fi
    if [ -d \$SHOP/app.prev ]; then rm -rf \$SHOP/app; mv \$SHOP/app.prev \$SHOP/app; fi
    ( cd \$APP/backend && npx prisma generate >/dev/null )
    sudo -n systemctl restart amir-pos-staging
    sudo -n systemctl restart amir-shop-staging
  fi
  exit 1
fi
rm -rf \$S"

# -------------------------------------------------------------- smoke check --
# The staging shop is behind a password the deploy user does not hold, so the
# storefront itself is checked on the box (loopback, no nginx), and the public
# address must answer 401: that proves nginx is up and the password enforced.
echo "▶ Smoke check"
FAIL=0
check() { # <expected> <actual> <label>
  echo "  $3 -> $2"
  [ "$2" = "$1" ] || { echo "    expected $1" >&2; FAIL=1; }
}
# /api/health is the backend itself (an unknown /api/v1 path falls through to
# the Angular index with a 200), and it must report the commit just shipped.
check "${SHA:0:7}" "$(curl -s --max-time 25 "$ERP_URL/api/health" | sed -n 's/.*"release":"\([0-9a-f]*\)".*/\1/p')" "$ERP_URL/api/health release"
check 200 "$(curl -s -o /dev/null -w '%{http_code}' --max-time 25 "$ERP_URL/")" "$ERP_URL/"
check 200 "$(remote_run "curl -s -o /dev/null -w '%{http_code}' --max-time 25 http://127.0.0.1:3101/")" "storefront on the box (127.0.0.1:3101)"
check 401 "$(curl -s -o /dev/null -w '%{http_code}' --max-time 25 "$SHOP_URL/")" "$SHOP_URL/ without the password"
[ "$FAIL" -eq 0 ] || { echo "✗ Staging smoke check failed" >&2; exit 1; }
echo "✓ Staging now runs $BRANCH @ $SHORT"
echo "  ERP:  $ERP_URL"
echo "  Shop: $SHOP_URL  (user stage, password in /root/.amir-staging-shop-password on the box)"
