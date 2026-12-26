# Data contract and privacy

[Overview](../README.md) · [Operations](operations.md) · [Request handling](../src/worker.js) · [Storage](../src/storage.js)

## Intended client behavior

The service is ready for a later client integration. Installing or running the server does not change any AntiGem app. Clients must opt out by default, ask for informed permission on each installation, offer a stop control and support deletion. Reinstalling must never restore consent silently.

After opt-in, send at most one successful check-in per UTC day on actual foreground use. Avoid a background alarm, per-session events, tabs, agents, connected hosts and remote runtimes. Do not backfill missed dates. An offline client can retry during foreground use. Stop and cancel pending sends before a deletion. Wait for in-flight requests to settle before erasing. Do not resume until the user agrees again.

### POST /v1/check-in

Use HTTPS and `Content-Type: application/json`. The maximum body size is 256 bytes. No URL parameters, content encoding, cookies, account headers or client timestamps are needed. The following is a synthetic example only.

```json
{
  "id": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  "version": "2.0.9",
  "platform": "android"
}
```

| Field | Accepted value |
| --- | --- |
| `id` | Exactly 64 lowercase hexadecimal characters. Keep the token private. It also authorizes deletion. |
| `version` | Three numeric release components with an optional numbered `-alpha`, `-beta` or `-rc` suffix, such as `3.0.0-beta.7` |
| `platform` | `android`, `macos`, `linux` or `windows`. These are protocol options. No client ships here. |

The proposed Android token uses a dedicated, versioned AntiGem analytics namespace and a local hash of the scoped Android identifier. The final client must freeze a canonical encoding and scope before rollout. Stable and preview packages may have different scopes. Do not send raw OS identifiers. Never reuse local server keys, installation credentials, Device Link peer IDs, account information, IMEI, serial number or advertising ID. A client must omit the report when no suitable identifier is available. A raw Android ID is too short for the protocol and must never be padded to fit it.

The server accepts an opaque token. It cannot enforce a client's derivation, consent, real use or authenticity. A stable token can link reinstalls under the same signing key and Android user on the same device. Android profile changes, factory resets and signing changes can break that link. See [Android identifier scope](https://developer.android.com/reference/android/provider/Settings.Secure#ANDROID_ID). Treat these records as pseudonymous.

### POST /v1/declined

This optional route is disabled by default. Explain the network request and the public monthly tally **before** the initial choice. If the feature is off, keep a decline local. The app must remain fully usable. No activity consent is required to use the app.

When enabled and disclosed, record an explicit initial decline locally and attempt one empty HTTPS POST. Never read or derive a device ID for this. Use no query string, body, cookies, authorization, referrer, app-specific headers or versioned user agent. Do not follow redirects or retry, including after an ambiguous failure. Dismissal, withdrawal of earlier consent, background work and later launches never trigger a decline request. Accepting needs no separate request.

The Worker rejects nonempty bodies, encoded bodies, URL parameters and requests carrying `Authorization`, `Cookie`, `Origin` or `Referer`. A successful call returns an empty 204. The Worker uses the UTC month of receipt and adds exactly one to the [monthly counter](../migrations/0003_monthly_declines.sql). The database stores only `month` and `count` for this purpose. Monthly rows remain indefinitely, with no individual event, daily history, device lookup or per-response deletion.

Cloudflare handles network metadata for this connection too. This handler skips IP and country extraction entirely. A single constant limiter key allows approximately 120 attempts per minute at each [Cloudflare location](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/). Bursts can result in lost reports. An empty, unauthenticated request can be repeated or fabricated. These counts describe received responses. They cannot measure distinct people, ongoing activity, consent rates or uninstalls.

### POST /v1/forget

Send only the `id` field with the same token. The token is proof of possession. A normal response is identical for an absent or deleted record. Deletion remains available with intake disabled if the database and secrets are available. A later successful check-in can create a new record. Users who clear storage or change identities may lose the ability to reproduce an old token.

This removes the D1 device row and its detailed history. Already issued public aggregates and private daily register summaries are retained. A deletion can therefore affect a later recalculation while an archived report stays unchanged. Cloudflare [Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) can retain older database state for its recovery window. The operator must handle restoration and any deletion requests before returning a restored environment to service.

### Outcomes

| Status | Action |
| --- | --- |
| 204 | Check-in accepted or already counted today, decline counted, or deletion handled. No response body. |
| 400 | Invalid data. Do not retry unchanged. |
| 401 | Missing or invalid operator token. Never distribute that token to clients. |
| 404 / 405 | Unsupported route or method |
| 422 | Estimate range exceeds 366 days or at least one required daily summary is missing |
| 429 | Rate limit. Back off for check-ins and deletion. Never retry a decline. |
| 503 | Paused, unconfigured, over quota or temporary database failure. Leave the app usable. Never present a failed deletion as successful. |

## Stored device data

