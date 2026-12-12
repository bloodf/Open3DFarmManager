# Integration API

The OpenFarm Integration API lets an application observe printers and inventory
and request actions under grants approved by a farm owner. The authoritative
contract is [`api/openapi-v1.yaml`](api/openapi-v1.yaml), published unchanged
as JSON at `/api/integrations/v1/openapi.json`. Use that document for exact
request and response schemas, scopes and error codes. This guide gives the
operational flow; the contract wins if the two disagree.

## Register an application and grant access

A farm owner registers an app in the pt-BR **Integrações** page. The client ID and secret are returned once; copy the secret immediately because it is never stored in recoverable form or shown again. Store it in a secret manager, never in browser code, source control or logs.

Owners can grant one or more scopes across a farm or limit them to a printer assignment, and can require owner approval for actions. Removing a grant immediately removes that access and invalidates tokens covering it. Only an active farm owner can use these session-authenticated management routes:

- `GET /api/farms/{farmId}/integrations/apps` lists apps and active printer assignments.
- `POST /api/farms/{farmId}/integrations/apps` registers an app and returns its client secret once.
- `DELETE /api/farms/{farmId}/integrations/apps/{appId}` revokes an app and all of its credentials and grants.
- `DELETE /api/farms/{farmId}/integrations/credentials/{credentialId}` revokes one app credential.
- `GET` and `POST /api/farms/{farmId}/integrations/apps/{appId}/grants` list or grant scopes.
- `DELETE /api/farms/{farmId}/integrations/grants/{grantId}` removes a grant.

### Scopes

| Scope                 | Grants                                                                       |
| --------------------- | ---------------------------------------------------------------------------- |
| `printers:read`       | Read printers, their status, readiness and qualified capabilities.           |
| `files:read`          | List files stored on printers.                                               |
| `inventory:read`      | Read Spoolman inventory snapshots and the resin ledger (lots, vats, usage).  |
| `jobs:read`           | Read job history and API-submitted jobs.                                     |
| `jobs:start`          | Submit print jobs.                                                           |
| `control:basic`       | Pause, resume and cancel.                                                    |
| `control:extended`    | Temperatures, fans, lights, speed, homing, filament and macros; list macros. |
| `events:subscribe`    | Manage webhook subscriptions and receive events.                             |
| `jobs:write`          | Start a library replay on a granted printer.                                 |
| `library:read`        | Read library files and the storage mode.                                     |
| `library:write`       | Upload library files and set the storage mode.                               |
| `environment:read`    | Read enclosure and room environment and power measurements.                  |
| `plates:confirm`      | Confirm that a printer's build plate is clear.                               |
| `alerts:write`        | Acknowledge or silence alerts on granted printers.                           |
| `camera:view`         | Open the camera view for a granted printer.                                  |
| `inventory:write`     | Register and withdraw physical spools.                                       |
| `environment:control` | Control drying programs, smart plugs and extraction.                         |
| `alerts:manage`       | Change alert rules and configure or test notification channels.              |
| `control:emergency`   | Emergency stop. The API cannot recover the printer afterwards.               |

Each scope in the table authorizes the operations listed above.
`environment:control` is used by the environment control endpoints below.
Commands that reach a printer travel as issuer-signed envelopes that the
Connector enforces and may refuse with a reason.

Revocations are audited and take effect on the next API request. Revoking an app
also makes its webhook subscriptions ineligible for delivery, including events
already waiting in the outbox.

The OpenAPI document below describes the separate client-facing API. Sandbox apps can be granted sandbox farms only; they cannot be attached to a non-sandbox farm.

Library storage, retention and replay are available through the routes described
below. See [PRINT-LIBRARY.md](PRINT-LIBRARY.md) for their storage model.

## Authenticate

Exchange the client credentials at `POST /api/integrations/v1/oauth/token`
using OAuth 2.0 client credentials. HTTP Basic (`client_secret_basic`) and
form-body (`client_secret_post`) are supported; do not send both. The response
includes `access_token`, `token_type` and `expires_in`. Cache the token only
until its reported expiry and send it as `Authorization: Bearer <token>`.
Session cookies are not accepted. A changed or revoked grant invalidates its
tokens. The token endpoint returns OAuth errors; other API errors use RFC 9457
`application/problem+json` and a stable `code`.

```sh
curl -u "$CLIENT_ID:$CLIENT_SECRET" \
  -H 'Content-Type: application/x-www-form-urlencoded' \
  --data-urlencode 'grant_type=client_credentials' \
  --data-urlencode 'scope=printers:read inventory:read' \
  "$OPENFARM_URL/api/integrations/v1/oauth/token"
```

## Observed telemetry and health

`GET /telemetry/{printerId}` requires `printers:read` on the assignment. It returns
at most 500 observed samples over a window of at most seven days (`since` is
inclusive and `until` exclusive, in Unix milliseconds). The default window is
one day and default limit is 100. `truncated` signals that more observations
exist; `until` is the end of the returned window. When timestamps tie at
the limit, reduce the window and do not treat truncation as a complete export. State intervals use `gap` for
offline or observations older than two minutes. Metrics include explicit units;
missing values remain unknown. Moonraker can report layers, elapsed time,
tool targets and chamber readings when the configured objects provide them.
A Connector-reported run energy reading is expressed in Wh, including a
reported zero. No current Moonraker collector reports run energy. Raw payloads and local
camera URLs are never returned. The `events` array contains up to 500 observed
state transitions with timestamps and states; `eventsTruncated` signals that
additional transitions were omitted.

`GET /health/{printerId}` requires the same grant and reports heartbeat freshness,
assignment connection state and degraded reasons. `assignmentObservedAt` is
the last successful printer observation. After two minutes, an expired
heartbeat or a connected assignment without a successful observation is
reported as unknown.
Both endpoints are read-only.

### Camera view

`GET /camera/{printerId}` requires `camera:view` on the assignment and a
fresh Connector heartbeat advertising its camera. The result's relative
`url` opens on the OpenFarm origin and expires after two minutes. The
viewer needs an authenticated OpenFarm account in that farm and a browser
approved for direct WebRTC. Revoking the grant prevents link redemption.
The Connector offers one camera per WebRTC session, so it advertises its
first configured camera for this link. The stream and its credentials
stay on the existing Connector camera path.

