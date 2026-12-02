#!/bin/sh
# One-shot migrator for the ImmuneNet database.
#
# - Applies /migrations/NNN_*.sql in filename order, each file at most once,
#   tracked in public.immunenet_schema_migrations.
# - Provisions the least-privilege registry reader role (SELECT on the public
#   registry views only) and sets its password from IMMUNENET_READER_PASSWORD.
# - Connection settings come from the standard PG* environment variables.
# Safe to re-run: applied migrations are skipped and the role is updated in place.
set -eu

: "${PGHOST:?PGHOST is required}"
: "${PGUSER:?PGUSER is required}"
: "${PGDATABASE:?PGDATABASE is required}"
: "${PGPASSWORD:?PGPASSWORD is required}"
: "${IMMUNENET_READER_PASSWORD:?IMMUNENET_READER_PASSWORD is required}"

psql -X -q -v ON_ERROR_STOP=1 <<'SQL'
CREATE TABLE IF NOT EXISTS public.immunenet_schema_migrations (
  filename text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
SQL

applied_files=0
for file in /migrations/[0-9][0-9][0-9]_*.sql; do
  if [ ! -f "$file" ]; then
    echo "No numbered migrations found in /migrations" >&2
    exit 1
  fi
  name=$(basename "$file")
  already=$(psql -X -At -v ON_ERROR_STOP=1 -v name="$name" <<'SQL'
SELECT count(*) FROM public.immunenet_schema_migrations WHERE filename = :'name';
SQL
  )
  if [ "$already" = "1" ]; then
    echo "skip $name (already applied)"
    continue
  fi
  echo "apply $name"
  psql -X -q -v ON_ERROR_STOP=1 -f "$file"
  psql -X -q -v ON_ERROR_STOP=1 -v name="$name" <<'SQL'
INSERT INTO public.immunenet_schema_migrations (filename) VALUES (:'name');
SQL
  applied_files=$((applied_files + 1))
done
echo "migrations applied in this run: $applied_files"

psql -X -q -v ON_ERROR_STOP=1 -v reader_password="$IMMUNENET_READER_PASSWORD" <<'SQL'
SELECT format('CREATE ROLE immunenet_registry_reader LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'immunenet_registry_reader') \gexec
ALTER ROLE immunenet_registry_reader WITH LOGIN PASSWORD :'reader_password';
GRANT USAGE ON SCHEMA immunenet TO immunenet_registry_reader;
GRANT SELECT ON immunenet.registry_public_versions,
  immunenet.registry_public_evidence,
  immunenet.registry_public_changes
  TO immunenet_registry_reader;
SQL
echo "registry reader role ready"
