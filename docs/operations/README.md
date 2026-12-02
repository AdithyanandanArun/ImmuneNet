# ImmuneNet operations (local Compose stack)

This runbook covers the Compose stack in `infra/compose/`: PostgreSQL with pgvector, a one-shot migrator, the registry API, and the marketplace. It runs locally on `127.0.0.1` only. The stack has no worker yet, and no metrics endpoint.

Every command below was run against the stack in this worktree on Docker Engine 29.10.1 (rootless, confirmed by `docker info`) with Compose v5.8.1. The commands run from the repository root.

## Prerequisites

- Rootless Docker with BuildKit. Builds use `build.network: host` so package installs can resolve DNS.
- Free host ports `4100` and `4200` on `127.0.0.1` (or set the host port variables below). Port `5432` is not published.
- The images are pinned by digest: `node:24.23.0-bookworm-slim` (same digest as `packages/runner/Dockerfile`) and `pgvector/pgvector` (same digest as `infra/db/README.md`).

## Configuration

```sh
cp infra/compose/.env.example infra/compose/.env
chmod 600 infra/compose/.env
# Fill POSTGRES_PASSWORD and IMMUNENET_READER_PASSWORD, e.g.:
openssl rand -hex 24
```

`infra/compose/.env` is git-ignored by the root `.gitignore` and excluded from the image build context. Do not commit it or paste its contents into tickets or logs. Use hex values for `IMMUNENET_READER_PASSWORD`, because it is embedded in the API connection URL.

Compose reads these keys from the env file:

| Key | Required | Purpose |
| --- | --- | --- |
| `POSTGRES_PASSWORD` | yes | Password for `immunenet_owner`, the database owner used by migrations and backups |
| `IMMUNENET_READER_PASSWORD` | yes | Password for `immunenet_registry_reader`, the API's least-privilege login |
| `IMMUNENET_API_HOST_PORT` | no (default `4100`) | Host port on `127.0.0.1` for the API |
| `IMMUNENET_MARKETPLACE_HOST_PORT` | no (default `4200`) | Host port on `127.0.0.1` for the marketplace |

## Bring-up

```sh
docker compose -f infra/compose/compose.yaml --env-file infra/compose/.env config > /dev/null
docker compose -f infra/compose/compose.yaml --env-file infra/compose/.env up -d --build --wait --wait-timeout 300
```

The first `config` command renders the file and fails if a required key is missing. `up --wait` returns when `postgres`, `api`, and `marketplace` are healthy. The `migrate` service is one-shot and shows `exited (0)`, which counts as success.

Observed output of the successful `up` (abridged):

```
Container immunenet-postgres-1 Healthy
Container immunenet-migrate-1 Exited
Container immunenet-api-1 Healthy
Container immunenet-marketplace-1 Healthy
```

## Health

```sh
docker compose -f infra/compose/compose.yaml --env-file infra/compose/.env ps -a
curl -sS -i http://127.0.0.1:4100/healthz     # 200, body {"ready":true}
curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:4200/   # 200
```

`/healthz` returns `503` with `NOT_READY` when the registry view or the `vector` extension is missing (from `apps/api/src/registry.ts`; this failure path was not exercised). PostgreSQL itself is checked by `pg_isready` inside its container. PostgreSQL has no host port, so the check is only available through Compose:

```sh
docker compose -f infra/compose/compose.yaml --env-file infra/compose/.env exec -T postgres \
  sh -c 'pg_isready -h 127.0.0.1 -p 5432 -U immunenet_owner -d immunenet'
```

## Migrations

`migrate` runs on every `up`, before the API starts. It applies each `infra/db/NNN_*.sql` file at most once, in filename order, and records the file in `public.immunenet_schema_migrations`. It then sets the `immunenet_registry_reader` password from `IMMUNENET_READER_PASSWORD` and grants `SELECT` on the three public registry views only. Re-running is safe.

First run (observed):

```
migrate-1 | apply 001_initial.sql
migrate-1 | apply 002_public_registry.sql
migrate-1 | migrations applied in this run: 2
migrate-1 | registry reader role ready
```

Re-run (observed): both files print `skip ... (already applied)`, and the role line still prints.

Each SQL file runs with `ON_ERROR_STOP=1`, and each file manages its own transaction. The file and its tracking row are applied in two steps, so a crash between them leaves the file applied but unrecorded. The next run then re-applies it, and `CREATE SCHEMA immunenet` in `001_initial.sql` fails, which stops the migrator without changing the database. Recovery is to insert the missing row into `public.immunenet_schema_migrations` by hand. This was not exercised.

Check the reader's scope (observed):

```
reader view ok, changes rows: 0          # SELECT on immunenet.registry_public_changes
base table denied: permission denied for table vaccines
```

## Backup and restore

Backups use `pg_dump --format=custom --no-owner` through `docker compose exec`. The password comes from the container's environment, so it never appears on the host command line.