### Alert lifecycle

`GET /alerts/{printerId}` requires `printers:read`. It lists up to 500
occurrences for the assignment, with open alerts first. Each occurrence has
its own ID and an observed `openedAt`. An observed recovery sets
`resolvedAt`. The latest 500 resolved occurrences per assignment are
retained. Tracking begins with observations accepted after this update.
Use `needsAttention` to filter the inbox. Resolution, acknowledgement or
an active silence removes the occurrence from that inbox.

`POST /alerts/{printerId}/{alertId}` requires `alerts:write` on the
assignment. Send `{"action":"acknowledge"}` or
`{"action":"silence","until":<Unix milliseconds>}`. Acknowledgement keeps
the first acknowledgement timestamp. A silence can last up to seven days
and can be extended. These actions affect the inbox and issue no printer
commands. An occurrence that has resolved returns `404` on update.

### Farm alert rules and notification channels

Use `GET /alert-rules/{farmId}` with a farm-wide `printers:read` grant to read
the farm's rule settings. Rules default to enabled. Send
`PATCH /alert-rules/{farmId}/{kind}` with `{"enabled":false}` to save an
override for the farm.

Use `PUT /notification-channels/{farmId}` with an HTTPS `url` and a
`secret` of 32 to 256 characters to configure or replace an app's webhook
channel for the farm. OpenFarm seals the URL and secret and omits both from
responses. Channels belong to the farm and the app that configured them.
These endpoints manage settings and send test notifications. Live event
subscriptions use the separate webhook subscription API.

Rule and channel changes and channel tests require a farm-wide
`alerts:manage` grant from a current farm owner that does not require
interactive approval. Outside the farm-wide grant, the API returns `404`.
A grant whose owner lost the required role is denied with `403`.

Send an empty `POST /notification-channels/{farmId}/test` to attempt one
signed `farm.notification.test` event to a public destination. The result reports `delivered` when
the receiver returned 2xx, `failed` when an outbound attempt failed, or
`not-run` when target validation prevented an attempt. The `attempted`
boolean distinguishes those cases. A channel that has never been configured
returns `404`. The test does not retry or follow redirects.

## Read printers, state and inventory

Use `GET /printers` with `printers:read`; follow the opaque `nextCursor` as
`cursor` until it is `null`. `GET /printers/{printerId}/status` returns the
latest observed projection. Its `state` can be `unknown`, and optional readings
may be absent: do not infer readiness from missing data. `GET /inventory`
requires `inventory:read` and returns the Spoolman snapshot, including its
`stale` and `observedAt` fields. A snapshot may be stale and its spools list may
be a bounded subset of `total`. The Connector's Spoolman setup, active spool
sources, usage calculation and read-only behaviour are described in
[SPOOLMAN-INTEGRATION.md](SPOOLMAN-INTEGRATION.md).

### Observed spool page

`GET /inventory/spools` requires a farm-wide `inventory:read` grant. It
accepts `farmId`, `limit` (1–100), and an opaque `cursor`, returning `data`
and `nextCursor`. Each item includes the Connector, observation time, stale
and partial flags, and one spool summary. This pages the latest bounded
Connector observations; a partial snapshot omits spools, and a changing
snapshot can change page membership between requests. IDs are scoped to the
Connector's Spoolman service and may be absent in older observations.

### Spool snapshot identity

New Connector observations include `spoolId` for each spool. The ID belongs
to that Connector's configured Spoolman service, not to the display name;
older observations may omit it. The existing snapshot response retains its
original contract; compare the number of entries with `total` to identify a
bounded snapshot. The spool page labels each observation with `partial`.

### Spool finder and run usage

`GET /inventory/spools/search` and `GET /inventory/spools/usage` require a
farm-wide `inventory:read` grant and the spool usage database runtime.
Both accept `farmId` and `limit` (1–100, default 50).

Search reads the full OpenFarm spool library. Optional filters are `color`
(six hex digits, with an optional URL-encoded `#`), `material` (case
insensitive), `availability` (`any`, `stored`, or `loaded`), and
`minRemainingGrams`. Archived spools are excluded. Matches are ordered
by Euclidean RGB distance, then farm and spool ID. Colour filtering
excludes unknown colours and a weight threshold excludes unknown weights.
A missing location is `null`. The response includes `assessedAt` (Unix
milliseconds) and each active slot's `assignedAt` timestamp. Loaded
state reflects the library's assignment ledger at query time.

Usage accepts the numeric `id` from the history endpoint `GET /jobs`
as `jobId`, plus the optional `cursor` returned in `nextCursor`. Each
record includes the library spool ID, the source, grams and `observedAt`
(Unix milliseconds, the run end for telemetry and entry time otherwise).
Corrections retain the original `usageId` and observation time, replace
the grams and set `corrected`. Re-fetch the run to reconcile corrections
and upsert by `(farmId, usageId)` to avoid replaying stock movements.
Unattributed consumption has no spool ledger record.

Join finder results and usage records by `(farmId, spoolId)`. Connector
observations share that ID space when the Connector reads the farm's
OpenFarm Spoolman-compatible library. External Spoolman IDs belong to
their own service and can overlap with library IDs.

### Physical spool registration and withdrawal

All three routes require a `farmId` query parameter and a farm-wide grant.
Use `POST /inventory/spools/physical?farmId=…` with `inventory:write` and a
JSON body containing an existing library `filamentId`, a bin `location`,
and optional `initialWeightGrams`. Each successful registration creates a
distinct spool, even when the filament and location match. Use its
`(farmId, spoolId)` in the finder and in subsequent requests. The ID also
appears in Connector observations when the Connector reads that farm's
OpenFarm library.

Use `GET /inventory/spools/physical/{spoolId}?farmId=…` with
`inventory:read` to find its current location. Open `label.href` on the
same OpenFarm origin in a signed-in browser with farm access to print
the exact spool's QR label. A null location means the location is unknown.
`binLight.status` is `unsupported` because OpenFarm has no qualified bin-light
capability.

