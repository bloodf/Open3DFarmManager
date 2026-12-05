# Kobra X guarded send and close

Status: source qualification for the approved exact7faf recovery, scoped to the Kobra X driver family. No implementation, test or activation. The journal and guard design stay in [guarded-journal-runtime-mount.md](guarded-journal-runtime-mount.md).

## Advertised actions

Advertised at the router: `kobraXControls(evidence)`, or `KOBRA_X_SIGNED_ACTIONS` without evidence (`packages/connector/src/runtime/pause-driver-router.ts:251-262`) — pause, resume, cancel, set_temperature, set_fan, set_light, start_print, load_filament, unload_filament (`control-support.ts:18-29`). `KOBRA_X_CONTROLS` (`control.ts:21-35`) also lists `home` and `set_speed`, but the router refuses any action outside the advertised list (`pause-driver-router.ts:596`), so both stay unreachable by signed command. `set_fan` and `set_light` are withdrawn on `reportIdentity: 'printer-assigned'` printers; accessory actions need reported evidence.

## The exact final command send

Every advertised action ends at one publish: `packages/connector/src/kobra-x/requests.ts:300`, reached on the **same synchronous stack** as `spec.beforeSend()` at `requests.ts:291` — the driver's callback at `control-driver.ts:158-178`, which itself calls the dispatcher's guard at `control-driver.ts:168` (`packages/connector/src/control/pause-dispatcher.ts:818-865`: `markWriteStarted` first, then authority, observation, generation, deadline, then `permitted = true`).

Path: driver `send` (`control-driver.ts:134-326`) → `adapter.control.execute` (`control.ts:68-162`) → builder → `runGated` (`context.ts:40-72`) → `requests.send` (`requests.ts:176-315`).

| Action                  | topic action                                | data                                                                                 | builder              |
| ----------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------ | -------------------- |
| pause / resume / cancel | `print/pause`, `print/resume`, `print/stop` | `{taskid}`                                                                           | `actions.ts:33-38`   |
| set_temperature         | `tempature/set`                             | `{type:2, target_nozzle_temp\|target_hotbed_temp}`                                   | `actions.ts:130-135` |
| set_fan idle / printing | `fan/setSpeed` / `print/update`             | `{fan_speed_pct}` / `{taskid, settings:{fan_speed_pct}}`                             | `actions.ts:66-77`   |
| set_light               | `light/control`                             | `{type:3, status, brightness}`                                                       | `actions.ts:47-52`   |
| start_print             | `print/start`                               | `{taskid:'-1', filepath:'/', filename, ams_settings.ams_box_mapping, task_settings}` | `files.ts:336-367`   |
| load / unload filament  | `multiColorBox/feedFilament`                | `feedFilamentPayload(id, slot, 1\|2)`                                                | `ace.ts:85-113`      |

`taskid` is the reported fact, `'-1'` when absent (`actions.ts:27`).

Before it: `control-driver.ts:153` awaits the reported boxes for the ACE actions and for `start_print` with a mapping; `files.ts:297` publishes an **unguarded read** (`file/listLocal`, `context.ts:37`) as the `start_print` file preflight; the gates at `control.ts:73-81` and `context.ts:51-60` are synchronous.

After it the only further wire writes are read queries: `control-driver.ts:313` → `index.ts:379-385` → `client.publish` (`index.ts:206`) for `info/query`, `print/query` and, on a temperature or ACE effect, `multiColorBox/getInfo`. The result timer (`requests.ts:284`), report listener (`:240`), ack callback (`:269`), `start` listener and watch interval (`files.ts:308`, `:422`) and `waitFor` timer (`control-driver.ts:119`) settle or read only. The upload POST (`files.ts:184`) and setup fetches (`discovery.ts:33`) are writes outside the signed action path.

## Prevalidated synchronous closure, not by wrapping `execute`

The publish lives inside `requests.send`, coupled to the guard call, so `guardedExecute` cannot reuse the legacy async `execute`: the publish must be split out. `attempt-writer-registry.ts:157-161` forbids authorization inside `finalSend`, so the driver's last-moment checks (`control-driver.ts:159-166`: stopped, report freshness, source state, signal, binding identity) must run in the prepare phase, and the closure must publish already-built bytes.

One await boundary then separates that check from the publish — the dispatcher's `await driver.execute` (`pause-dispatcher.ts:1152`). The dispatcher's final block re-checks binding, observation freshness, source state, generation and deadline, but not the transport flag nor the Kobra X binding identity, so both must be re-asserted inside the closure; a refusal there is recorded `unknown` (`attempt-writer-registry.ts:171` sets the outcome before `finalSend`), which is fail-closed. The result timer must start at publish, not prepare, or a request expires unanswered before it is written.

