# Running the service

[Overview](../README.md) · [Data and API](protocol.md) · [Cloudflare workflow](../.github/workflows/deploy.yml) · [Snapshot workflow](../.github/workflows/archive.yml)

## Local sandbox

Use Node 24 and pnpm 10.28.2. The test suite uses the Node SQLite library and synthetic data. It needs no network, Cloudflare account or live client. The local development server and migration scripts use a pinned Wrangler download.

```sh
pnpm test
pnpm run migrate:local
```

For a local trial, create an ignored `.dev.vars` file with two different random 64-character lowercase hexadecimal strings for `DEVICE_PEPPER` and `REPORT_TOKEN`. Set `COLLECTION_ENABLED="true"` and `START_DAY="YYYY-MM-DD"` using today's UTC date. Use throwaway values and synthetic device tokens only. Never reuse production values. Run `pnpm run dev` and use the local address shown by Wrangler. The binding uses local storage. See [Wrangler local secrets](https://developers.cloudflare.com/workers/configuration/secrets/).

The `--test-scheduled` option exposes Wrangler's local scheduled-event handler. A report only appears for a closed date. The Node suite supplies its own dates and checks UTC boundaries without waiting for a real day. A local run cannot establish Cloudflare capacity or privacy settings.

## Set up an environment

The GitHub Actions workflow deploys Cloudflare Workers with a D1 database and static assets. There is no need to connect Workers Builds separately. Two independent GitHub environments keep secrets and D1 identifiers apart.

| Environment | Worker and D1 name | Use |
| --- | --- | --- |
| `staging` | `antigem-analytics-staging` | Synthetic data, rehearsal and failure testing |
| `production` | `antigem-analytics` | Approved service only |

