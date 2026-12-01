# status-page

A self-hosted uptime and status monitoring service. Point it at your URLs, and
it checks them on a schedule, tracks uptime and latency, opens/resolves
incidents automatically, and serves a public, live-updating status page.

**Non-AI by design** — a focused full-stack TypeScript web app. Deployed on
Google Cloud Run, with Postgres + Drizzle, server-side session auth, SSE live
updates, Prometheus metrics, and Terraform-managed GCP infrastructure.

## Features

- **Monitors** — name, URL, expected status, check interval, timeout. Full CRUD.
- **Scheduled checks** — Cloud Scheduler POSTs to `/api/internal/run-checks`
  every minute; the app picks up due monitors and records HTTP status + latency.
- **Automatic incidents** — a pure state machine opens an incident on
  `up -> down` and resolves it on `down -> up`, with a cause and duration.
- **Public status page** — `/status/:slug` shows current status, 7/30/90-day
  uptime, average latency, and incident history, updated live over Server-Sent
  Events (SSE).
- **Auth** — email/password with `bcrypt` hashing, server-side sessions that
  rotate on login, and escalating throttling on both login and sign-up
  (hashed token in Postgres, `httpOnly` + `SameSite=Lax` cookie).
- **Observability** — structured JSON logs (pino), `/api/healthz`, `/api/readyz`,
  and a `/api/metrics` Prometheus endpoint exposing check counters, latency,
  incident transitions, auth failures and runs skipped for overrunning.
- **Deploy** — Docker + Cloud Run, Terraform for GCP resources, keyless CI via
  Workload Identity Federation.

## Architecture

```
                     ┌──────────────────────────────────────────┐
  Cloud Scheduler ──▶│  POST /api/internal/run-checks           │
  (every minute)     │    └─ runCheck()  →  recordCheck()       │
                     │         └─ transition state machine      │
                     │         └─ publish SSE event             │
                     └──────────────┬───────────────────────────┘
                                    │
                          ┌─────────▼─────────┐        ┌───────────────┐
                          │  Postgres (Drizzle)│◀──────▶│  Neon / Cloud │
                          │  users sessions     │        │  SQL          │
                          │  monitors checks    │        └───────────────┘
                          │  incidents          │
                          └─────────▲─────────┘
                                    │
  Browser ───────────────▶  Next.js 16 (App Router)
   dashboard + status page   ├─ REST API (auth, monitors, status)
                             ├─ SSE /api/status/:slug/events
                             └─ /api/healthz /api/readyz /api/metrics
```

## Stack

TypeScript · Next.js 16 (App Router) · React 19 · Tailwind CSS 4 ·
Drizzle ORM + Postgres (postgres.js driver) · Zod · bcryptjs · pino ·
Vitest · Playwright · Docker · Cloud Run · Cloud Scheduler · Terraform.

## Local development

```bash
# 1. Postgres (Docker)
docker run -d --name sp-pg -e POSTGRES_PASSWORD=postgres \
  -e POSTGRES_DB=statuspage -p 5432:5432 postgres:16

# 2. Env
cp .env.example .env.local
#    set DATABASE_URL=postgresql://postgres:postgres@localhost:5432/statuspage

# 3. Migrations + install
npm install
npm run db:generate   # generate SQL from src/db/schema.ts (commit the result)
npm run db:migrate    # apply migrations to the local DB

# 4. Run
npm run dev           # http://localhost:3000
```

## Tests

```bash
npm test              # Vitest: unit tests, no database or network needed
npm run e2e           # Playwright: signup -> create monitor -> status page
npm run verify        # lint + typecheck + test
```

The unit suite covers the parts that are easy to break silently: password
verification cost (including the decoy that keeps a missing account as slow as
a wrong password), session token shape, lockout escalation, the origin and
content-type guards, the proxy's redirect rules, the check runner's body cap and
deadline, and the due/concurrency scheduling helpers. Anything that needs a real
request or a real row — session rotation, throttling, ownership — was verified
against Postgres and a running server.

## Deploying

