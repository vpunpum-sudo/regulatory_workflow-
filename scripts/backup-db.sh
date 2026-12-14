#!/usr/bin/env bash
# Encrypted backup of the application database (all schemas) into one file, checked before it is kept.
#   BACKUP_DATABASE_URL=postgres://...  BACKUP_PASSPHRASE=...  scripts/backup-db.sh [out-dir]
# Writes <out-dir>/workflow-db-<UTC time>.dump.enc (AES-256, PBKDF2) and prints its path. Restore with scripts/restore-db.sh.
# The dump holds personal data: never store it unencrypted, and keep the passphrase somewhere other than next to the file.
set -euo pipefail
: "${BACKUP_DATABASE_URL:?set BACKUP_DATABASE_URL}"
: "${BACKUP_PASSPHRASE:?set BACKUP_PASSPHRASE}"
out="${1:-backups}"
mkdir -p "$out"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
dump="$(mktemp)"; trap 'rm -f "$dump"' EXIT
# No owners or privileges: the restore target has its own roles (Supabase manages its own).
pg_dump --format=custom --no-owner --no-privileges --dbname="$BACKUP_DATABASE_URL" --file="$dump"
# A dump that cannot be listed is not a backup.
tables="$(pg_restore --list "$dump" | grep -c ' TABLE DATA ' || true)"
[ "$tables" -gt 0 ] || { echo "backup has no table data; not kept" >&2; exit 1; }
file="$out/workflow-db-$stamp.dump.enc"
openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass env:BACKUP_PASSPHRASE -in "$dump" -out "$file"
# Prove the encrypted file opens with the passphrase and still lists the same tables.
back="$(openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:BACKUP_PASSPHRASE -in "$file" | pg_restore --list | grep -c ' TABLE DATA ' || true)"
[ "$back" = "$tables" ] || { echo "encrypted backup does not match the dump; removed" >&2; rm -f "$file"; exit 1; }
echo "$file ($tables tables, $(wc -c < "$file") bytes)" >&2
echo "$file"
