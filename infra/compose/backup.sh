#!/usr/bin/env bash
# Writes a custom-format pg_dump of the immunenet database to a host file.
#
# Usage: infra/compose/backup.sh [output-file]
# Default output: infra/compose/backups/immunenet-<UTC timestamp>.dump (git-ignored, mode 0600).
# The dump is streamed from the running postgres service; nothing is written inside the container.
set -euo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
compose_file="$script_dir/compose.yaml"
out=${1:-$script_dir/backups/immunenet-$(date -u +%Y%m%dT%H%M%SZ).dump}

mkdir -p -- "$(dirname -- "$out")"
tmp=$(mktemp -- "$out.partial.XXXXXX")
trap 'rm -f -- "$tmp"' EXIT

# PGPASSWORD is read from the container's environment, so the password never appears on the host command line.
docker compose -f "$compose_file" exec -T postgres sh -c \
  'PGPASSWORD="$POSTGRES_PASSWORD" exec pg_dump --host=127.0.0.1 --port=5432 --username=immunenet_owner --dbname=immunenet --format=custom --no-owner' \
  > "$tmp"

# Fail now if the archive is unreadable, rather than discovering it during a restore.
docker compose -f "$compose_file" exec -T postgres pg_restore --list < "$tmp" > /dev/null

chmod 0600 -- "$tmp"
mv -- "$tmp" "$out"
trap - EXIT
echo "backup written: $out ($(wc -c < "$out") bytes)"