Use `POST /inventory/spools/physical/{spoolId}/withdraw?farmId=…` with
`inventory:write`. Send the non-null `location` as `expectedLocation`,
and the `version` from the same lookup or registration. A successful
withdrawal clears that spool's location and returns `withdrawn`. A request
for a spool with no current location returns `already-unlocated` without
a write, including when replayed after a successful withdrawal. If the
spool is still located and the location or version differs, the API
returns `409 spool-location-changed`. Fetch the spool again to decide
whether to start a new withdrawal. An old request stays harmless even
if the spool later returns to the original bin.

To exercise two identical registrations and concurrent withdrawal against a
disposable local PostgreSQL sandbox, run
`OPENFARM_TEST_PHYSICAL_PG=1 npx vitest run tests/unit/integration-spool-physical`.

A `GET /printers` item may carry a read-only `specs` object with what the
Connector or printer profile reported: `buildVolumeMm` (`x`, `y`, `z` in mm),
`nozzles` (`[{ diameterMm }]`, one per tool), `spoolSlots` (integer) and
`multicolor` (boolean; `true` when more than one tool or spool slot is
reported, `false` only for exactly one of each). Unknown members are omitted,
and `specs` is absent when nothing is known; values are never defaulted per
model.

## Printer readiness and qualified capabilities

`GET /printers/readiness` with `printers:read` returns one page of readiness
summaries for granted printers. Each item reports `paired` (OpenFarm has an
assignment), `eligible` (Shop may treat the printer as ready to observe or, when
the operation allows it, control), `observedAt` (the last observation, or null),
`degradedReason` and `setupPath`. `setupPath` is an owner-facing path on this
OpenFarm server, such as `/impressoras/{printerKey}?farm={farmId}`. Open it in
OpenFarm to finish pairing or repair the printer. It is not a printer address
and it accepts no commands.

`eligible` is true only when the printer is paired, the latest observation is
present and not degraded, and the qualified operation is `supported-control` or
`monitoring-only`.

`GET /printers/{printerId}/capabilities` returns that operation and the catalog
evidence revision that justified it. Machine specs stay on `GET /printers` and
are not repeated here. `operation` is one of:

- `supported-control` — pause, resume and cancel are hardware-qualified for the reported firmware.
- `monitoring-only` — telemetry is hardware-qualified and control is not. Shop can observe the printer and must not start or control a job.
- `unknown-firmware` — the model matches a hardware-qualified catalog entry, but the reported firmware is absent or is not one of the recorded qualification versions.
- `temporarily-unavailable` — the catalog entry has hardware evidence, and the latest observation is degraded. Wait for a newer observation. Do not resend an uncertain command.
- `unqualified` — no hardware evidence covers this printer. Documented, simulated and unverified catalog rows do not enable operations.

Degradation is considered only after hardware evidence exists, so an unqualified
model stays `unqualified` while it is offline. Firmware is checked after
degradation. `catalogId` is the compatibility catalog entry, or null when
nothing matched. `evidenceRevision` is the SHA-256 of that entry's capability
grades, hardware-report paths, sources and, when the same brand and model are in
the fleet catalog, its evidence grades. It changes when that evidence changes.
It does not cover build volume or other machine specs.

`degradedReason` is `offline`, `reconnecting`, `error`, `stale`,
`unknown-state` or `client-certificate-missing`, and null when the latest observation is not
degraded. A printer outside the grant answers `404 not-found`.

Recorded firmware versions used for `monitoring-only` are the hardware reports
for the Sovol SV06 (`Moonraker v0.11.0-4-gb559b9a`), the Snapmaker U1
(`Moonraker 2.0.0`) and the Anycubic Kobra X (`2.0.2.8`). A simulator build is
not one of those versions.

Other read operations include printer files (`files:read`), macros
(`control:extended`), job history (`jobs:read`) and individual job/action
status. File and macro listing are answered live by the Connector and may be
unavailable even when the printer list and status projection are readable.

## Printer operational availability

`GET /printers/{printerId}/mode` requires `printers:read` and returns
`mode`, its pt-BR `label`, and the current `version`. A new assignment starts
in `in-service` with a null version. Availability is an OpenFarm setting for
fleet planning. It preserves observed print state, including unknown state.
Job dispatch and printer controls keep their existing safety checks.

`POST /printers/mode` requires a covering `control:extended` grant for each
target. Submit 1–50 distinct printer IDs in `targets` with an
`expectedVersion` for each printer. Use `action: "set"` and
`mode: "maintenance"` or `mode: "in-service"`. Use `expectedVersion: null`
only before the first change. Use `action: "restore"` with the version returned
by a successful set by the same app. The restore applies only while that version
is current and produces a new version.

The batch returns `applied`, `denied` or `unsupported` per target in request
order. Missing and out-of-grant targets both return `denied` with `not-found`
in a mixed batch. A batch with no covered targets returns HTTP 404. Approvals
are not available for this operation. An unavailable observation is denied.
The driver must advertise print-start capability in a fresh, hardware-qualified
observation. A missing capability or unqualified firmware yields
`unsupported`. The capability is used only to qualify the availability setting.
There are no printer commands or automatic retries. After an uncertain HTTP
response, read the current version before deciding whether another change is
needed.

## Resin and environment reads

Both are read-only. Switching, pairing and safety controls stay in OpenFarm and
are never reachable through these routes.

### Resin lots, vats and usage

`GET /resin/lots`, `GET /resin/vats` and `GET /resin/usage` require
`inventory:read`. They read the farm resin ledger: a farm-wide grant covers
every printer of the farm, a printer grant only its printer. Printers without
ledger entries are not listed. Pagination is by printer (`limit` counts printers;
follow `nextCursor`).

- Every quantity carries `source` and `observedAt`. `manual` is an operator
  record; `measured` is what the Connector reported. `observedAt` is when that
  ledger entry was recorded or reported.
- Unknown stays unknown: a bottle or vat without a recorded amount has
  `quantity: null` and `quantityState: "unknown"`. It is never `0`.
- The ledger has no lot register: `lotRef` is the label given to the bottle.
  The current vat (`current: true`) is the newest vat change; a reading taken
  before that vat's latest change is not applied to it.
