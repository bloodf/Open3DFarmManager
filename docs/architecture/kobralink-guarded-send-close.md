# KobraLink guarded send and close qualification

Status: read-only qualification for the approved exact7faf recovery scope ([the recovery design](replay-attempt-recovery-design.md)). No implementation, test change, activation, release or physical acceptance. It qualifies the KobraLink driver family for the driver-side enclosed send the [guarded journal runtime mount](guarded-journal-runtime-mount.md) leaves open, and adds no authority.

## Final send per advertised action

`openFixedKobraLinkControl` (`packages/connector/src/kobralink/control-driver.ts:19`) advertises exactly `KOBRALINK_CONTROLS` (`packages/connector/src/kobralink/extended-control.ts:12`). Every path sits under `/api/v1/printers/{id}`; each action ends in one POST, except `home` with two axes.

- `pause`/`resume`/`cancel`: POST `/print/{action}`, no body (`client.ts:650`).
- `set_temperature`/`set_fan`/`set_light`/`set_speed`: POST `/temperature` `{nozzle|bed: target_c}`, `/fan` `{speed}`, `/light` `{on}`, `/speed` `{mode}` (`extended-control.ts:76-122`; `set_light` is bridged, `control-driver.ts:82`).
- `home`, one or three axes: POST `/axis` `{axis, moveType: 2, distance: 0}` (`extended-control.ts:105`); **two axes send two POSTs**, one per axis.
- `start_print` by library id: POST `/print` `{fileId, excludedObjects: []}` (`client.ts:573`).
- `start_print` by printer-local file: POST `/printer-files/print` `{filename, sizeBytes: 0}`.

Each write follows a GET preflight of the same printer row (`client.ts:460`, `:637`, `:569`) that rechecks identity, availability and state. `request()` dispatches the transport synchronously: `client.ts:307` evaluates `operation()` before the `await` suspends and `client.ts:203` calls `transport(...)` before its own `await`, so the request leaves the process in the turn the guard returns.

The guard is the transport wrapper (`control-driver.ts:45-59`), not the driver, and `authorized` (`:36`, `:55`) is a **one-shot latch**: only the first POST of an attempt consults `beforeSend()`. So `home` with two axes dispatches its second `/axis` POST after an await, with no guard call and no permit — an existing unguarded write.

## Writes, timers and queues after the guarded send

`waitForPaused` (`control-driver.ts:151-200`) is a GET-only poll with `CONFIRM_POLL_MS` timers bounded by `CONFIRM_WAIT_MS`: it sends nothing, but it can outlive `close()` and publish after it, and the router drops a late publish once the attempt is detached (`pause-driver-router.ts:559-566`). `prepare()` (`control-driver.ts:207-214`) sends the sign-in POST `/api/auth/sign-in/email`, exempt from the guard (`control-driver.ts:47-50`), a session write that does not consume the latch; the per-request deadline timer (`client.ts:197-200`) aborts and rejects, never sends.

Outside the attempt, the telemetry reconnect POST (`client.ts:778`, `runtime.ts:38`) and the file target's upload POST (`runtime.ts:126`) belong to other owners with their own signals, so an attempt-scoped revoke does not cover them. The attempt path performs **no** file read: `stat` and `readFile` live in `files.ts:28-40`, reached only through the file target.

## Can the guarded capability return a prevalidated synchronous closure?

Not by wrapping the legacy async `execute`, and not without a transport lifecycle change. The legacy `execute` awaits `client.controlPrinter`, `sendExtended` or `startLibraryFile`, each performing the preflight GET and then the POST inside `client.ts`; by the time `execute` resolves the write is dispatched, so no closure remains to hand off. A guarded capability must be a separate family-local method. Three obstacles remain:

1. **Preparation is not separable.** The preflight GET, the cookie and the session generation are private to `client.ts`, which needs a prepare/dispatch split: an async preparation that validates identity, availability and state and captures the request, then a synchronous dispatch of it.
2. **The closure carries no completion.** `handoff` takes `() => undefined` (`attempt-writer-registry.ts:165`) but an HTTP response arrives later, so without a completion promise the dispatcher can retain, the response escapes the retained-child set and the writer may reach quiescence while the write is in flight. That channel belongs to the mount owner.
3. **One write per handoff.** The permit is one-use (`attempt-writer-registry.ts:149`), so `home` with two axes has no single final send and must be refused before any write in the guarded path.

## Registration and close ownership

