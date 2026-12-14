#!/usr/bin/env bash
# Restore an encrypted backup made by scripts/backup-db.sh into an EMPTY database (never over live data).
#   RESTORE_DATABASE_URL=postgres://... BACKUP_PASSPHRASE=... scripts/restore-db.sh <file.dump.enc>
set -euo pipefail
: "${RESTORE_DATABASE_URL:?set RESTORE_DATABASE_URL (an empty database)}"
: "${BACKUP_PASSPHRASE:?set BACKUP_PASSPHRASE}"
file="${1:?usage: restore-db.sh <file.dump.enc>}"
existing="$(psql "$RESTORE_DATABASE_URL" -Atc "select count(*) from pg_tables where schemaname in ('design','rt','iam','audit','files')")"
[ "$existing" = 0 ] || { echo "target already holds application tables; restore into an empty database" >&2; exit 1; }
openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:BACKUP_PASSPHRASE -in "$file" \
  | pg_restore --no-owner --no-privileges --exit-on-error --dbname="$RESTORE_DATABASE_URL"
echo "restored $file" >&2