One-time setup (Terraform, from `terraform/`):

```bash
cd terraform
cp terraform.tfvars.example terraform.tfvars   # fill in project_id + secrets
terraform init
terraform apply                                # AR, secrets, SAs, IAM, WIF
terraform output run_service_account           # -> GCP_RUN_SA secret
terraform output deploy_service_account        # -> GCP_SA secret
terraform output wif_provider                  # -> WIF_PROVIDER secret
```

Then configure these GitHub Actions secrets and push to `main`:

- `GCP_PROJECT`, `GCP_REGION` (e.g. `us-central1`)
- `GCP_RUN_SA`, `GCP_SA`, `WIF_PROVIDER` (from the `terraform output` above)
- `GCP_DB_CONNECTION` (`PROJECT:REGION:INSTANCE`), `GCP_DB_USER`, `GCP_DB_NAME`
- `CHECK_RUNNER_SECRET` (must match the Terraform value)

The `Deploy` workflow builds/pushes the image and runs `gcloud run deploy`,
then creates/updates the Cloud Scheduler job.

> **`METRICS_TOKEN` is required in production.** `/api/metrics` returns 503 until
> it is set, rather than serving monitor-labelled series to anonymous callers.
> Add it to Secret Manager, pass it with `--set-secrets`, and send it from the
> scraper as `Authorization: Bearer …` (or `X-Metrics-Token`). The alternative —
> an unset variable quietly leaving the endpoint public on an
> `--allow-unauthenticated` service — is the failure this is designed to avoid.

## Environment variables

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Postgres connection string (local dev / Neon — TCP mode) |
| `DATABASE_SOCKET` | Unix socket path for the Cloud Run → Cloud SQL connector (socket mode) |
| `DATABASE_USER` / `DATABASE_PASSWORD` / `DATABASE_NAME` | Credentials for socket mode |
| `AUTH_SECRET` | HMAC key for the throttling counters (see below) |
| `CHECK_RUNNER_SECRET` | Shared secret guarding `/api/internal/run-checks` |
| `METRICS_TOKEN` | Bearer token for `/api/metrics`. **Required in production** |
| `MONITOR_ALLOW_PRIVATE` | `true`/`1` to allow monitoring loopback/private targets (local only) |
| `APP_URL` | Public app URL (used for links) |

## Design notes

- **Single instance.** The SSE status feed uses in-process pub/sub, which is only
  correct with one replica — the deployment pins `min-instances=1,
  max-instances=1`. For horizontal scale, swap the `src/lib/sse.ts` in-memory
  hub for Redis Pub/Sub.
- **The check runner dials with `node:http`, not `fetch`.** That is the only way
  to pass a guarded DNS `lookup` into the connect path, which is what closes the
  DNS-rebinding window; `fetch` resolves in its own machinery. Each check also
  has a wall-clock deadline *and* a 64 KiB body cap, because an idle timeout
  alone lets a target that trickles bytes hold a socket open forever.
- **Checks run in a bounded pool, not one at a time.** Sequentially, fifty
  monitors at a 10s timeout exceed the one-minute interval, so every scheduled
  invocation found the previous one still running and skipped — permanently.
  The in-process single-flight guard is correct only because the deployment pins
  `max-instances=1`; scaling out would need a database lease.
- **Throttling counters are keyed, not stored raw.** `auth_attempts.key` is an
  HMAC of the email or address, keyed with `AUTH_SECRET` (`src/lib/rate-limit/`).
  That is what the secret is actually for — the table never holds a plaintext
  email or IP. Escalation runs 30s → 60s → 120s → 300s → 900s and is only reset
  by a successful login.
- **Auth pages are gated on a real session.** The proxy only knows whether a
  cookie was sent, so it redirects anonymous visitors away from protected pages
  and nothing else. Deciding *validity* in the proxy, where the database is
  unreachable, is what produced a redirect loop for a revoked session.
- **Secrets never baked into the image.** The Dockerfile uses build-time
  placeholders; real values are injected by Cloud Run at runtime.