- `/resin/usage` returns observed `readings` (newest first, at most 50 per
  printer) and `runs` (the last 20 finished runs). The ledger never ties a
  reading to a run, so each run has `consumption: { "state": "unknown" }`.
  Consumption is not estimated and never derived from a filament slot; compare
  measured readings and their `observedAt` yourself.

### Environment measurements

`GET /environment/measurements` requires `environment:read`, with the same
grant scoping and pagination as printers. Each printer lists `temperature`,
`humidity`, `air` and `power` measurements. A measurement is:

- `known`: `value`, `unit` and `lastObservedAt`.
- `unknown`: `reason` (`never-observed`, `offline` or `stale`) and, when
  something was seen before, `lastObservedAt`. A reading older than 60 seconds
  is `stale` and its old value is not returned.
- `unsupported`: the device does not report this measurement.

Today the Connector reports only the chamber fan speed (`air`, percent) to the
farm; `temperature`, `humidity` and `power` are `unsupported` until it observes
chamber/enclosure sensors and Moonraker sensors or power devices. Each printer
carries its `printerId`, `farmId`, `printerKey`, `displayName` and `location`,
so a storage warning can link to the responsible farm device.

### Environment controls

`GET /environment/controls` (`environment:read` or `environment:control`, same
grant scoping and pagination as measurements) lists, per printer, the
`drying`, `plug` and `extraction` controls. Each control has:

- `readiness`: `ready`, `not-ready` (`offline`, `never-observed` or
  `printer-error`), `stale` (no observation in the last 60 seconds) or
  `unsupported` (`no-qualified-capability`).
- `observed`: the Connector's last observation as an environment measurement
  (extraction is the chamber fan, `air`; plugs report `power`).
- `actions`: what this app may request now; empty without
  `environment:control` on the printer or without a qualified capability.
- `managementUrl`: the OpenFarm printer page. Safety interlocks, plug setup and
  credential enrollment stay in OpenFarm.

Extraction is qualified when the Connector advertises `set_fan` and reports a
chamber fan. Smart plugs and drying programs have no qualified Connector
capability yet and always report `unsupported`.

`POST /environment/controls/{printerId}/actions` (`environment:control`, with
`Idempotency-Key`) takes `{"control":"extraction","action":"set","args":{"percent":60}}`,
`{"control":"plug","action":"on"|"off","args":{"device":"…"}}` or
`{"control":"drying","action":"start","args":{"targetCelsius":55,"durationMinutes":240}}`
/ `"stop"`. A printer outside the grants is 404. An unsupported control, or a
grant that requires owner approval, is 422 `unsupported` with `managementUrl`;
a stale observation is 409 `device-stale` and an offline, never-observed or
failed printer 409 `device-not-ready`. None of these sends anything. Otherwise
the server issues one `environment:control` envelope and delivers it once.
The Connector checks the signed scope and grant, refuses smart plugs and drying
as `unsupported`, refuses on an unknown state (`not-ready`), never turns
extraction off during a print (`printer-busy`,
`extraction-interlock-print-active`) and never switches a plug during one.

`GET /environment/controls/{printerId}/actions/{actionId}` returns the action
with `status` (from Connector results only) and `outcome`: `pending`,
`accepted`, `refused` or `unsupported` (with `refusal.code` and `detail`),
`failed`, `not-delivered` or `unknown`. Nothing is retried automatically; an
uncertain delivery stays `queued` or becomes `outcome-unknown`. Until the
environment-control action storage is configured on a server, a qualified
request answers 503 `service-unavailable` and sends nothing.

## Start and track a job

Before submitting, fetch printer status and decide from current state whether
the operation is appropriate.

Every new submission requires an explicit operator Start action and
`bedEmptyConfirmed: true` (a real boolean) after the operator checks that the
bed is empty. This applies to HTTPS files, library replays and jobs held for
approval. Missing or false confirmation returns HTTP 400 with
`BED_NOT_CONFIRMED_EMPTY` at `/bedEmptyConfirmed`; other types return
`INVALID_BED_EMPTY_CONFIRMED`. No job, placement, replay audit or envelope is
created without confirmation. Older clients must update; clients must never
infer or automatically fill this field. Read-only APIs and legacy stored jobs
remain available. AMS and toolhead mapping are parsed optional input, but production execution is
unsupported. Well-formed `amsMapping` or `toolheadMap` submissions return HTTP
422 `unsupported` with `JOB_MAPPING_UNSUPPORTED` after authorization, for both
file and library jobs, held or immediate. No job, replay audit, placement or
envelope is created. Omit mapping fields only when no assignment is needed;
clients must not silently discard requested assignments.

Confirmation is stored as immutable evidence on each new job. Approving a hold
is not a new bed-empty confirmation: an older held job without recorded evidence
cannot be released. Approval returns HTTP 409 `bed-not-confirmed-empty` and leaves
that job held so it can still be read or rejected. Submit a new explicitly
confirmed job instead. This applies to URL jobs and library replays, including
replays whose signed envelope carries an action. Unrelated held actions keep
their existing approval behavior. Migration 0137 adds a nullable column without
a historical backfill or default; apply it through the normal authorized migration
process before using this storage code. Its rollback is blocked to retain safety
evidence and enforcement.

Submit `POST /printers/{printerId}/jobs` with `jobs:start` and a unique
`Idempotency-Key`. The JSON body contains an HTTPS `fileUrl`, lowercase SHA-256,
exact `sizeBytes` and `displayName`. The Connector fetches the file, verifies
its digest and size, then uploads and starts it. The server does not host the
file. A grant may hold the job for operator approval. Track it with the
returned job ID at `GET /jobs/{jobId}`; status can be `held`, `queued`,
`delivered`, `refused`, `started`, a final result, or `outcome-unknown`.

