# Exact CFS slot selection for the existing opt-in control

## Decision and prerequisites

Keep Creality CFS load selection unavailable. The smallest proposed correction is a Connector-issued opaque exact-target reference carried in the existing signed `load_filament` args. The Connector resolves that reference against a fresh, complete material report before building a frame. The browser never derives a numeric tray from `box:slot`.

This document is a design only. It creates no operation, command, scope, capability grant, opt-in default or active UI. Existing `cfsFeed: true` remains necessary and insufficient. The existing #992 prerequisite requires independent plan review before any dependent write work. This report does not satisfy that independent review or grant permission for implementation, publication or hardware use.

The prerequisite qualification is `creality-cfs-slot-identity.md`, recovered from committed revision `44f63a6280f66e32c3a3c869b4df28cd2c2bb891`. It is absent from this worktree's current tree. Preserve that dependency when integrating the reports. The source inspected here is repository revision `80ab96762690197c34ffba75b293e062d27b65e9`.

A further prerequisite is a source-qualified physical identity contract. The pinned manufacturer excerpt proves direct pair addressing. It does not establish that a box ID survives replacement, that a material ID identifies the same physical slot across reconnects, or how to distinguish a replacement reusing those IDs. Without that evidence, the proposed Connector must issue no usable exact target. A snapshot hash, random token, RFID observation, color or unchanged pair cannot prove physical continuity.

## Existing behavior and evidence

`packages/connector/src/creality/index.ts` publishes material slots as `boxId:materialId` but discards box type. `runtime/creality-collection.ts` forwards these observations. `apps/farm/app/utils/farm-macros.ts` recognizes AMS and station slot formats only. It cannot qualify a CFS load target. The ordinary empty load args pass the shared optional-tray schema but fail the Creality required-tray check before a feed frame is built.

`readCrealityCfsSlots` in `packages/connector/src/creality/filament.ts` retains only `type === 0` boxes. It sorts their IDs and assigns four numeric positions per box, including material holes. That is an application convention, not a physical addressing rule. In the qualification fixture, external box 0 is excluded, box 1 owns trays 0–3 and box 2 owns trays 4–7. Tray 5 resolves to pair `2:1`. Changing only box 0's type to CFS moves tray 5 to `1:1`, while the public pair strings remain unchanged.

`creality/control-driver.ts` already requests `boxsInfo` after the command begins, waits for a newer frame, checks current binding/state again, and builds from the received report. A newer frame alone does not establish complete topology or physical replacement identity. Those are explicit additional preconditions below.