## Close drains the client, not the transport

`close()` (`control-driver.ts:419-423`) removes the abort listener, calls `stop()` (`:107-114`) and awaits `adapter.close()` (`index.ts:187-194`: `usage.close()`, `client.endAsync(true)`, `state.disconnect()`). It awaits neither the in-flight `send()`, nor the post-send read queries, the request timer and listener, the `waitFor` timer, the `watchForEnd` interval, `readConfirmation`, nor any HTTP upload or setup fetch. The router's `closeAttempt` (`pause-driver-router.ts:637-643`) therefore resolves while a transport callback could still publish. `mqtt` 5.17.0 refuses `publish` once disconnecting, so no bytes leave, but that is library behaviour, not ownership, and it does not cover the HTTP paths.

Registration must precede the driver's first await. Children: `prepare` → `connectKobraX` → setup fetches (`discovery.ts:59`, `:152`) → six connect-time read queries (`index.ts:273-281`) → `waitFor(latest)` (`control-driver.ts:417`) → the facts wait (`:153`) → the `file/listLocal` preflight → the command publish → the post-send queries → `waitForPaused` → `closeAttempt`. Each is a retained child; the close barrier is the router's `closeAttempt`, which must not resolve while a child can still write, and a failing close must never settle.

No conclusion here rests on row status, a timestamp, a timeout, absence, the public result or an early promise resolution.

## Reference match

`docs/compatibility/kobra-x-lan.md:412-424` (`print/start` fields), `:479` (`tempature/set`), `:480` (`light/control`) and `:481` (`fan/setSpeed`, `print/update`) match the builders above. The envelope is attributed to bloodf/OrcaSlicer `src/slic3r/Utils/KobraX.cpp` (`requests.ts:100-103`), the upload to `KobraXSession.cpp` (`files.ts:143-144`); the ACE payloads are ported from bloodf/kobracontrol@94c76fd6 (`files.ts:2`). Pinned fixtures: `tests/fixtures/anycubic/kobra-x-orca-lan.json`, `tests/node/kobra-x-orca-lan.test.ts`. **Missing reference:** the specification has no field table for `print/pause`, `print/resume`, `print/stop` or `multiColorBox/feedFilament`; those packets are pinned only by the mock (`packages/sim-tools/src/mocks/kobra-x-mock.ts:1307-1338`) and the ported helper, so they are synthetic, not manufacturer-observed. No physical acceptance is inferred.

## Next code unit

One unit inside `packages/connector/src/kobra-x/`: `requests.ts` (prepare/publish split), `context.ts` (prepared sibling of `runGated`), `control-driver.ts` (`guardedExecute`, `guardedPauseOnce`, draining `close`), `files.ts` (upload abort), `discovery.ts` (setup fetch abort). It depends on `implement-guarded-journal-runtime-owner` and edits no `pause-dispatcher.ts`, `pause-driver-router.ts` or `control-actions.ts`. Payload, topic, msgid and report semantics stay unchanged, no uncertain command is retried, legacy `execute`/`pauseOnce` stay byte-identical, and guarded mode stays unselectable in production.

New test: `tests/node/kobra-x-guarded-send.test.ts` (Node `node --test`, simulator `startKobraXMock`, fixture `tests/fixtures/anycubic/kobra-x-orca-lan.json`). Changed, exact paths, existing assertions preserved: `tests/node/kobra-x-control-contract.test.ts`, `tests/node/kobra-x-command-evidence.test.ts`, `tests/node/kobra-x-upload-wire.test.ts`, `tests/node/kobra-x-file-list.test.ts`.

Acceptance: no command publish before the final handoff; a delayed child or close keeps the writer unrevoked and the drain pending; a revocation before the send yields no later command publish and no HTTP write; a failing close never settles and never yields quiescence; the prepared publish carries the same topic and payload as the legacy publish, with effect and status fields unchanged; with no guard present the legacy path publishes exactly as before. No pass-through guarded wrapper, no second transport owner, no shared-interface edit, no production activation.

## Unknowns

The forced client end's publish coverage was not executed here. The printer's acceptance of the job-action and ACE packets field-for-field is undocumented and stays unknown. Whether the `file/listLocal` preflight can be replaced by a reported fact is unknown: `KobraXFacts` (`facts.ts:55-63`) carries no file list, so the preflight stays.

## Validation

Bounded ripgrep and exact file ranges; no index or daemon was created or changed. This document changes no executable file and owns no unit test; its validation is Prettier and `git diff --check`.