A library replay uses the same endpoint with `libraryVersionId` (and an
optional `plate`) instead of a URL. The grant needs `jobs:start` and
`jobs:write`. `GET /library` and `GET /library/{itemId}` (`library:read`)
return the farm's storage mode. `POST /library` stores the file in that mode,
and `PATCH /library/settings` (`library:write`) changes it. Server mode needs
the server's library directory and Connector mode needs the Connector online;
an upload that cannot keep the bytes answers 503 `service-unavailable`. An
upload that finds the farm's library busy answers the same 503 with
`library-busy`; send it again.
An upload may carry an optional `clientReference`: any JSON string of at most
2048 UTF-8 bytes, the empty string included, without NUL or unpaired
surrogates. Anything else, including `null`, a non-string or a body that is not
valid UTF-8, answers 400 `invalid-request` before any bytes are stored. The
reference is opaque: it is kept and returned exactly as sent, never trimmed,
normalized, parsed or fetched, and it grants no access, job or print authority.
It belongs to the calling app, the farm and the resolved version, and is
returned as `clientReference` on that app's version objects only (`version` of
the upload, `latest` of `GET /library` and `GET /library/{itemId}`, and the
entries of `GET /library/{itemId}/versions`); it is omitted when the app has
none, and other apps never see it. The app's first reference for a version
wins: a repeated upload of the same content returns the original reference
unchanged, an upload without one keeps it, and a version uploaded without one
can receive one later. Attaching a reference creates no version and no event,
and content deduplication ignores it. A server whose library storage cannot
keep references answers 503 `service-unavailable` for an upload that names one,
before storing any bytes.
Uploading the same bytes again restores a missing file, including one that
retention removed. Uploads count against the library quota; one that does not
fit answers 413 `payload-too-large` with `quota-exceeded`. In Connector mode a
farm with several Connectors copies the file to the target printer's Connector
when the replay is submitted: both Connectors must be online for the first copy
(otherwise 503), and a full target answers 422 with `quota-exceeded`. The
Connector prints the stored file and refuses a printer the file does not fit.
Operator approval of a held replay sends the same `start_library_print` command,
and rejects the job if its library version was removed meanwhile.

### Library version thumbnails

`GET /library/versions/{versionId}/thumbnail` is an additive v1 route. It
needs `library:read` on a farm-wide grant for the version's farm, like
`GET /library/{itemId}`; `library:write` alone answers 403 and a printer-only
grant answers 404. It returns the PNG or JPEG thumbnail stored with the
version, as the original bytes with its exact `Content-Type`
(`image/png` or `image/jpeg`, at most 256 KiB). Other image types are never
served.

| Status | When                                                                                   |
| ------ | -------------------------------------------------------------------------------------- |
| 200    | Thumbnail bytes.                                                                       |
| 304    | `If-None-Match` matches the `ETag` (exact tag, a list containing it, or `*`). No body. |
| 400    | `invalid-request`: the version ID is not a UUID, or a query string is present.         |
| 401    | `invalid-token`.                                                                       |
| 403    | `insufficient-scope`: the token lacks `library:read`.                                  |
| 404    | `not-found`: unknown, other-farm, deleted, or no valid stored thumbnail.               |
| 503    | `service-unavailable`: library storage is unavailable.                                 |

The token and grant are checked before any image metadata, `ETag` or `304`,
including for `If-None-Match: *`. The `ETag` is the quoted SHA-256 of the
version's immutable file (its `sha256`), not a hash of the image. Responses
carry `Cache-Control: private, no-cache`, `Vary: Authorization` and
`X-Content-Type-Options: nosniff`, so every reuse revalidates and a revoked
grant stops a cached copy.

The thumbnail comes from stored version metadata in both storage modes; no
file, Connector or printer is contacted. A non-deleted version keeps its
thumbnail after retention purges its file, while a replay of that version is
still refused. `POST /library` stores the thumbnail embedded in a new G-code
or 3MF upload. Versions stored earlier are not rewritten and answer 404. The
JSON shapes of `GET /library`, `GET /library/{itemId}` and `POST /library`
are unchanged and never include thumbnail data.

### Library item metadata

`GET /library/{itemId}/metadata` (`library:read`) and
`PATCH /library/{itemId}/metadata` (`library:write`) are additive v1 routes
for the item's mutable title, tags and notes, the same fields the farm
library's item editor changes. Both need a farm-wide grant for the item's
farm. Responses are `Cache-Control: no-store` and carry exactly:

```json
{
  "id": "…",
  "farmId": "…",
  "title": "Bracket",
  "tags": ["PLA"],
  "notes": "Brim on",
  "metadataRevision": 3
}
```

A change sends `expectedMetadataRevision` from the last read and at least one
of `title`, `tags` and `notes`; omitted fields are kept. The rules match the
item editor: the title is trimmed to 1-200 characters, tags are trimmed with
empty and exact duplicate tags removed (at most 32, each at most 64
characters), notes are at most 2000 characters, and control or surrogate
characters are refused in the title and tags. The body is JSON of at most
32 KiB.

| Status | When                                                                                                       |
| ------ | ---------------------------------------------------------------------------------------------------------- |
| 200    | Current metadata (`GET`), or the metadata after the change (`PATCH`).                                      |
| 400    | `invalid-request`: item ID not a UUID, query string, unknown field, no field to change, or a limit broken. |
| 401    | `invalid-token`.                                                                                           |
| 403    | `insufficient-scope`: the token lacks the route's scope.                                                   |
| 404    | `not-found`: unknown, archived or other-farm item, or a printer-only grant. Existence is not revealed.     |
| 409    | `metadata-revision-stale` (`PATCH`): the revision changed. Nothing was changed; read the item again.       |
| 413    | `payload-too-large` (`PATCH`): body over 32 KiB.                                                           |
| 415    | `unsupported-media-type` (`PATCH`): not `application/json`.                                                |
| 503    | `service-unavailable`: library storage, or the change's audit entry, could not be stored.                  |

Each change increments `metadataRevision` by one and stores an app audit entry
(`library.changed` on the item, with the prior and new revision and the
changed field names, never the notes) in the same transaction; without the
audit entry nothing changes. The compare-and-set revision replaces an
`Idempotency-Key`. A change is never retried automatically: after a lost
response, read the item again and decide whether to send a new change.
Versions, hashes, sizes and extracted file metadata never change, and no file
or Connector is read, in either storage mode.

### Library item versions

`GET /library/{itemId}/versions` (`library:read`) is an additive v1 route
that lists an item's immutable versions. It needs a farm-wide grant for the
item's farm, checked before any version is read. Each entry has exactly the
`LibraryVersion` shape of `latest`; raw file metadata, thumbnails, file
locations, Connector IDs and file bytes are never included.