Use the [repository environments](https://github.com/antigem/analytics/settings/environments). Restrict deployments to `main`. Protect production with a reviewer where supported. Keep automatic deployment and report publication disabled until a manual staging rollout has been reviewed.

### 1. Prepare Cloudflare access

Create an account-scoped Cloudflare API token limited to the target account. Grant the Workers script deployment and D1 database management permissions for these tasks. Configure the workers.dev subdomain in that account. No custom route or DNS changes are required for this configuration. See [Cloudflare's deployment guide](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/).

Set these values on the chosen GitHub environment.

| Name | Kind | Purpose |
| --- | --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | Variable | 32-character Cloudflare account ID |
| `CLOUDFLARE_API_TOKEN` | Secret | Used only by the deployment CLI |
| `D1_DATABASE_ID` | Variable | UUID of this environment's D1 database, after creation |
| `DEVICE_PEPPER` | Secret | Random 32 bytes encoded as 64 lowercase hexadecimal characters. Keep stable and back up securely. |
| `REPORT_TOKEN` | Secret | Independent random 32 bytes encoded the same way. Used only for administrative aggregate reports. |
| `START_DAY` | Variable | First day of actual collection in UTC, formatted YYYY-MM-DD. Keep this value fixed after launch. |
| `COLLECTION_ENABLED` | Variable | Defaults to `false`. Master switch for check-ins and decline intake. |
| `DECLINE_COUNTS_ENABLED` | Variable | Defaults to `false`. The empty decline route requires both switches set to `true` and a valid start date. |
| `HISTORY_MONTHS` | Variable | Completed months of detail to keep in addition to this month, default 3, allowed 2–12 |

Generate the two runtime secrets independently with a password manager or run `openssl rand -hex 32` twice on a trusted machine. Use distinct values for staging and production. Keep secrets out of commits, logs, issues, URLs, public reports, screenshots and client code.

### 2. Create D1 once

From [Actions → Cloudflare](https://github.com/antigem/analytics/actions/workflows/deploy.yml), choose **Run workflow**, select `main`, choose `staging` and select `create`. This calls Wrangler's database creation command. Save the database UUID from its output as the environment variable `D1_DATABASE_ID`. If the database already exists, use its ID and skip creation. Never reuse one database for both environments.

### 3. Deploy with collection closed

Set the runtime secrets and keep `COLLECTION_ENABLED` false. Run the same workflow with `deploy`. It runs checks, builds a temporary configuration from [wrangler.jsonc](../wrangler.jsonc), applies pending migrations, then deploys the Worker and static assets. The template UUID is deliberately inert. The two runtime secrets are passed via Wrangler's [secrets file](https://developers.cloudflare.com/workers/configuration/secrets/) on the runner. The Cloudflare API token stays outside the Worker.

The selected Git commit identifies the deployed source in generated reports. Review the active version and bindings in Cloudflare, including logging, preview URLs, D1 name, Cron trigger and rate-limiter namespace. The dashboard should show an empty state before any closed reports. A disabled intake returns 503.

### 4. Rehearse on staging

Set the intended staging start date, enable collection **only in staging**, and redeploy. Use synthetic requests following the [API contract](protocol.md). Rehearse same-day retries, two concurrent arrivals, country and version changes, deletion, a failed database operation, missing days and the end-of-month transition. Confirm that ordinary dashboard requests use saved reports and that private routes reject unauthorized access.

For a separate decline trial, enable `DECLINE_COUNTS_ENABLED` in staging and redeploy. Send empty synthetic requests to `POST /v1/declined`. Confirm that adding a body or query parameter gives 400, and a valid request gives an empty 204. Check that one month row changes and no device row is created. Rehearse the 20-response threshold and bursts at release time. A shared rate limit can drop requests. Keep the production switch off pending review of the user notice and publication plan.

To query operator reports, populate `REPORT_ORIGIN` and `REPORT_TOKEN` through a trusted environment. The CLI requires an HTTPS origin with no path. The following commands request exact activity, historical reach and the complete monthly decline summary respectively.

```sh
pnpm run report 2026-12-01 2026-12-15
pnpm run report 2026-12-01 2026-12-15 --estimate
pnpm run report --declines
```

The last command returns the lifetime sum and every month with at least one response. It includes the current month and small totals. Choose dates in your own data window for the other commands. Keep private output off public channels. A custom query over expired detail returns HTTP 400. An incomplete sketch interval returns HTTP 422.

### 5. Prepare production independently

Repeat the process with the production environment and a new empty database. Leave collection closed pending the client's privacy and release review. Avoid seeding production with synthetic data. A configuration change takes effect on redeployment.

After an approved release, choose a UTC start date and explicitly enable collection. A repository variable `AUTO_DEPLOY=true` optionally enables subsequent pushes to `main` that change service files to deploy to production. Keep this variable unset for manual deployments only. A manual run can independently deploy staging. Pull requests never receive deployment secrets through the checks workflow.

## Public archive

The public dashboard is served by the Worker origin. Its files, scripts and styles are local. `/v1/summary` is edge-cacheable for 30 minutes, with a five-minute browser cache. Individual reports are cacheable for a day. There are no live per-device queries on the public path.

The hourly job runs at minute 17 UTC. It finalizes at most one missing day and also creates a calendar report on the last day of each month. Rolling windows include the stated UTC date. Check service coverage before activating the archive. A scheduler interruption can delay publication. A collector outage cannot be reconstructed from a later app launch.

A decline is summarized at intake. The normal month-end job copies that month's count into the closed calendar report when at least 20 requests were counted. Otherwise the value is withheld. The dashboard sums only published counts, so a hidden month cannot be recovered by subtraction. The CSV includes the monthly rows shown in the table. No extra cron job, daily tally or later compaction is needed.

1. Enable [immutable releases](https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/establish-provenance-and-integrity/prevent-release-changes) for the repository. Use repository variables `REPORT_ORIGIN` for the HTTPS production origin and `PUBLISH_REPORTS=true` to opt in. The archive workflow has no Cloudflare credentials.
2. The workflow requests yesterday's public document at 03:41 UTC. It reconstructs only permitted public fields and checks group sizes and totals. A month-end release also includes the calendar report. A missing, malformed or unpublished document stops that release.
3. To backfill a missing release, run [Archive public reports](https://github.com/antigem/analytics/actions/workflows/archive.yml) on `main` with the desired closed date. Existing tags are skipped. For a correction publish a separately labeled revision and link the two reports. Never overwrite previously cited numbers.

Do not send private range responses, raw check-ins, register arrays or database access to sponsors. A release attestation demonstrates file provenance. It cannot attest to a human audience.

## Capacity and incidents

Budget from peak active days. A repeat after the first successful check-in still costs a request and a lookup. A routine returning profile changes one device row. Inserts, index updates, report generation and cleanup add writes. Each counted decline uses a Worker request and a D1 upsert, even though at most 12 new monthly rows are needed per year. D1 reads include scanned rows, so public reports are precomputed and the more expensive range queries are restricted.

Track [D1 row counts](https://developers.cloudflare.com/d1/observability/metrics-analytics/), [D1 limits](https://developers.cloudflare.com/d1/platform/limits/), [Workers CPU and requests](https://developers.cloudflare.com/workers/platform/limits/), time since last public report, size of device history and age of the cleanup cursor. In staging measure the real work at 20,000 and 50,000 daily check-ins including a peak after a release. Reserve capacity for deletion and maintenance. A bitmask saves storage but does not remove daily writes. Validate the scheduled job against the runtime CPU limit before launch.

- **Pause just the decline counter** by setting `DECLINE_COUNTS_ENABLED=false` and redeploying. This stops new increments. Existing responses remain eligible for the usual monthly publication. A server switch alone cannot prevent requests from clients already configured to send them.
- **Pause intake** by setting `COLLECTION_ENABLED=false` and redeploying. Device deletion, cleanup and reads remain enabled with working secrets and quota. Report generation pauses. Disable archive publication during an incident. Review any catch-up days for incomplete coverage before republishing.
- **Rollback** using Cloudflare's version history only if the code still understands the current schema. A code rollback does not restore D1 or settings. Review secret bindings and collection flags. Use forward migrations for schema changes.
- **Protect the index** by preserving the pepper. Losing or changing it breaks recognition and deletion through original tokens. Never rotate it like a routine API credential. Stop collection and plan a disclosed reset or migration if compromised. An operator token can be rotated independently by changing the environment secret and redeploying.
- **Minimize access** by leaving request logs disabled. Restrict D1 to operators. Cloudflare still handles network metadata. Rate limits reduce accidental bursts and some abuse, but fabricated clients can submit tokens. Review discontinuities and annotate incomplete periods.
- **Retention** runs independently of intake. If an incident blocks cleanup, resume the hourly pass and monitor its cursor. Treat recovery copies as sensitive and check for deleted records before restoring service. Re-enabling a longer history window cannot recover expired details.
