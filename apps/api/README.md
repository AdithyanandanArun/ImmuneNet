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

## Versioned API

Write routes require `Authorization: Bearer <token>` and `Idempotency-Key`. Tokens are provisioned by an operator as SHA-256 hashes in `immunenet.api_tokens`, with a user, organization, and explicit scopes. Authenticated organization reads require the `read` scope. Public registry routes remain public. Write routes are off unless `IMMUNENET_API_WRITES=1`; without it every POST returns 503 `WRITES_DISABLED` and no signing key is needed. With writes enabled, `IMMUNENET_REGISTRY_SIGNING_KEY_FILE` must name an Ed25519 PEM private key, and startup fails when it is absent or invalid. The writer also needs a database role that can write the registry tables; the Compose stack connects as the read-only registry reader and therefore runs read-only.

| Route | Scope | Behavior |
| --- | --- | --- |
| `POST /api/v1/versions` | `registry:write` | Validates a manifest and creates a draft, or returns the existing digest |
| `POST /api/v1/approvals` | `registry:approve` | Creates a short lived approval for a member and exact target digest; publish requires a different requester |
| `POST /api/v1/versions/:digest/transitions` | `registry:write` | Requires `If-Match: "sha256:…"`; submits `{ "to": "pending_review", "reason": "…" }` or a transition with `approvalId` |
| `POST /api/v1/jobs` | `jobs:write` | Enqueues `{ "kind": "check", "payload": {…} }` |
| `GET /api/v1/jobs?cursor=:uuid` | `read` | Lists organization jobs with a next cursor |
| `GET /api/v1/jobs/:id` | `read` | Returns one organization job |
| `GET /api/v1/jobs/:id/events` | `read` | Returns redacted state and audit events |
| `POST /api/v1/jobs/:id/cancel` | `jobs:write` | Cancels an active job through `cancel_job` |
| `GET /api/v1/repositories`, `/api/v1/repositories/:id` | `read` | Lists repositories or returns the latest snapshot, subscriptions and findings |
| `GET /api/v1/runs/:id`, `/api/v1/patches/:findingId` | `read` | Returns run or repair detail. When a finding has multiple patches, pass `?digest=sha256:…`. |

An idempotency key is bound to the authenticated actor, organization, endpoint, `If-Match` value, and canonical request body. Replaying the same request returns the original response. Reusing the key with different request details returns `409 IDEMPOTENCY_CONFLICT`. Keys recorded by the earlier body-only implementation also return 409 after an upgrade. Check the original operation's state before using a fresh key. Error responses contain a code and a message.

```sh
curl -X POST http://127.0.0.1:4100/api/v1/versions \
  -H 'Authorization: Bearer YOUR_TOKEN' \
  -H 'Idempotency-Key: submit-example-1' \
  -H 'Content-Type: application/json' \
  --data-binary '{"manifest": { ... }}'

curl -X POST http://127.0.0.1:4100/api/v1/versions/sha256:YOUR_DIGEST/transitions \
  -H 'Authorization: Bearer YOUR_TOKEN' \
  -H 'Idempotency-Key: review-example-1' \
  -H 'If-Match: "sha256:YOUR_DIGEST"' \
  -H 'Content-Type: application/json' \
  --data '{"to":"pending_review","reason":"Ready for qualification review"}'
```

To exercise the API against a **disposable empty registry** with both migrations applied, start the API with the restricted reader login. Then run the smoke script using the disposable database owner's connection URL and [the queued-abort qualification output](../../fixtures/cases/p-queue-241-queued-abort/README.md#cli-qualification-through-the-independent-target).

```sh
node apps/api/test/registry-smoke.ts .immunenet/runs/queue-qualification.json
```

The smoke publishes the verified fixture, checks public evidence filtering, and runs signed CLI sync in two disposable Git repositories. It verifies that a revocation removes both cached manifests and flags both pinned digests. Append `--keep-published` to leave the fixture published for local marketplace testing.