```json
{
  "data": [
    {
      "id": "…",
      "itemId": "…",
      "versionNumber": 3,
      "sha256": "…",
      "sizeBytes": 128,
      "storageLocation": "server",
      "originalName": "bracket.gcode",
      "kind": "gcode",
      "plateCount": 1,
      "createdAt": 1767225600000
    }
  ],
  "nextCursor": "…"
}
```

Versions are ordered by `versionNumber` descending, with `id` descending
breaking ties. Deleted versions are not listed. `limit` is 1-100 (default 50)
and `cursor` is the previous page's `nextCursor`; no other query parameter is
accepted and each may appear once. `nextCursor` is `null` on the last page,
and a page past the last version has an empty `data`. Pages are keyset
pages: a version uploaded while paging appears only when the list is read
from the start again and never repeats an earlier row, and a version deleted
while paging is skipped. A cursor is bound to its item, and its version
number must be 1-2147483647 (the stored integer range); any other cursor
answers 400.

| Status | When                                                                                                                                     |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 200    | One page of versions, possibly empty.                                                                                                    |
| 400    | `invalid-request`: item ID not a UUID, unknown or repeated query parameter, bad `limit`, or a malformed cursor or one from another item. |
| 401    | `invalid-token`.                                                                                                                         |
| 403    | `insufficient-scope`: the token lacks `library:read`.                                                                                    |
| 404    | `not-found`: unknown, archived or other-farm item, or a printer-only grant. Existence is not revealed.                                   |
| 503    | `service-unavailable`: library storage is unavailable.                                                                                   |

The list reads version metadata only, in both storage modes; no file,
Connector or printer is contacted. A listed version's file may already have
been purged by retention, so a listing never promises the file is still
available: a replay of such a version is still refused. Item metadata changes
do not change versions.

### Delete a library version

`DELETE /library/items/{itemId}/versions/{versionId}` (`library:write`) is an additive v1
route that soft-deletes one version. It needs a farm-wide grant for the
version's farm and takes no query and no body. Both path IDs must be UUIDs.
The version must belong to the item in the URL; the soft-delete transaction
binds both that item and the authorized farm. Only the deletion mark changes,
with an app audit entry (`library.changed` on the version, `operation`
`version.deleted`) in the same transaction. No file, Connector copy, print or
printer command is touched; the farm's retention purges the file after its
retention window and keeps files that unresolved jobs still use.

A version is in use while an integration print job that names it is held
(until rejected or expired), or submitted without its original job envelope,
or with that envelope pending, sending, sent, delivered, started or
`outcome-unknown`. A `failed` envelope whose detail is `outcome-unknown`, and
any other or future state, also keep it. Only a known final state of the
original job envelope (`completed`, `cancelled`, `refused`, `rejected`,
`expired` or a known `failed`) releases a job; acknowledgements of actions such
as cancel do not. Every matching job must be released.

| Status | When                                                                                                      |
| ------ | --------------------------------------------------------------------------------------------------------- |
| 204    | The version is marked deleted. Empty body, `Cache-Control: no-store`.                                     |
| 400    | `invalid-request`: item or version ID not a UUID, or a query string.                                      |
| 401    | `invalid-token`.                                                                                          |
| 403    | `insufficient-scope`: the token lacks `library:write`.                                                    |
| 404    | `not-found`: wrong item, unknown, already deleted or other-farm version, or a printer-only grant.         |
| 409    | `library-version-in-use`: an unresolved print job uses the version. Nothing changed; retry after it ends. |
| 429    | `rate-limited`.                                                                                           |
| 503    | `service-unavailable`: library storage, or the deletion's audit entry, could not be stored.               |

Example, using the item and version IDs returned by the library API:

```sh
curl --cacert "$CA" -X DELETE -H "Authorization: Bearer $TOKEN" \
  "$API/library/items/$ITEM_ID/versions/$VERSION_ID"
```

### Resin artifacts

`GET /library?farmId=…` publishes `resinArtifactFormats`. Each entry
contains an extension, a printer family, exact compatible profile IDs,
and the vendor source for the `spec-derived` declaration. Profile IDs
refer to models in the [resin catalog](fullfarmmanager/catalog-resin.md).

| Family           | Extensions     | Compatible profiles                                                         |
| ---------------- | -------------- | --------------------------------------------------------------------------- |
| Elegoo SDCP      | `.ctb`, `.goo` | `elegoo:saturn-4-ultra`, `elegoo:saturn-4-ultra-16k`, `elegoo:mars-5-ultra` |
| Anycubic Photon  | `.pm7m`        | `anycubic:photon-mono-m7-max`                                               |
| Anycubic Photon  | `.pp1m`        | `anycubic:photon-p1-max`                                                    |
| Anycubic Photon  | `.pwsz`        | `anycubic:photon-mono-m7-pro`                                               |
| Formlabs PreForm | `.form`        | `formlabs:form-4`, `formlabs:form-4l`                                       |

Upload with `name`, `contentBase64`, `farmId` and the exact
`resinProfile` from the catalog. The upload checks the extension and
declared profile and stores a `resin` version with one plate and a SHA-256.
A mismatched declaration returns 422 with a reason in `errors`. Catalog
compatibility is model-specific. The qualified Connector driver validates
the actual vendor file and firmware compatibility before starting it.

Replay by `libraryVersionId` with plate 1 or omit `plate` to select it.
Another plate returns 422 with `plate-mismatch`. The signed command carries
the immutable version ID, digest, filename, profile and plate. Operator
approval uses that same command. The Connector checks for an explicit
artifact-dispatch capability for the assigned printer before any file
transfer to the printer. When the Connector receives the command and
lacks that capability, the receipt shows `status: refused`,
`refusal.code: unsupported` and
`refusal.detail: resin-artifact-dispatch-unavailable`. The receipt retains
the version ID, digest, profile and plate alongside the result. Connector
mode requires the target Connector to have the retained bytes. A successful resin dispatch reports `completed` once the driver confirms
the start. This is the dispatch result. An uncertain start is never retried
automatically.

### Plate checks at dispatch

