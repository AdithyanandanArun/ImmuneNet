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

# Opt-in writable roles. They are created only when the caller supplies their
# passwords, so the default read-only stack keeps the same roles and grants.
if [ -n "${IMMUNENET_API_WRITER_PASSWORD:-}" ]; then
psql -X -q -v ON_ERROR_STOP=1 -v writer_password="$IMMUNENET_API_WRITER_PASSWORD" <<'SQL'
SELECT format('CREATE ROLE immunenet_api_writer LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'immunenet_api_writer') \gexec
ALTER ROLE immunenet_api_writer WITH LOGIN PASSWORD :'writer_password';
GRANT USAGE ON SCHEMA immunenet TO immunenet_api_writer;
GRANT SELECT, INSERT ON immunenet.users, immunenet.organizations, immunenet.memberships, immunenet.api_tokens, immunenet.user_credentials, immunenet.user_identities, immunenet.user_sessions, immunenet.device_authorizations, immunenet.community_fixes TO immunenet_api_writer;
GRANT UPDATE (share_fixes_to_community) ON immunenet.organizations TO immunenet_api_writer;
GRANT UPDATE (status, user_id, org_id, approved_at) ON immunenet.device_authorizations TO immunenet_api_writer;
GRANT UPDATE (revoked_at, last_used_at) ON immunenet.api_tokens TO immunenet_api_writer;
GRANT UPDATE (login, email) ON immunenet.user_identities TO immunenet_api_writer;
GRANT UPDATE (active_org_id), DELETE ON immunenet.user_sessions TO immunenet_api_writer;
GRANT SELECT, INSERT, UPDATE (entry, verified_at, updated_by, updated_at) ON immunenet.repo_immunity_entries TO immunenet_api_writer;
GRANT SELECT, INSERT ON immunenet.fix_transfer_reports TO immunenet_api_writer;
GRANT SELECT, INSERT ON immunenet.exploration_marks TO immunenet_api_writer;
GRANT SELECT ON
  immunenet.registry_public_versions,
  immunenet.registry_public_evidence,
  immunenet.registry_public_changes,
  immunenet.api_tokens,
  immunenet.api_idempotency,
  immunenet.memberships,
  immunenet.vaccines,
  immunenet.vaccine_versions,
  immunenet.publications,
  immunenet.qualifications,
  immunenet.qualification_evidence,
  immunenet.evidence,
  immunenet.approvals,
  immunenet.audit,
  immunenet.registry_cursor,
  immunenet.jobs,
  immunenet.repositories,
  immunenet.snapshots,
  immunenet.subscriptions,
  immunenet.runs,
  immunenet.findings,
  immunenet.patches
  TO immunenet_api_writer;
GRANT INSERT ON
  immunenet.vaccines,
  immunenet.vaccine_versions,
  immunenet.publications,
  immunenet.approvals,
  immunenet.api_idempotency,
  immunenet.audit,
  immunenet.registry_changes,
  immunenet.jobs
  TO immunenet_api_writer;
REVOKE UPDATE ON
  immunenet.publications,
  immunenet.approvals,
  immunenet.registry_cursor,
  immunenet.jobs
  FROM immunenet_api_writer;
REVOKE UPDATE (owner_id) ON immunenet.vaccines FROM immunenet_api_writer;
REVOKE UPDATE (digest) ON immunenet.vaccine_versions FROM immunenet_api_writer;
GRANT UPDATE (state) ON immunenet.publications TO immunenet_api_writer;
GRANT UPDATE (used_at) ON immunenet.approvals TO immunenet_api_writer;
GRANT UPDATE (last_sequence) ON immunenet.registry_cursor TO immunenet_api_writer;
GRANT UPDATE (state, lease_token, lease_until, worker_id) ON immunenet.jobs TO immunenet_api_writer;
GRANT USAGE ON SEQUENCE immunenet.audit_id_seq TO immunenet_api_writer;
GRANT SELECT, INSERT ON immunenet.fix_cursors, immunenet.fix_events TO immunenet_api_writer;
GRANT UPDATE (last_sequence) ON immunenet.fix_cursors TO immunenet_api_writer;
GRANT EXECUTE ON FUNCTION immunenet.transition_registry(immunenet.sha256, immunenet.publication_state, uuid, uuid, text, text) TO immunenet_api_writer;
GRANT EXECUTE ON FUNCTION immunenet.consume_approval(uuid, uuid, uuid, text, immunenet.sha256) TO immunenet_api_writer;
GRANT EXECUTE ON FUNCTION immunenet.cancel_job(uuid, uuid, uuid) TO immunenet_api_writer;
SQL
echo "api writer role ready"
fi

if [ -n "${IMMUNENET_WORKER_PASSWORD:-}" ]; then
psql -X -q -v ON_ERROR_STOP=1 -v worker_password="$IMMUNENET_WORKER_PASSWORD" <<'SQL'
SELECT format('CREATE ROLE immunenet_worker LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'immunenet_worker') \gexec
ALTER ROLE immunenet_worker WITH LOGIN PASSWORD :'worker_password';
GRANT USAGE ON SCHEMA immunenet TO immunenet_worker;
GRANT SELECT ON immunenet.jobs TO immunenet_worker;
REVOKE UPDATE ON immunenet.jobs FROM immunenet_worker;
GRANT UPDATE (state, result, available_at, lease_token, lease_until, worker_id, attempt)
  ON immunenet.jobs TO immunenet_worker;
GRANT EXECUTE ON FUNCTION immunenet.claim_job(uuid, uuid, interval) TO immunenet_worker;
GRANT EXECUTE ON FUNCTION immunenet.settle_job(uuid, uuid, uuid, uuid, immunenet.job_state, jsonb, interval) TO immunenet_worker;
SQL
echo "worker role ready"
fi
