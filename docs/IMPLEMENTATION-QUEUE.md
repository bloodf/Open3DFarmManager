# Implementation queue

This queue tracks the independent AGPL-3.0-or-later project without private deployment configuration, accounts, credentials or planning documents. The earlier MIT notice is retained in [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md#previous-project-notice), and third-party notices are kept in [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md). Phase 0 remains incomplete. Checkpoint evidence applies only to its named slice and recorded source; local test success is not product acceptance, publication or a merged release. The roadmap epics that own the remaining work are listed in [PLAN.md](PLAN.md).

## Current checkpoint

The source inventory is pinned to immutable snapshot `583e1c33078d94a27f2de974c037273d3b880e0c` (2026-12-04); that snapshot is not a current-main claim or acceptance candidate. Queue checkpoints remain scoped to their named evidence, and gates must run on the exact candidate being accepted. See the [source-port evidence inventory](roadmap/source-port-evidence.md).

- **Migrations:** the official catalog in `infra/db/migrations` is contiguous through `0136`.
- **Toolchain:** npm workspaces (`apps/*`, `packages/*`) with `package-lock.json`, Nuxt 4 and TypeScript, on Node `^22.22.3 || >=24.22.2 <25`. Until the owner declares the project 100% complete, publish only after `npm run lint`, `npm run typecheck` and `npm run build` pass, each reported as its own gate. These gates are not unit tests. The gate rules are in [completion and publication gates](#completion-and-publication-gates).
- **Integrated acceptance:** not complete. The last combined run, on candidate `1e3a029`, validated outage recovery and the three network-fault profiles, but three browser status/pause rows failed and the camera and two simulator rows were unavailable. See the [Phase 0 ledger](PHASE-0.md) and the [rendered farm checkpoint](FARM-VIEW-CHECKPOINT.md).
- **Accepted slices:** 0013 browser-device registry and 0014 credential proof ([browser key checkpoint](BROWSER-KEY-CHECKPOINT.md), [credential acceptance checkpoint](CONNECTOR-CREDENTIAL-ACCEPTANCE-CHECKPOINT.md)); 0015 printer ownership ([printer ownership checkpoint](PRINTER-OWNERSHIP-CHECKPOINT.md)); 0016 operation-bound telemetry ([atomic telemetry checkpoint](ATOMIC-TELEMETRY-CHECKPOINT.md)). The 0014 receipt is point-in-time context, not durable authorization.
- **Health endpoint:** `/healthz` reports process liveness only. Database readiness is a separate route added in [#113](https://github.com/bloodf/Open3DFarmManager/pull/113).

## Candidate source evidence at the inventory snapshot

The immutable snapshot recorded above contains additional implementation beyond the older merged-PR checkpoint list. In particular, `packages/connector/src/auth/trusted-key-store.ts` implements a persistent trusted-key store and is used by Connector runtime/signalling code; `tests/node/trusted-key-persist.test.ts`, `tests/node/trusted-key-set.test.ts` and `tests/node/connector-browser-trusted-keys.test.ts` provide focused evidence. This is candidate source evidence only: this documentation pass did not establish that these files are merged to `main` or accepted on a release candidate. See the [source-port inventory](roadmap/source-port-evidence.md) for source-derived modules.

## Delivered since the previous queue revision

Each item below was merged to `main`. The checkpoint named in the item is the scope of its evidence.

- Moonraker identify, multi-tool and webcam discovery ([#106](https://github.com/bloodf/Open3DFarmManager/pull/106)).
- Structured JSON logger with secret redaction ([#107](https://github.com/bloodf/Open3DFarmManager/pull/107)).
- Connector pair and status CLI commands ([#109](https://github.com/bloodf/Open3DFarmManager/pull/109)).
- Database readiness route and fail-closed startup migrations ([#113](https://github.com/bloodf/Open3DFarmManager/pull/113)).
- Offline authorization lifetime bounded in the Connector ([#115](https://github.com/bloodf/Open3DFarmManager/pull/115)).
- Credential renewal client with atomic successor persistence, and server renewal activated with readback recovery ([#117](https://github.com/bloodf/Open3DFarmManager/pull/117), [#132](https://github.com/bloodf/Open3DFarmManager/pull/132)).
- Opt-in pause control path wired into the Connector runtime ([#118](https://github.com/bloodf/Open3DFarmManager/pull/118)); confirmed signed pause on the farm page, behind the pause availability rules ([#142](https://github.com/bloodf/Open3DFarmManager/pull/142); see [farm pause checkpoint](FARM-PAUSE-UI-CHECKPOINT.md)).
- Feed reconnect with bounded, jittered backoff in the farm view ([#121](https://github.com/bloodf/Open3DFarmManager/pull/121), [#136](https://github.com/bloodf/Open3DFarmManager/pull/136)).
- Automatic queue lock recovery and cursor acknowledgements ([#141](https://github.com/bloodf/Open3DFarmManager/pull/141)).
- Outage and restart recovery acceptance ([#133](https://github.com/bloodf/Open3DFarmManager/pull/133)).
- Live RTSP camera to the browser over the Connector WebRTC track, and the camera in the farm view ([#131](https://github.com/bloodf/Open3DFarmManager/pull/131), [#137](https://github.com/bloodf/Open3DFarmManager/pull/137); see [camera checkpoint](CAMERA-END-TO-END-CHECKPOINT.md)).
- Network fault harness and two-printer simulator acceptance ([#148](https://github.com/bloodf/Open3DFarmManager/pull/148)). Klipper simulators reach readiness reliably ([#139](https://github.com/bloodf/Open3DFarmManager/pull/139)).
- Read-only Spoolman inventory in the farm view ([#129](https://github.com/bloodf/Open3DFarmManager/pull/129)).
- One-command real-RTC farm-page acceptance runner, with its pause, camera and simulator rows ([#140](https://github.com/bloodf/Open3DFarmManager/pull/140), [#147](https://github.com/bloodf/Open3DFarmManager/pull/147), [#150](https://github.com/bloodf/Open3DFarmManager/pull/150), [#151](https://github.com/bloodf/Open3DFarmManager/pull/151)).
- Owner-run hardware acceptance checklist, documentation only ([#143](https://github.com/bloodf/Open3DFarmManager/pull/143)).
- Transition events uploaded through the telemetry queue ([#119](https://github.com/bloodf/Open3DFarmManager/pull/119)). Snapshot uploads are not covered by that PR.

## Next integration slice: replay spool amount

[Spool presentation integration, #1135](https://github.com/bloodf/Open3DFarmManager/issues/1135) identifies a gap in replay review. At `origin/main` `b3286db5331e0a1fec59982e54effd0c06921fa6`, `packages/farm-protocol/src/inventory.ts` includes remaining grams in a Spoolman summary. `apps/farm/app/utils/slot-spools.ts` checks the authenticated observation, inventory freshness and service identity before looking up a manual slot assignment, but `activeSlotSpools` drops those grams. `apps/farm/app/composables/useReplayLive.ts` passes that projection to `apps/farm/app/utils/replay-live.ts`, whose `ReplayMaterial` projection and `apps/farm/app/components/library/ReplayDialog.vue` pass percentages only to `FilamentMatch`. The renderer accepts weights but displays grams only when both remaining and initial weights produce a known level; this call path supplies neither weight. The same relevant files are unchanged in the local candidate. This is source and caller evidence, not a test run or end-to-end qualification.

- Scope the first slice to `apps/farm/app/utils/slot-spools.ts`, `apps/farm/app/utils/replay-live.ts`, `apps/farm/app/utils/replay-view.ts`, and `apps/farm/app/components/library/ReplayDialog.vue`, and `apps/farm/app/components/library/FilamentMatch.vue`, with changed tests `tests/unit/slot-spools.test.ts`, `tests/unit/replay-live.test.ts`, and `tests/unit/replay-dialog.test.ts`, and a focused new `tests/unit/filament-match-amount.test.ts`. Preserve the existing assignment and freshness rules; carry remaining grams only when the lookup establishes the same farm, service, printer, slot and spool identity. If the current stored assignment cannot establish service identity, leave the amount unknown until that identity is available. Do not use a stale or missing inventory row as weight evidence.
- Accept when replay review shows the matching spool's grams, preserves zero, and shows unknown weight for missing, stale, historical, ambiguous, or mismatched identity data. Display grams independently of percentage when initial weight is unavailable. Tests should exercise the actual projection and dialog with two farms or sources sharing a numeric spool ID, and verify a farm switch cannot reuse the old amount. Keep file filament color distinct from the selected spool. This slice does not send a command or change assignment.
- The mirrored summary does not expose initial grams. Weight-derived fraction and a full remaining/initial display therefore depend on a separately designed, identity-scoped initial-weight contract; retain the existing percentage fallback until then. Connector safety and authorization, WebRTC-only browser commands, read-only degraded mode, and no automatic retry of uncertain outcomes remain unchanged. Simulator, hardware and whole-project qualification remain pending under the gates below.

No other independent slice is proposed here. RFID offers require a confirmed source/slot/spool identity and explicit operator confirmation before assignment ([#1134](https://github.com/bloodf/Open3DFarmManager/issues/1134)); command outcome reconciliation requires durable attempt identity and authorization ([#1133](https://github.com/bloodf/Open3DFarmManager/issues/1133)). Neither a helper nor a reference fixture establishes those workflows. Source-helper parity, Kobra supported-slot presentation and organizer grounding/design are already in progress and excluded from this queue refresh.

## Remaining work, by epic

Work is ordered by dependency. This queue is a bounded list of known open work, not a claim that unlisted product scope is complete. The [source-port inventory](roadmap/source-port-evidence.md) adds current source-level evidence but does not qualify hardware or end-to-end UI wiring. Items marked "partly delivered" have merged slices, and the rest of their scope is still open. Tracker issue state is not evidence of completion: an item stays open until its checkpoint or current-head acceptance records otherwise. Several epic issues linked below are closed in the tracker while the scope listed here is still open, so their closed state does not close that scope.

1. **Simulator acceptance** ([E3, #184](https://github.com/bloodf/Open3DFarmManager/issues/184)): SV06 and the four-tool fixture, Spoolman read-only inventory and restart behaviour, using bounded diagnostics. Startup readiness was fixed in [#139](https://github.com/bloodf/Open3DFarmManager/pull/139); the acceptance matrix is not. Do not relax readiness or safety limits on inconclusive runs.
2. **Camera acceptance** ([E3, #184](https://github.com/bloodf/Open3DFarmManager/issues/184)): actual bounded RTSP helper execution against MediaMTX, authenticated camera over WebRTC and native memory measurement. The helper and the in-page camera are merged; the end-to-end measurement is not.
3. **Trusted-key cache in the Connector** ([E2, #177](https://github.com/bloodf/Open3DFarmManager/issues/177)): the inventory snapshot contains a persistent store and focused Node tests, but this pass did not verify a merged-main PR or current-candidate acceptance. Reconcile its merge and runtime acceptance evidence before treating E2 as complete.
4. **Telemetry and snapshot uploads over the authenticated ingestion path** ([E6, #200](https://github.com/bloodf/Open3DFarmManager/issues/200), [E3](https://github.com/bloodf/Open3DFarmManager/issues/184)): partly delivered ([#119](https://github.com/bloodf/Open3DFarmManager/pull/119)). The durable PostgreSQL store is not yet wired to production; see [POSTGRES-TELEMETRY-CHECKPOINT.md](POSTGRES-TELEMETRY-CHECKPOINT.md). Event retention and a storage quota are not implemented.
5. **Pause readiness signal** ([E1, #168](https://github.com/bloodf/Open3DFarmManager/issues/168)): the farm page enables the pause button before the Connector has re-admitted its pause inbox after a reconnect. A dialog opened in that window fails closed. The page has no server-side readiness signal yet ([known UX gap](FARM-PAUSE-UI-CHECKPOINT.md)).
6. **Combined acceptance on one committed candidate** ([E5, #194](https://github.com/bloodf/Open3DFarmManager/issues/194)): real services, browser flows, status, camera, signed pause, outage and recovery, with the required gates for that exact head. Run lint, typecheck and build as separate gates on that head, plus the exact-file unit tests for the changed files. The PostgreSQL, Go/RTSP, security, browser/WebRTC, Playwright and simulator checks stay on hold until the owner declares the project complete, and then run once through their own commands and reported separately.
7. **Owner-run hardware checklist** ([E13, #255](https://github.com/bloodf/Open3DFarmManager/issues/255)): after simulator acceptance and separate authorization.

## Phase 0 acceptance still required

Phase 0 must deliver independent login and browser-device approval, authenticated signalling, and actual browser-to-Connector WebRTC for live status, camera and signed commands. The Connector must enforce command safety through server outages. Browser commands stay WebRTC-only with no TURN or HTTP fallback; API-originated commands are allowed only with an owner-granted scope, delivered as issuer-signed envelopes, and enforced by the Connector, which refuses unsafe or unauthorized commands with a reason. Degraded mode stays read-only.

End-to-end evidence must cover signed pause, identity and farm authorization, tampering, replay, revocation, outage and recovery, bounded telemetry drain, and the offline-revocation lifetime tradeoff. The offline authorization lifetime is defined and enforced by [#115](https://github.com/bloodf/Open3DFarmManager/pull/115); its expiry must be verified on the candidate. Test with simulators only; never send automated commands to physical printers.

Simulator acceptance remains open, including the two-printer/four-tool scenarios, Spoolman read-only inventory, camera/RTSP behaviour, network faults and database readiness. Resolve startup and stability failures with bounded diagnostics; do not relax readiness or safety limits based on inconclusive runs. See the [simulator follow-up](SIMULATOR-ACCEPTANCE-FOLLOWUP.md), [evidence summary](SIMULATOR-EVIDENCE-SUMMARY.md), [UART experiment](SIMULATOR-UART-NATIVE-RESULT.md) and [CI diagnostics](KLIPPER-CI-DIAGNOSTICS.md).

## Later product work

The versioned Integration API v1 is delivered; its guide is [INTEGRATION-API.md](INTEGRATION-API.md) and its contract is [api/openapi-v1.yaml](api/openapi-v1.yaml). Remaining work under the [E7 epic, #204](https://github.com/bloodf/Open3DFarmManager/issues/204) covers Moonraker job history and file operations. Open tracking issue [#995](https://github.com/bloodf/Open3DFarmManager/issues/995) covers the Moonraker upload compatibility audit. The other remaining scopes are additional adapter families and their journeys ([E10, #231](https://github.com/bloodf/Open3DFarmManager/issues/231)), the Spoolman integration per farm ([E14, #276](https://github.com/bloodf/Open3DFarmManager/issues/276)), and Bambu cloud import ([E15, #282](https://github.com/bloodf/Open3DFarmManager/issues/282)). Additional printer families need their own simulator acceptance and licensing review.

Kobra X support uses the direct Anycubic MQTT LAN path in [kobra-x-lan.md](compatibility/kobra-x-lan.md), with manufacturer and OrcaSlicer references. The cortex-kobralink Moonraker bridge is never used for Kobra X tests.

Print library storage, retention and replay rules are specified in [PRINT-LIBRARY.md](PRINT-LIBRARY.md) ([E17.1, #373](https://github.com/bloodf/Open3DFarmManager/issues/373)). Its status line says the farm manager decisions and session API sections describe implemented behaviour, and library migrations run through `0136`. The rule sets above those sections remain specifications. Open tracking issues [#992](https://github.com/bloodf/Open3DFarmManager/issues/992) (printer management gap audit), [#993](https://github.com/bloodf/Open3DFarmManager/issues/993) (library metadata edits with role checks and audit) and [#996](https://github.com/bloodf/Open3DFarmManager/issues/996) (file workflow tracking) are open and are not evidence of delivery. The `start_library_print` rules are in [COMMAND-SECURITY.md](COMMAND-SECURITY.md).

## Completion and publication gates

- Until the owner declares the project 100% complete, publish only after `npm run lint`, `npm run typecheck` and `npm run build` pass on the exact candidate. Report each as its own gate. They are not unit tests.
- Unit tests run only as exact changed files, for example `npx vitest run <changed test file>` or `node --test <changed test file>`. Confirm the runner lists only those files. Do not run a whole directory, `npm run test`, `npm run test:node`, `npm run check:all` or `npx vitest related`.
- Playwright, journey and e2e suites, and the PostgreSQL, Go, RTSP, security and other integration suites, stay on hold under the same condition. Final acceptance is deferred, not waived: when the owner makes the declaration, run the permitted suites once through their own commands on the final head, fix what they find, and state each pending check.
- Keep diagnostic evidence bounded and outside committed reports; do not include private paths, host details, credentials or account identifiers.
- Review publication diffs for private material, secrets and license obligations. The project is AGPL-3.0-or-later; keep the earlier MIT notice in [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md#previous-project-notice) and the third-party notices current. The existing local payload still requires its separate explicit publication authorization. Do not deploy, change DNS or credentials, start production services, or test physical printers without separate authorization.
- Preserve worktree outputs and other tasks' resources until ownership, active use and integration are verified. Report cleanup ownership at task completion.

## Historical checkpoint index

These documents retain earlier scoped evidence and limitations. Their historical test counts and statements must not be read as current repository status:

- [Local integration checkpoint](INTEGRATION-CHECKPOINT.md) — initial local integration and its then-current limits.
- [Container validation](CONTAINER-VALIDATION-CHECKPOINT.md), [simulator readiness diagnosis](SIMULATOR-READINESS-DIAGNOSIS.md), [simulator follow-up](SIMULATOR-ACCEPTANCE-FOLLOWUP.md) and [bounded Klipper diagnostics](KLIPPER-CI-DIAGNOSTICS.md) — separate experiments; they record the startup failures that were later addressed in [#139](https://github.com/bloodf/Open3DFarmManager/pull/139).
- [PostgreSQL sessions](POSTGRES-SESSIONS-CHECKPOINT.md), [pairing persistence](PAIRING-PERSISTENCE-CHECKPOINT.md), [pairing proof](PAIRING-PROOF-CHECKPOINT.md) and [credential issuance](CONNECTOR-CREDENTIAL-ISSUANCE-CHECKPOINT.md) — isolated database behaviours, not authenticated end-to-end acceptance.
- [Browser keys](BROWSER-KEY-CHECKPOINT.md), [frontend accessibility](FRONTEND-ACCESSIBILITY-CHECKPOINT.md), [HTTP telemetry](HTTP-TELEMETRY-CHECKPOINT.md) and [integration queue](IMPLEMENTATION-QUEUE.md) — component and mock/loopback evidence, not a complete product flow.

## Publication and hardware gates

Track work as local, tested, validated, published or merged, with the exact commit or PR head. Review the immutable publication diff for private material and license obligations. Required current-head checks, review resolution and repository protections still apply. Deployment, DNS and credential changes, and physical-printer tests remain separately authorized actions.

Print-library storage modes, retention, compatibility and replay are specified
in [PRINT-LIBRARY.md](PRINT-LIBRARY.md).