Read `GET /jobs/{jobId}/eligibility?printerId={printerId}` for an advisory
eligibility decision and its reasons. Use
`GET /jobs/{jobId}/plate?printerId={printerId}` for the plate observation alone.
Both reads accept `jobs:read` or `jobs:start` and require the job's assigned
printer. For Moonraker, the Connector combines live printer state with its
collection journal. The plate state is `awaiting-collection`,
`operator-confirmed`, or `unknown`. An available attempt ID identifies the
journal entry. Eligibility requires a pending job, an idle printer and a
confirmed plate. For a stopped Moonraker printer with no collection history,
the read reports `unknown` with attempt ID `0`. An operator can inspect and
clear the bed, then acknowledge that initial attempt before the first API
start.

For a signed start, the Connector checks its local collection journal before
staging the file and again at the printer send boundary. A start refused with
`wrong-state` may include `awaiting-collection` when a completed run still
requires plate clearance, or `plate-state-uncertain` when the Connector cannot
establish clearance from its journal. Resolve the plate state locally before
submitting another start.

### Acknowledge plate clearance or control a job run

Send `POST /jobs/{jobId}/actions` with an `Idempotency-Key` and JSON.
The job must belong to the calling integration, and the grant must cover its
assigned printer. A grant that requires operator approval holds the action.

- For plate clearance, use `plates:confirm` and send
  `{"action":"confirm_collection","args":{"attempt":"<attemptId>"}}` after an
  operator clears the bed. Take the attempt ID from the plate read for the
  assigned printer. The Connector records the acknowledgement while the
  printer is stopped. Confirming the current collected attempt again is safe.
  An older attempt cannot release a newer hold. The refusal details are
  `plate-attempt-mismatch` and `plate-state-uncertain`.
- For job control, use `control:basic` and send `pause`, `resume`, or `cancel`
  with `"args":{}`. The Farm binds the command to that job's original start
  envelope. The Moonraker Connector checks the active run immediately before
  dispatch and reports `already-ended` for a stopped printer or
  `run-mismatch` when it cannot verify that the active run is the expected one.

Follow the response's `Location` to read the action result. Reuse the same
idempotency key and request to retrieve the existing action, including after
a lost response. An `outcome-unknown` requires reconciliation before making
another request. The service never automatically retries an uncertain write.

## Request actions

`POST /printers/{printerId}/actions` also requires an `Idempotency-Key`.
`pause`, `resume` and `cancel` require `control:basic`; `emergency_stop` requires
`control:emergency`; other supported actions require `control:extended`. Send the action and its `args` as specified by the
OpenAPI schema (use `{}` for actions without arguments), then track the result
with `GET /actions/{actionId}`. The printer must advertise the action. Check
printer state immediately before each command and account for the possibility
that it changes between the check and delivery.

Never automatically retry an uncertain command. Reuse the same idempotency key
and identical body only when intentionally retrying a request whose outcome is
known to be safe; changed bodies with a reused key receive
`idempotency-key-reused`.

### Emergency stop

`emergency_stop` has its own scope, `control:emergency`. `control:extended` does
not include it, and grants made before this scope existed do not receive it: the
owner must make a new grant that names it. `GET /printers` lists
`emergency_stop` in a printer's `controls` only when the access token holds
`control:emergency` for that printer.

The command stops the printer immediately. **The API cannot recover the
printer.** `firmware_restart` is never an API action, so after an emergency stop
someone must act at the printer or send the firmware restart from the OpenFarm
browser.

Deploy order: apply the database migration and deploy the server first, then the
Connectors. A new Connector refuses an `emergency_stop` envelope from an older
server, which signs it as `control:extended`, so it fails closed. An older
Connector does not know the new scope and does not execute an `emergency_stop`
from a newer server; the action does not complete, so upgrade the Connector
before relying on it.

## Handle errors and Connector refusals

For API errors, branch on the problem `code`, not its human-readable `title` or
`detail`. `401 invalid-token` means obtain a valid token; `403 insufficient-scope`
means the owner must grant the required scope. Out-of-grant resources return
`404 not-found` to avoid disclosing their existence. `429` includes
`Retry-After`; honor it. Authenticated responses include `RateLimit-Limit`,
`RateLimit-Remaining` and `RateLimit-Reset` for the bucket used. Read and write
limits are separate, per app, and can change; follow these headers rather than
hard-coding budgets.

The Connector is the final safety authority and can refuse a signed command.
Job or action responses carry a `refusal.code` when status is `refused`. Current
codes are `printer-busy`, `not-ready`, `wrong-state`, `checksum-mismatch`,
`grant-revoked`, `expired` and `unsupported`. Treat every refusal, including an
unknown future code, as a refusal; do not work around it or automatically
resubmit. Surface the reason and check printer state before taking any further
action. `outcome-unknown` means delivery or execution could not be confirmed;
the system did not retry it. Reconcile against current printer state and job
history before deciding what to do.

## Webhooks

Create a subscription with `POST /webhooks` (`events:subscribe`), then keep the
returned `signingSecret` private; it is shown only once. Verify the exact raw
request bytes before parsing JSON. The signature is HMAC-SHA256 over the UTF-8
bytes of `<OpenFarm-Timestamp>.<raw-body>`, encoded as lowercase hex in
`OpenFarm-Signature: v1=<hex>`. Compare signatures in constant time, enforce a
reasonable timestamp age, and use `OpenFarm-Event-Id` for deduplication. During
secret rotation the header may contain multiple signatures; accept if any
`v1=` signature verifies. Respond successfully only after accepting the event
for processing. Treat event payloads as extensible and ignore unknown fields
and event types.

```ts
import { createHmac, timingSafeEqual } from 'node:crypto'

export function verifyWebhook(
  rawBody: Buffer,
  timestamp: string,
  signatureHeader: string,
  secret: string,
): boolean {
  if (!/^\d{1,16}$/.test(timestamp)) return false
  const timestampValue = Number(timestamp)
  const timestampMs =
    timestampValue < 100_000_000_000 ? timestampValue * 1000 : timestampValue
  if (
    !Number.isSafeInteger(timestampMs) ||
    Math.abs(Date.now() - timestampMs) > 5 * 60 * 1000
  )
    return false
  const expected = createHmac('sha256', secret)
    .update(`${timestamp}.`)
    .update(rawBody)
    .digest()
  return signatureHeader.split(',').some((item) => {
    const match = /^\s*v1=([0-9a-f]{64})\s*$/.exec(item)
    if (!match) return false
    const candidate = Buffer.from(match[1]!, 'hex')
    return (
      candidate.length === expected.length &&
      timingSafeEqual(candidate, expected)
    )
  })
}
```

