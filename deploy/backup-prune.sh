#!/bin/sh
# Prune old database backups on the prod box so the disk never fills.
#
# Installed as /usr/local/sbin/amir-pos-backup-prune and run daily by
# /etc/cron.d/amir-pos-backup-prune (see docs/deploy-notes.md, "Backups").
# Deletes dumps older than 7 days in each backup folder, but always keeps the
# newest one in each folder, however old: with no scheduled backups, the last
# pre-deploy dump may be the only one there is. Logs what it removes to syslog
# (journalctl -t amir-pos-backup-prune).
set -eu

DAYS=7
DIRS="/var/backups/amir-pos /root/db-backups"

for dir in $DIRS; do
  [ -d "$dir" ] || continue
  newest=$(find "$dir" -maxdepth 1 -type f \( -name '*.sql.gz' -o -name '*.dump' -o -name '*.csv' \) \
    -printf '%T@ %f\n' | sort -n | tail -1 | cut -d' ' -f2-)
  [ -n "$newest" ] || continue
  find "$dir" -maxdepth 1 -type f \( -name '*.sql.gz' -o -name '*.dump' -o -name '*.csv' \) \
    -mtime +"$DAYS" ! -name "$newest" -print -delete | logger -t amir-pos-backup-prune
done
