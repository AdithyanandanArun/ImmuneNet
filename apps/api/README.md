# ImmuneNet registry API

Apply the [database migrations](../../infra/db/README.md) and provision a login role for the read API. Grant that role access to the public views.

```sql
GRANT USAGE ON SCHEMA immunenet TO immunenet_registry_reader;
GRANT SELECT ON immunenet.registry_public_versions,
  immunenet.registry_public_evidence, immunenet.registry_public_changes
  TO immunenet_registry_reader;
```

Set `IMMUNENET_DATABASE_URL` to the reader's connection URL and run `npm run start -w @immunenet/api`. The default listener is `127.0.0.1:4100`. Set `IMMUNENET_API_HOST` and `IMMUNENET_API_PORT` to use a different address.

| Endpoint | Behavior |
| --- | --- |
| `GET /healthz` | Checks that PostgreSQL and the registry schema are ready |
| `GET /api/v1/vaccines` | Returns published versions, with search, family, minimum qualification level, version, and cursor filters |
| `GET /api/v1/versions/:digest` | Returns a manifest, qualification level, and public evidence summaries. A revoked version returns HTTP 410 |
| `GET /api/v1/changes` | Returns ordered publication and revocation records after the given cursor |

Version detail responses include an ETag for the current representation. The response body includes the canonical manifest digest for local verification.

To exercise the API against a **disposable empty registry** with both migrations applied, start the API with the restricted reader login. Then run the smoke script using the disposable database owner's connection URL and [the queued-abort qualification output](../../fixtures/cases/p-queue-241-queued-abort/README.md#cli-qualification-through-the-independent-target).

```sh
node apps/api/test/registry-smoke.ts .immunenet/runs/queue-qualification.json
```

The smoke publishes the verified fixture, checks public evidence filtering, and runs signed CLI sync in two disposable Git repositories. It verifies that a revocation removes both cached manifests and flags both pinned digests. Append `--keep-published` to leave the fixture published for local marketplace testing.