### `library.version.created`

The existing `library.version.created` event (`LibraryVersionCreatedEvent`) is
captured durably by migration `0133`. When `POST /library` inserts a new
library version, the same database transaction queues one event per eligible
subscription in the webhook outbox, all sharing one event `id`. `data` carries
only `farmId`, `itemId`, `versionId`, `storageMode` and `sha256`, plus
`clientReference` when the subscription's own app attached one to that version
in that upload (migration `0135`); another app's reference is never sent. It
has no file bytes, URLs, thumbnails, notes or other metadata. A subscription is
eligible only when its app holds a farm-wide `events:subscribe` grant for the
version's farm; printer-only, foreign-farm, disabled and revoked grants, and a
sandbox app on a production farm, receive nothing. Delivery rechecks the grant.

A repeated upload that returns an existing version (`deduplicated: true`)
creates no version and sends no event. A rolled-back upload queues nothing.
Versions created in the web app, by the sandbox seed or before `0133` produce
no event, and existing versions are not replayed. The capture's PostgreSQL
tests in `tests/unit/rv-940f.test.ts` and
`tests/unit/library-client-reference-postgres.test.ts` have not run yet; treat
this event and its `clientReference` as pending acceptance until they pass.

## Sandbox and reference client

Use a sandbox app and sandbox farm for development. Sandbox credentials can
never authorize a non-sandbox farm. Keep sandbox and production credentials,
data and base URLs separate. The reference client in
[`../examples/integration-client/`](../examples/integration-client/) has
offline tests and an explicitly opt-in sandbox journey. `startPrint`,
`pausePrint` and `cancelPrint` send the published job and action operations;
authenticate with `jobs:start` and `control:basic` before calling them.
`tests/e2e/epic-204.spec.ts` runs that client against a loopback sandbox, a
simulated Moonraker printer and the Connector, which accepts only a signed
envelope. The run does not contact a physical printer.

With Node 22 and workspace dependencies installed, run the offline command checks:

```sh
node --test tests/unit/api-v1-contract.test.ts
node --test tests/node/connector-api-envelope.test.ts tests/node/integration-client-example.test.ts
```

The contract suite starts an isolated sandbox fixture on loopback. The
reference client authenticates and submits a job, pause and cancel through
the v1 middleware and route handlers. The fixture signs each queued
command and delivers it over HTTP to the Connector envelope runner.
The runner verifies the envelope and authority, downloads and checks the
HTTPS fixture, uploads it to synthetic Moonraker and sends the commands
in order. The test checks each observed printer state, the Connector
outcomes and the client exchanges against the published OpenAPI source.

The fixture uses in-memory stores and a test inbox. The Compose sandbox,
production WebSocket inbox and physical printers require separate
validation. The Node contract entry point runs the Vitest suite and
propagates failures.

### Sandbox library demo

A newly created Compose sandbox seeds one demo library item with two versions.
Both files are synthetic and recorded as purged from the Connector: no file is
stored, neither version can be replayed, and no printer is involved. Version 1
(`sandbox-thumbnail.gcode`) has a stored thumbnail; version 2
(`sandbox-thumbnail-v2.gcode`) has none. The demo is seeded only when a sandbox is
newly created. Restarting an existing sandbox does not add version 2, and the
existing sandbox's data must be preserved.

The commands below are examples for a later manual acceptance run; they were not
executed when this section was written. Set `API` to the sandbox's
`/api/integrations/v1` base URL, `CA` to its TLS certificate, `FARM_ID` to
`farmId` from the sandbox's `client.json`, and `TOKEN` to an access token for
that client (see [Authenticate](#authenticate)).

```sh
# 1. Find the item: its latest.originalName is sandbox-thumbnail-v2.gcode.
#    Follow nextCursor if it is not on the first page, then set ITEM_ID.
curl --cacert "$CA" -H "Authorization: Bearer $TOKEN" "$API/library?farmId=$FARM_ID"

# 2. Read the metadata, then change it with the metadataRevision just read.
curl --cacert "$CA" -H "Authorization: Bearer $TOKEN" "$API/library/$ITEM_ID/metadata"
curl --cacert "$CA" -H "Authorization: Bearer $TOKEN" -X PATCH \
  -H 'Content-Type: application/json' \
  -d "{\"expectedMetadataRevision\":$REVISION,\"notes\":\"Sandbox acceptance\"}" \
  "$API/library/$ITEM_ID/metadata"

# 3. First page: version 2 and a nextCursor. Set CURSOR to it.
curl --cacert "$CA" -H "Authorization: Bearer $TOKEN" "$API/library/$ITEM_ID/versions?limit=1"

# 4. Second page: version 1 and a null nextCursor. Set VERSION_ID to its id.
curl --cacert "$CA" -H "Authorization: Bearer $TOKEN" \
  "$API/library/$ITEM_ID/versions?limit=1&cursor=$CURSOR"

# 5. Fetch version 1's thumbnail.
curl --cacert "$CA" -H "Authorization: Bearer $TOKEN" \
  --output thumbnail.png "$API/library/versions/$VERSION_ID/thumbnail"
```

The page results assume nobody has added or deleted versions of the demo item.
A run of these commands exercises the sandbox API only; it is not evidence of
hardware behaviour or file delivery.

## Versioning and compatibility

The major version is in the path (`/api/integrations/v1`). Compatible additions
may introduce optional fields, operations, event types and response enum
values. Ignore unknown response fields, treat an unknown status as non-final,
an unknown refusal code as a refusal, and use HTTP status when an error code is
unrecognized. Follow cursors, token lifetime and rate limit headers rather
than assuming fixed values. Deprecation notices and the minimum notice periods
are defined by the OpenAPI contract and release notes. Security fixes may
change behavior within v1 when needed to protect owners or printers.

## Out of scope

The v1 API does not expose arbitrary filesystem access or direct printer commands.
Library storage and replay use the scoped routes described above.