```sh
infra/compose/backup.sh /tmp/immunenet-check.dump
# Default location: infra/compose/backups/immunenet-<UTC timestamp>.dump (git-ignored, mode 0600)
```

Observed: `backup written: /tmp/compose-ops-backup-1.dump (68000 bytes)`. A dump contains registry data, so keep it outside git and treat it as sensitive.

Restore is destructive and requires `--yes`:

```sh
infra/compose/restore.sh /tmp/immunenet-check.dump        # refuses, exit 2
infra/compose/restore.sh /tmp/immunenet-check.dump --yes
```

`restore.sh` validates the archive with `pg_restore --list`, stops `api`, `marketplace`, and `marketplace-edge`, runs `pg_restore --clean --if-exists --no-owner --single-transaction --exit-on-error`, then starts the stopped services again with `up -d --wait`. The restore needs the reader role that `migrate` creates, because the dump keeps its `GRANT` statements. Run `up` before restoring into a new volume.

Marker test (observed): a row was inserted before the backup, a second row after it, and the restore was run.

```
--- state before restore:
compose-marker-after
compose-marker-before
--- restore complete from: /tmp/compose-ops-backup-1.dump
--- state after restore:
compose-marker-before
```

The reader still reads `registry_public_changes` after the restore, and the API returned `200` on `/healthz` and `/` afterwards.

## Resource limits

| Service | CPU | Memory | Root filesystem | Notes |
| --- | --- | --- | --- | --- |
| `postgres` | 2 | 1 GiB | read-only, `/tmp` and `/var/run/postgresql` on tmpfs, data in volume `pgdata` | runs as `999:999` |
| `api` | 0.5 | 256 MiB | read-only, `/tmp` on tmpfs | runs as `node` |
| `marketplace` | 0.5 | 256 MiB | read-only, `/tmp` on tmpfs | runs as `node` |
| `marketplace-edge` | 0.1 | 64 MiB | read-only, `/tmp` on tmpfs | shares the marketplace network namespace |
| `migrate` | 0.5 | 256 MiB | read-only, `/tmp` on tmpfs | runs as `postgres`, exits after migrating |

Every service has `cap_drop: ALL`, `no-new-privileges`, and `init: true`. Inspection of the running containers confirmed `ReadonlyRootfs=true`, `CapDrop=[ALL]`, the `no-new-privileges` option, and the memory and CPU values above. A write to `/app` inside the API container fails with `Read-only file system`. `postgres` has no host port binding.

## Missing-key behavior

Compose fails before any container starts. Observed with `POSTGRES_PASSWORD` empty:

```
error while interpolating services.migrate.environment.PGPASSWORD: required variable POSTGRES_PASSWORD is missing a value: Set POSTGRES_PASSWORD in infra/compose/.env (see .env.example)
error while interpolating services.postgres.environment.POSTGRES_PASSWORD: required variable POSTGRES_PASSWORD is missing a value: Set POSTGRES_PASSWORD in infra/compose/.env (see .env.example)
```

Exit status was `1`. The same happens when the key is absent from the file.

## Redaction

- `docker compose ... config` prints the resolved secrets. Redact `PASSWORD` and `IMMUNENET_DATABASE_URL` values before sharing the output.
- Compose passes the secrets as container environment variables, so `docker inspect` shows them to anyone with Docker access on this host. A Docker secret or a file mounted from the host would avoid that; the current setup does not use one.
- API errors return a correlation ID and a fixed message, not the database error. Server-side logs print `Registry request failed (<id>)` without the query text.
- Backup and restore print only paths and byte counts, not data.

## Teardown

```sh
docker compose -f infra/compose/compose.yaml --env-file infra/compose/.env down        # keeps pgdata
docker compose -f infra/compose/compose.yaml --env-file infra/compose/.env down -v     # deletes pgdata
```

`down -v` deletes the `immunenet_pgdata` volume. Take a backup first if the data matters. Observed: `down -v` removed the containers, networks, and the volume.

## Known gaps

- `apps/marketplace` hard-codes `127.0.0.1` for its listener, so a published port cannot reach it from inside a container. The `marketplace-edge` sidecar works around this by sharing the marketplace network namespace and forwarding `0.0.0.0:4200` to the loopback listener on `4201`. Remove the sidecar once the marketplace accepts a host setting.
- There is no `worker` service. The Compose file keeps a commented `worker` profile placeholder. It has no command because `apps/worker` does not define one yet.
- There are no metrics or log shipping.
- The GitHub workflow in `.github/workflows/immunenet-check.example.yml` has not run on GitHub. Its YAML parses, and `immunenet check` rejects the placeholder lock in `infra/examples/immunenet.lock.example.json` with exit `3`, as it should.
- TLS and authentication are not configured. The API and marketplace are reachable only through loopback on the host.