The immutable primary reference is [CrealityOfficial/CrealityPrint at 6262848e302b8c0d593f2b341cd01310aa2f58a1](https://github.com/CrealityOfficial/CrealityPrint/tree/6262848e302b8c0d593f2b341cd01310aa2f58a1). Its [device-manager bundle](https://github.com/CrealityOfficial/CrealityPrint/blob/6262848e302b8c0d593f2b341cd01310aa2f58a1/resources/web/deviceMgr/assets/D-MKTaRJ.js) sends `feedInOrOut` with the selected `boxId`, `materialId` and `isFeed`. The named `feedMaterial` and `retractMaterial` handlers use 1 and 0 respectively. This supports preserving the pair, not inventing a physical numbering conversion. The reference is AGPL-3.0. No upstream implementation is copied. Existing project licenses and MIT notices remain unchanged.

## Proposed contract

Use one additive, bounded observation field on a material record, provisionally named `cfsLoadTarget`. Its value is an opaque Connector-issued reference, at most 64 ASCII characters. It is absent unless all qualification gates pass. It is not authority and contains no private identity in display text. A Connector-local bounded table retains the association between that reference and the qualified material identity. No persistent store or new service is needed.

The proposed load args are a strict union of the existing numeric form and `{ "cfs_target": "<reference>" }`. Reject both fields together, unknown keys, malformed or overlong references. Unload still accepts only `{}` and remains separate. Numeric callers keep their existing contract; a numeric tray does not become an exact CFS UI target. The CFS picker must never fall back to numeric args or `{}` when its target is absent. Other drivers reject the CFS variant.

This extends the schema inside existing args, not the signed envelope or command name. `command-v2.ts` already canonicalizes and signs args and validates them with `ControlArguments`. Both signing and verification must accept the same strict variant. Keep the existing 8192-byte, depth, value-count and 5000-ms envelope limits. The flat reference avoids introducing a nested identity object or relaxing those limits. An old peer rejecting the variant leaves load unavailable.

The reference resolves only within the current farm, agent, account, printer assignment, capability, transport session and Connector connection generation. Validate actual existing authorization bindings rather than trusting any browser-supplied scope fields. Neither possession of a reference nor a material observation expands an owner grant. API-originated commands retain their existing issuer-signed envelope and owner-scope checks; browser commands remain WebRTC-only. No TURN, HTTP command fallback or automatic retry is introduced.

A target-table entry records the exact qualified box/material pair, source qualification version, physical identity evidence, complete topology revision, observation time from the Connector monotonic clock and the current connection/binding context. References expire no later than the existing applicable observation-freshness limit. Reconnect, rebind, capability/session change, uncertain continuity, source loss, invalid or partial material data, and topology or replacement changes invalidate them. Bound the table to current eligible material records, at most 16 CFS slots per context. Do not retain historical generations as alternate targets.

The browser displays the Connector's label and forwards its reference unchanged. It neither sorts boxes into command order nor parses a pair to construct args. Existing UI availability, accessible selection and freshness rules still apply. No UI component is activated by this design.

## Connector decision sequence

1. Verify the existing signed envelope, capability, owner scope, transport, assignment, freshness and replay checks. Require the existing `cfsFeed` opt-in and supported idle printer/feed state. Resolve the reference only in that verified context. A cache miss is a refusal, never a lookup by display string.
2. Obtain a fresh complete `boxsInfo` response on the same connection after the existing request. Require source-qualified completeness, exact CFS membership, bounded unique box IDs and material IDs, and physical continuity evidence. Never merge partial frames with old members to manufacture completeness. Missing completeness semantics in the reference means unavailable.
3. Compare the current report's qualified identity and topology with the target-table entry. Reject removal, insertion, type change, duplicated IDs, replacement, or any ambiguous physical identity. A report with unchanged numeric IDs but unprovable replacement continuity is insufficient. Array reordering alone may be ignored only when qualified stable identity proves equivalence.
4. Resolve the exact pair uniquely in the validated current report and require it to be loadable. Reuse the existing slot parser and builder only after identity validation. If the builder still requires a numeric tray, derive it inside the Connector from this same validated map, verify that it resolves to the retained pair, and pass it directly to the existing builder. Never use a browser numeric value for this path.
5. Recheck current connection, assignment, opt-in, printer/feed state and target validity immediately before returning the frame to the existing dispatcher. Invalidate pending references when relevant source state changes. Produce exactly the existing `feedInOrOut` frame for the qualified pair. Preserve current confirmation, uncertainty, replay and refusal behavior. A send with uncertain outcome never triggers an automatic retry.

The existing feed-state allowlist remains 0, 3, 14 and 100. Models `F022` and `F039` remain unsupported. Empty filament type, absent slot and ambiguous unload selection retain their refusals. Suggested refusal categories reuse `invalid-command` for malformed args, `unsupported-action` for unqualified source/model or disabled opt-in, `scope` for authorization mismatch through existing guards, and `state` for expired, changed, incomplete or ambiguous observations. Return existing structured reasons without leaking private identifiers.

## Why this boundary

Client flattening is impossible to qualify with today's lossy material records. Publishing only the Connector's computed numeric tray also fails because the same number can resolve to a different pair after membership changes. A signed explicit pair plus revision could solve part of this problem, but still needs scoped physical continuity and freshness validation. The opaque reference keeps that state and evidence in the Connector and adds one flat arg. It adds a small bounded in-memory lookup, whose loss safely makes the operation unavailable.

The token is not a substitute for source qualification. With the evidence inspected here, physical replacement detection and complete-report semantics remain unresolved. Consequently the design's eligible-target set is empty until a reviewed, pinned source contract resolves those facts. Existing opted-in numeric backend callers are not evidence that this UI path is qualified.

## Bounded ownership for later work

Only this report is owned now. After independent plan review, implementation would need separate bounded ownership for these existing boundaries:

- Connector observation production and forwarding in `creality/index.ts` and `runtime/creality-collection.ts`, plus a small pure qualification/reference resolver beside `creality/filament.ts`. Parsing must not turn generic telemetry into authority.
- Material observation schema in `packages/farm-protocol/src/state.ts` and the strict load variant in `control-actions.ts`. The signed args plumbing in `command-v2.ts` changes only if a demonstrated compatibility issue requires it.
- Enforcement in `creality/control-driver.ts`, retaining the existing dispatcher, authorization, binding and uncertainty checks. No new transport or action advertisement.
- A later, separately authorized UI consumer in `farm-macros.ts` and its existing picker/event callers. It must forward exact target args without changing AMS or station behavior. Activation is outside this report and remains blocked on qualification.

Do not combine this work with unload redesign, Spoolman identity, new scopes, model expansion or a general material schema rewrite.

## Literal no-hardware unit acceptance

These are acceptance requirements for later implementation, not checks claimed complete here. Exercise real parsers, resolvers, schemas and frame builders with synthetic data and a supplied monotonic clock. Invoke no socket, driver connection, printer discovery, simulator or physical command. Assert literal expected values rather than reproducing the mapping algorithm in test code.

| Synthetic case                                                                               | Required result                                                                                                                                               |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Complete qualified fixture with external box 0, CFS box 1 and CFS box 2; select pair `2:1`   | Exact args contain only the Connector reference. Resolution builds exactly `{"method":"set","params":{"feedInOrOut":{"boxId":2,"materialId":1,"isFeed":1}}}`. |
| Same displayed pairs but box 0 changes from external to CFS                                  | Old reference refuses with no frame, even though numeric tray 5 now resolves elsewhere.                                                                       |
| Hole `1:1` has empty type; pair `2:1` exists                                                 | Hole remains unavailable. It never compresses later slots into earlier indices.                                                                               |
| Duplicate CFS box ID or duplicate material ID; external/CFS identity collision               | No exact target and no frame. Generic telemetry acceptance must not override stricter command qualification.                                                  |
| Missing `materialBoxs`, partial report, timeout, stale observation or unknown completeness   | No target or refusal before frame construction. A recent partial frame cannot refresh old identity.                                                           |
| Box replacement reuses the same IDs and material metadata                                    | Refuse unless pinned source evidence independently establishes the same physical identity. An equal hash is insufficient.                                     |
| Correct reference with wrong assignment, account, agent, capability, transport or generation | Existing authorization or target-context refusal, no frame. Copying another printer's reference cannot authorize it.                                          |
| Reference absent, expired, invalidated, replayed, malformed, or sent with `tray`             | No fallback to numeric or first slot. Strict schema or existing replay/context guard refuses.                                                                 |
| Unsupported source/model, `cfsFeed` false, busy feed state, reconnect while awaiting report  | No frame. Existing opt-in and safety gates remain mandatory.                                                                                                  |
| Valid exact-target args are altered after signing                                            | Existing signature verification refuses. Canonical encode/decode preserves valid args within current limits.                                                  |
| No physically qualified source, even with a valid pair report                                | All CFS UI load choices remain unavailable.                                                                                                                   |
| Existing numeric AMS/station args and unload `{}`                                            | Existing schema and behavior remain unchanged; unloading does not qualify load selection.                                                                     |

Extend only exact affected test files, preserving every existing assertion. Likely boundaries include `tests/node/creality-speed-cfs.test.ts`, `tests/unit/protocol-command-v2-boundaries.test.ts`, the affected `control-actions.test.ts` file and `tests/unit/farm-macros-view.test.ts`. A new pure resolver should have one explicit test file. Choose exact paths from the final changed files, not this candidate list. Confirm each runner loads only named files. No directory, related, full suite, browser, e2e, integration or final acceptance run is authorized here.

## Evidence and limitations of this report

Gortex navigation failed because this linked worktree has no bound view. Bounded text reads and local Git history supplied the evidence. No index, daemon, hook or configuration changed.

A bounded HTTPS fetch of the pinned manufacturer bundle first exceeded a 4 MB cap. A single retry capped at 16 MB read 7,638,579 bytes and inspected excerpts around the three named feed functions. No source checkout or upstream execution occurred.

A direct Node synthetic probe imported the real `readCrealityCfsSlots` and `buildCrealityFilamentCommand` only. Its initial changed-membership assertion expected a frame for an empty slot and correctly received a refusal. The corrected probe asserted the changed map entry directly. Nine literal assertions passed: exact tray-5 frame, changed tray-5 identity, three invalid args, empty and absent slots, duplicate box IDs, and missing report. This verifies current pure behavior only, not the proposed reference resolver or physical identity.

No implementation, UI, transport, service, simulator or hardware was exercised. Lint, typecheck and build were not run or claimed. No publication occurred. Required publication gates remain separate. Integration, database, security integration, browser, journey, e2e and final acceptance checks remain deferred under project policy.