For check-ins the Worker assigns the UTC day on arrival. It reads the coarse country from Cloudflare's request metadata. `ZZ` means unknown. A VPN or network gateway can change this value. It never needs a location permission. The platform handles the connection, including the IP address. For check-ins and deletion a separate minute-scoped HMAC of the edge-provided IP is used for a rate limit of 120 requests per minute per key per location. Limits are approximate and shared networks can affect them. See [Cloudflare rate limits](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/).

The service stores no IP, user agent, precise time of user activity, contact details, chat or code content, files or credentials in D1. Report issuance timestamps describe the report. Worker invocation logging is disabled in the checked-in configuration. This does not control Cloudflare's own infrastructure processing. Do not add request logging, tracing or analytics scripts to the collector.

The Worker derives a domain-separated HMAC-SHA256 index with a server-only pepper. D1 stores that index, an internal row number, first and last accepted dates, most recent version, country and platform, and a compact history. The identifier remains until deletion so returning devices can be counted consistently. The pepper is separate from the operator token.

History uses one 31-bit activity mask per month. Day one sets the lowest bit. A short list stores the day number, country, version and platform on the first activity of each month and only when an attribute changes afterward. The first accepted report on a day wins, even after a same-day update. Routine duplicate requests cause no write. Conditional writes protect against concurrent retries.

By default, detailed range queries cover the current UTC month and three previous months. Expired months become ineligible at the boundary. The next check-in drops them. An hourly maintenance pass also examines up to 1,000 device rows, including inactive profiles, and removes expired details in batches. Physical removal can lag, especially during outages. The first and latest observations survive the sweep. See [schema](../migrations/0001_telemetry.sql).

## Private reports

Use `Authorization: Bearer <REPORT_TOKEN>` only from a trusted operator environment. For range and estimate requests send the inclusive UTC dates in a JSON body such as `{"from":"2026-12-01","to":"2026-12-15"}`. Avoid entering secrets in shell history. There is no route for listing devices. Individual groups can be small in private reports. Do not share these responses with sponsors.

- `POST /v1/declines/summary` takes an empty body and returns `total` and `months`. Each entry has `month`, `count` and `provisional`. Only months that received a response have rows. The current month is provisional. This total includes all recorded responses, including counts below the public threshold. An absent month cannot distinguish a pause or outage from no reports.
- `POST /v1/range` returns exact distinct counts for accepted records still retained in the detailed window. Today's figures are provisional. A device appears in one country, version and platform per range based on its last active day in that range. The largest 100 release labels are kept separately. A private operator can calculate returning reach as active minus first seen.
- `POST /v1/estimate` estimates distinct active profiles for 1 to 366 closed days, including older months, only when every daily summary exists. It cannot recover old arbitrary country or version slices. The result includes `approximate: true` and `estimatedActive`. Do not present an estimate as a measured count.

Each private sketch uses 4,096 HyperLogLog registers. For each UTC day, the Worker converts the smallest fixed-length hexadecimal suffix prefix in each digest bucket to a leading-zero rank. Only the ranks are retained in the sketch. The range query takes the maximum rank in each bucket across days. It applies the usual harmonic estimator with linear counting for a small audience. Treat sketches as sensitive aggregates and never publish the registers. See [sketch source](../src/sketch.js).

## Public reports

| Endpoint | Contents |
| --- | --- |
| `GET /v1/summary` | Latest closed day, up to 90 daily points, 36 completed calendar summaries and `publishedDeclines`. The empty state has `latest: null`. |
| `GET /v1/reports/YYYY-MM-DD` | One closed date with daily, weekly, trailing 30-day, first-seen and known-device counts. Breakdowns refer to the trailing window. |
| `GET /v1/reports/YYYY-MM` | Distinct profiles, breakdowns and the separate `declineResponses` count for the completed calendar month. `partial` marks a launch after the first. |

The monthly document includes `declineResponses` only as a separate aggregate. A missing count or one below 20 appears as `null`. Earlier reports may omit the field. Daily documents, rolling reach, new devices and country, version and platform groups exclude declines. The dashboard sums only publishable monthly response counts across all archived months, including those older than the 36 shown. It returns `publishedDeclines: null` until at least one count is public. Never add these responses to participating devices. A person can decline on multiple installations or later join the active group.

The last reported country, platform and version in each period get one count apiece. The lists are independent. Public access has no user-defined filters or intersections. Groups under 20 and groups outside the first 12 labels are combined. If the remainder is smaller than 20, one additional group is merged. Totals below 20 and first-seen counts with small complements are withheld as `null`. These controls reduce disclosure but do not guarantee anonymity across overlapping reports.

The hourly job publishes at most one missed date per run. It normally closes yesterday shortly after midnight UTC. Month-end reports use calendar boundaries. Neither reach nor country counts should be added across dates. Reports describe successful check-ins, including any effects of pauses, fraud, consent changes or network loss. Verify coverage before citing a period. A public report cannot prove advertising impressions.
