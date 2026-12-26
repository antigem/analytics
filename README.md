# AntiGem analytics

An optional audience measurement service for [AntiGem](https://github.com/antigem/antigem). The Cloudflare Worker accepts one foreground check-in per participating device profile per UTC day, stores compact history in D1 and publishes aggregate reports for users and prospective sponsors.

**Source only.** There is no app integration in this repository. Check-ins and the separate decline counter default to off. The dashboard shows an empty state until the first completed reporting day. A successful deployment alone does not enable check-ins.

[Data contract and privacy](docs/protocol.md) · [Setup and operations](docs/operations.md) · [Worker](src/worker.js) · [Database](migrations) · [Dashboard](public) · [Report archive](https://github.com/antigem/analytics/releases)

## Why this exists

Downloads include retries and upgrades. An active device can stay on one version for months. We want to understand release adoption, changing audience size and approximate country distribution without collecting how people use their development tools. Hosting the small collector ourselves lets us limit its inputs, inspect changes and publish the counting rules.

A daily check-in has three fields. A keyed device pseudonym allows counting across releases. It also links recent days of use, so we treat it as private. The client must explain this and get permission first. Anyone considering a sponsorship sees the same aggregate data as everyone else.

The public dashboard also shows how often people reported declining telemetry. An optional empty request increments a monthly counter without creating a device record. The app must explain this before the choice. There is no extra request for acceptance.

## What the numbers mean

| Metric | Definition |
| --- | --- |
| Daily active | Device profiles reporting on one closed UTC day |
| Weekly and 30-day active | Distinct profiles during the trailing 7 or 30 days, clipped to launch |
| Monthly active | Distinct profiles in a closed calendar month |
| First seen | Profiles whose first accepted report was in the period |
| Devices seen | Profiles still on file by the report date, including inactive ones |
| Country, version and platform | Last accepted observation inside the selected period |
| Reported telemetry declines | Empty decline requests received in a closed UTC month. Only months with at least 20 responses contribute to the published total. |
| Historical reach estimate | Approximate distinct profiles in a custom range of closed days, available privately |

**Only participating devices contribute to activity figures.** Someone can decline repeatedly or opt in later, and we cannot tell whether they still use AntiGem. Never add decline responses to active devices or use these figures to calculate an acceptance rate.

Daily unique counts cannot be added to obtain monthly reach. A report counts self-reported device profiles. It cannot establish the number of humans, currently installed copies, uninstalls or sponsor impressions. Deletion, offline use, opt-outs, fraudulent check-ins and outages affect coverage.

Small published cells are combined or withheld. The public dashboard offers recent trends, completed months, versions, platform and country breakdowns, CSV export and a printable view. It uses local assets and makes no third-party analytics requests.

## Source map

| Component | Responsibility |
| --- | --- |
| [worker.js](src/worker.js) | Input limits, authentication, network country, rate limits, public and private routes |
| [storage.js](src/storage.js) | Device index, deduplication, monthly masks, deletion and cleanup |
| [declines.js](src/declines.js) | Monthly counter and private summary, independent of device records |
| [reports.js](src/reports.js) | Date attribution, group thresholds, closed reports and dashboard feed |
| [sketch.js](src/sketch.js) | Small daily HyperLogLog summaries for long-range estimates |
| [Service tests](test/service.test.mjs) | Node's SQLite adapter exercises real migrations and counting queries with synthetic fixtures |
| [Workflows](.github/workflows) | Checks, environment-specific provisioning and deployment, opt-in GitHub report releases |

## Local development

Use Node.js 24 and pnpm 10.28.2. There are no runtime packages to install. The `cf` script downloads a pinned Wrangler CLI on demand. The local database lives under `.wrangler`. Use synthetic tokens and dates only.

```sh
pnpm test
pnpm run migrate:local
pnpm run dev
```

The [operations guide](docs/operations.md) explains local secrets, the first report, deployment and pausing. Never commit a Cloudflare token, device pepper, report token, local database or individual check-in.

## Verification and limits

Public source lets a reader review the counting method. Each archived document includes the deployment commit supplied by the release workflow. GitHub release attestations help detect changes to published files. These measures do not certify that every request came from a real installation or that the live service was independently audited.

Please report data issues without posting tokens, addresses, raw samples or device records. For a security issue, contact the maintainer through the [AntiGem security policy](https://github.com/antigem/antigem/security/policy).

## License

[GNU GPL version 3](LICENSE).