The attempt's async children here are `driver.prepare` (`pause-dispatcher.ts:1125`), `driver.execute`/`pauseOnce` (`:1152`/`:1162`), `driver.waitForPaused` (`:1228`) and `driver.closeAttempt` (`:1322`, `:921` in `releaseOnReadyEvidence`). Registration must precede the coroutine's first await (`:947`, `:955`), so it precedes claim (`:1029`) and every KobraLink child.

`close()` (`control-driver.ts:245-249`) drains less than it appears to: it aborts in-flight requests at the fetch level (`client.ts:195` rejects them as `unavailable`), discards the cookie by bumping the generation, and publishes `null`. It does **not** join the in-flight write, cannot recall bytes already on the wire, and does not stop the `waitForPaused` poll timers, which listen to the dispatcher's signal rather than the driver's controller. A close that cannot fail today would fail once it joins the write; the dispatcher's `finally` then waits forever (`pause-dispatcher.ts:1324`), leaving the writer revoking — the required fail-closed behaviour, so `close()` must reject rather than swallow.

## Reference match and missing references

Anchors already pinned locally: NatHacks/Kobralink `5a5e5d9b1e3b9ad4f0760672cf7dc4bb8c85f5e1` — `apps/api/src/core/core.controller.ts` (POST `print/{pause,resume,cancel}` with 204, `client.ts:625`), `packages/shared/src/control.ts`, `packages/shared/src/files.ts` (`PrinterFileDto`), `apps/api/src/bridge/printer-bridge.ts` via `KobraMqttClient` (`extended-control.ts:9`), `apps/web/src/components/printer/controls-card.tsx` (speed 1/2/3) and `axes-card.tsx` (axes 1/2/3/4, home `moveType` 2). Fixtures: `tests/fixtures/kobralink-integration/control.ts` (synthetic CoreController at the same pin, no sockets, MQTT or actuators), with `mqtt.ts` and `mqtt-wire.ts` for the bridge wire. Lineage: `LICENSES/kobracontrol-NOTICE.txt`, `third_party/orca-ports/orca-kobra-direct/NOTICE.md`, `docs/architecture/orca-source-ports.md:17`.

Missing, and therefore unknown: the bridge is an external service with no vendored source, so its own child ownership of the POST and its 204 is unverified locally; the `{fileId, excludedObjects: []}` body of the library print POST has no upstream anchor, while the pinned print body is `{filename, sizeBytes}`; `kobralink-library:<id>` is a local convention; and the bridge `light` command's optional `brightness` (`bridge-control.ts:32-37`) is unreachable, because the driver's `set_light` parses the strict extended schema and rejects it. No local fixture proves a physical effect.

## The one bounded next code unit

**KobraLink write preparation and close drain.** Owned files: `packages/connector/src/kobralink/client.ts`, `packages/connector/src/kobralink/control-driver.ts`, `tests/unit/kobralink-control.test.ts` (existing, extended) and `tests/node/kobralink-guarded-send.test.ts` (new). It depends on the guarded journal runtime mount landing first: the mount owns the shared `PauseDriver` extension and the permit call site, so this unit must not edit `pause-dispatcher.ts`, `pause-driver-router.ts` or `pause-control.ts`.

Supported: `pause`, `resume`, `cancel`, `set_temperature`, `set_fan`, `set_light`, `set_speed`, `home` with one or three axes, `start_print` by library id and by printer-local file. Unavailable: `home` with two axes (two writes, refused before any write in the guarded path), the unadvertised bridge controls `axis_off`, `ams_slot`, `ams_feed`, `ace_auto_feed`, `ace_dry`, `set_light` with `brightness`, and any library id outside `^[A-Za-z0-9_-]{1,128}$`.

Test targets: `npx vitest run tests/unit/kobralink-control.test.ts` and `node --test tests/node/kobralink-guarded-send.test.ts`. Acceptance: no POST before the final handoff; a deferred child or close keeps the writer revoking and the drain pending; a revoke before the send issues no later write; a failed close stays fail-closed and never releases the journal; request paths, bodies, 204 handling and observation fields stay reference-matched to the anchors above; the legacy path is unchanged when the guard is absent, including the two-axis `home` sequence. No pass-through guarded wrapper, no second transport owner, no shared-interface edit, no production activation.

## Validation

This document changes no executable file and owns no unit test; its validation is Prettier on this file and `git diff --check`. Lint, typecheck and build stay with the native publication gate; integration, database, security and e2e acceptance stay deferred under the project completion rule. No task-owned simulator, container, volume, network or process was created, so no cleanup is outstanding.
