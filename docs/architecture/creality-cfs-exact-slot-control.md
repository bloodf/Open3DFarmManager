# Exact CFS slot selection for the existing opt-in control

## Decision and prerequisites

Keep Creality CFS load selection unavailable. The smallest proposed correction is a Connector-issued opaque exact-target reference carried in the existing signed `load_filament` args. The Connector resolves that reference against a fresh, complete material report before building a frame. The browser never derives a numeric tray from `box:slot`.

The plan committed as `a88a71db59b136982e191301dabaf607e87da7d6` defined that reference. Independent review `73cc382f73d076d246305e5aa79ecf7f6fa9de98` returned **needs-correction**: the plan defines how a reference resolves to a wire target, but not how the resulting effect is confirmed. `cfs_target` alone is incomplete, because the existing confirmation boundary correlates an effect to `args.tray`. This revision corrects that correlation contract end to end and adds a bounded implementation sequence.

This document is a design only. It creates no operation, command, scope, capability grant, opt-in default or active UI. Existing `cfsFeed: true` remains necessary and insufficient. The existing #992 prerequisite requires independent plan review before any dependent write work; the review above supplied that review and required this correction. A revised plan needs its own independent closure before any dependent code. Nothing here authorizes implementation, publication or hardware use.

Owner approvals already granted for recovery and inventory work do not expand CFS commands. They authorize no load, unload, target reference, capability advertisement or opt-in change. This design adds none of those by itself.

The prerequisite qualification is `creality-cfs-slot-identity.md`, originally committed as `44f63a6280f66e32c3a3c869b4df28cd2c2bb891`. An earlier revision of this document recorded it as absent from the worktree; that statement is now wrong. It is present in the inspected tree as `775db4043e61afc9559f544aaf2d1dd67749747f`, a formatting revision of the same report. Preserve that dependency when integrating the reports. The code inspected for this revision is `b01461f9f5d5d8d768656ed5798ff09bdf683716`.

A further prerequisite is a source-qualified physical identity contract. The pinned manufacturer excerpt proves direct pair addressing. It does not establish that a box ID survives replacement, that a material ID identifies the same physical slot across reconnects, or how to distinguish a replacement reusing those IDs. Without that evidence, the proposed Connector must issue no usable exact target. A snapshot hash, random token, RFID observation, color or unchanged pair cannot prove physical continuity.

## Existing behavior and evidence

`packages/connector/src/creality/index.ts` publishes material slots as `boxId:materialId` but discards box type. `runtime/creality-collection.ts` forwards these observations. `apps/farm/app/utils/farm-macros.ts` recognizes AMS and station slot formats only. It cannot qualify a CFS load target. The ordinary empty load args pass the shared optional-tray schema but fail the Creality required-tray check before a feed frame is built.

`readCrealityCfsSlots` in `packages/connector/src/creality/filament.ts:49` retains only `type === 0` boxes. It sorts their IDs and assigns four numeric positions per box, including material holes. That is an application convention, not a physical addressing rule. In the qualification fixture, external box 0 is excluded, box 1 owns trays 0–3 and box 2 owns trays 4–7. Tray 5 resolves to pair `2:1`. Changing only box 0's type to CFS moves tray 5 to `1:1`, while the public pair strings remain unchanged.

`creality/control-driver.ts` already requests `boxsInfo` after the command begins, waits for a newer frame, checks current binding/state again, and builds from the received report. A newer frame alone does not establish complete topology or physical replacement identity. Those are explicit additional preconditions below.

The confirmation boundary is the part this revision corrects. Read at the inspected revision:

- `packages/connector/src/creality/control-driver.ts:333` stores the original signed args object in `actionArgs`.
- `packages/connector/src/creality/control-driver.ts:183` builds the filament effect from `actionArgs.tray`, or `null` for unload.
- `packages/connector/src/creality/control-driver.ts:154` confirms only from a fresh post-send `feedState` report, never from a delivery acknowledgement.
- `packages/connector/src/control/pause-dispatcher.ts:138` defines the strict `filament` effect member, whose `tray` at `:139` must be an integer 0–15 or `null`.
- `packages/connector/src/control/pause-dispatcher.ts:222` matches a load by `effect.kind === 'filament' && effect.tray === args.tray`, and `:224` matches an unload by `effect.tray === null`.
- `packages/connector/src/control/pause-dispatcher.ts:1207` parses the driver observation strictly; a parse failure, a stale effect or a mismatch finalizes `outcome-unknown` with reason `state-unconfirmed` and does not retry.
- `packages/connector/src/control/pause-dispatcher.ts:954` verifies the command signature before any matching.
- `packages/farm-protocol/src/control-actions.ts:531` defines `load_filament` args as a strict object with an optional numeric tray.

The immutable primary reference is [CrealityOfficial/CrealityPrint at 6262848e302b8c0d593f2b341cd01310aa2f58a1](https://github.com/CrealityOfficial/CrealityPrint/tree/6262848e302b8c0d593f2b341cd01310aa2f58a1). Its [device-manager bundle](https://github.com/CrealityOfficial/CrealityPrint/blob/6262848e302b8c0d593f2b341cd01310aa2f58a1/resources/web/deviceMgr/assets/D-MKTaRJ.js) sends `feedInOrOut` with the selected `boxId`, `materialId` and `isFeed`. The named `feedMaterial` and `retractMaterial` handlers use 1 and 0 respectively. This supports preserving the pair, not inventing a physical numbering conversion. The reference is AGPL-3.0. No upstream implementation is copied. Existing project licenses and MIT notices remain unchanged.

## Proposed contract

Use one additive, bounded observation field on a material record, provisionally named `cfsLoadTarget`. Its value is an opaque Connector-issued reference, at most 64 ASCII characters. It is absent unless all qualification gates pass. It is not authority and contains no private identity in display text. A Connector-local bounded table retains the association between that reference and the qualified material identity. No persistent store or new service is needed.

The proposed load args stay a strict object and gain one alternative form:

```text
load_filament args := { tray?: integer 0..15 | integer 128..135 }   // unchanged; {} still parses
                    | { cfs_target: string, 1..64 ASCII }          // exact form, exactly one key
```

The shared schema keeps accepting `{}` and `{ tray }` exactly as it does today, because other drivers and existing callers depend on that. It does not become permissive: unknown keys, both keys together, a non-string reference, an empty reference and an overlong reference are all rejected. Unload still accepts only `{}` and remains separate. Numeric callers keep their existing contract; a numeric tray does not become an exact CFS UI target. The CFS picker must never fall back to numeric args or `{}` when its target is absent. Other drivers reject the CFS variant.

This extends the schema inside existing args, not the signed envelope or command name. `command-v2.ts` already canonicalizes and signs args and validates them with `ControlArguments`. Both signing and verification must accept the same strict variant. Keep the existing 8192-byte wire, 5000-ms lifetime, depth 4, 32-value and 255-string-character decode limits. A flat 64-character reference stays inside them and avoids a nested identity object. An old peer rejecting the variant leaves load unavailable; it must not cause a numeric fallback or a retry.

The reference resolves only within the current farm, agent, account, printer assignment, capability, transport session and Connector connection generation. Validate actual existing authorization bindings rather than trusting any browser-supplied scope fields. Neither possession of a reference nor a material observation expands an owner grant. API-originated commands retain their existing issuer-signed envelope and owner-scope checks; browser commands remain WebRTC-only. No TURN, HTTP command fallback or automatic retry is introduced.

A target-table entry records the exact qualified box/material pair, source qualification version, physical identity evidence, complete topology revision, observation time from the Connector monotonic clock and the current connection/binding context. References expire no later than the existing applicable observation-freshness limit. Reconnect, rebind, capability/session change, uncertain continuity, source loss, invalid or partial material data, and topology or replacement changes invalidate them. Bound the table to current eligible material records, at most 16 CFS slots per context. Do not retain historical generations as alternate targets.

The browser displays the Connector's label and forwards its reference unchanged. It neither sorts boxes into command order nor parses a pair to construct args. Existing UI availability, accessible selection and freshness rules still apply. No UI component is activated by this design.

## Confirmation correlation contract

This section is the correction required by `73cc382f73d076d246305e5aa79ecf7f6fa9de98`.

### The defect, traced in the inspected code

An authorized exact reference resolves to pair `2:1`, the frame is sent once, and a newer report contains feed state 3. With the proposed original args and unchanged effect construction, the effect at `control-driver.ts:183` has `tray: undefined`, which the strict member at `pause-dispatcher.ts:139` rejects, so the observation parse at `:1207` fails and the result stays `outcome-unknown`. Changing only the driver to report its internally derived tray 5 still fails the matcher at `:222`, because the original signed args carry no tray. The fresh completion report therefore cannot traverse the existing confirmation boundary under either straightforward implementation.

Both variants fail closed. The current strict dispatcher produces an unknown outcome, not a false success; no existing false-success vulnerability is claimed.

### The correlation key

The correlation key is the original signed `cfs_target` string. It is read from the original signed args object at effect production time and compared in the dispatcher against `command.args.cfs_target`, which the signature check at `pause-dispatcher.ts:954` has already verified. The correlation therefore runs from the resolved target, through driver effect production, through strict observation validation, through dispatcher matching, back to the original signed target reference.

The original signed args object is the anchor and is never mutated. The driver may build a separate local object for the existing frame builder, but nothing writes a tray into the signed args, and nothing derives the effect from such a derived copy.

### The four links

1. **Args.** The signed load args retain the legacy numeric or empty form, or carry only `cfs_target`, as defined above. The signed object is passed to the driver unchanged.

2. **Driver effect production.** For the exact form the driver resolves the reference, validates the fresh report, derives the internal tray from that same validated map, and records the pair `{ target, tray }`. Its effect is a new shape that carries the original reference read from `actionArgs.cfs_target`, and the driver requires that read value to equal the recorded target before emitting anything. A fresh post-send feed-done report remains necessary. The exact path additionally requires source-qualified evidence that this completion belongs to the resolved pair in this attempt and connection generation. Echoing the signed reference alongside a generic feed-done report does not establish that fact. If firmware provides no qualified slot-specific completion evidence, the driver emits no exact-target effect and the sent command remains unknown.

3. **Strict observation.** A new strict union member, not an optional field on the legacy member:

   ```text
   { kind: 'filament',                tray: integer 0..15 | null, observedMono }  // unchanged
   { kind: 'filament-exact-target',   target: ASCII string 1..64,
                                       tray: integer 0..15,       observedMono }  // new, strict
   ```

   The exact member requires a non-null bounded tray, so an unload-shaped effect can never satisfy an exact load. The 0–15 bound is not widened. A separate strict member is required because an optional `target` on the legacy member would let a legacy effect carry target data and would make an absent-equals-absent comparison reachable.

4. **Dispatcher matching.** The load case branches on which arg form the signed command used:

   ```text
   case 'load_filament':
     if (Object.hasOwn(args, 'cfs_target'))
       return effect.kind === 'filament-exact-target'
         && typeof effect.target === 'string'
         && effect.target === args.cfs_target
         && Number.isInteger(effect.tray)
         && args.tray === undefined
     return effect.kind === 'filament'
       && typeof args.tray === 'number'
       && effect.tray === args.tray
   ```

   The exact branch compares two present, bounded strings. The legacy branch requires a numeric `args.tray`, so an absent arg can never match an effect; the schema already requires the effect tray to be present, and stating the arg requirement keeps that prohibition explicit. The unload case is unchanged and an exact-target effect must never satisfy it. Every existing timing, freshness, assignment, printer-key, generation and sequence check is unchanged.

### Prohibited shortcuts

Each of these is rejected by this design, and a later implementation that adopts any of them is wrong:

- **No mutation.** Do not write a derived tray into the signed args, and do not re-sign or normalize the command into numeric args.
- **No permissive schema or observation.** Do not loosen the args object, the effect union, the tray bound or the existing timing and context gates to make the new form pass.
- **No absent-equals-absent.** Never treat two absent values as a match, in either branch.
- **No any-feed success.** A feed-done report alone is not slot identity evidence. The effect must still carry the correlated target, and the driver must still emit it only for the resolution that built the frame.
- **No acknowledgement as completion.** `acknowledged: true` is never effect evidence; the existing fresh post-send report requirement stands.
- **No automatic retry.** An uncertain or unknown outcome stays unknown. A sent unknown command is never retried.
- **No new command kind, action, scope, capability advertisement or transport.**

### Why the resolved tray stays in the effect

The dispatcher cannot re-resolve a reference, and it does not treat the effect's tray as identity proof. Keeping the resolved tray preserves the commanded-slot evidence, blocks an unload-shaped or absent-tray effect from satisfying a load, and keeps the existing 0–15 bound enforced on the exact path. The driver remains the trusted producer of that value, exactly as it already is for the legacy effect.

Box and material identifiers are deliberately not added to the effect. The dispatcher cannot verify them against the reference, so they would widen the strict schema without adding enforcement. The exact pair stays in the Connector's target table and its audit record.

### Evidence states

Missing, stale, unqualified or ambiguous evidence never becomes success. Detectable problems before a frame is built are refusals: `invalid-command` for malformed args, `unsupported-action` for an unqualified source, an unmapped model or a disabled opt-in, `state` for expired, changed, incomplete, replaced or ambiguous observations, and `scope` through the existing guards for an authorization mismatch. Anything that cannot be decided before the send, including a missing, mismatched or stale effect, finalizes `outcome-unknown` with reason `state-unconfirmed` and is not retried.

## Connector decision sequence

1. Verify the existing signed envelope, capability, owner scope, transport, assignment, freshness and replay checks. Require the existing `cfsFeed` opt-in and supported idle printer/feed state. Resolve the reference only in that verified context. A cache miss is a refusal, never a lookup by display string.
2. Obtain a fresh complete `boxsInfo` response on the same connection after the existing request. Require source-qualified completeness, exact CFS membership, bounded unique box IDs and material IDs, and physical continuity evidence. Never merge partial frames with old members to manufacture completeness. Missing completeness semantics in the reference means unavailable.
3. Compare the current report's qualified identity and topology with the target-table entry. Reject removal, insertion, type change, duplicated IDs, replacement, or any ambiguous physical identity. A report with unchanged numeric IDs but unprovable replacement continuity is insufficient. Array reordering alone may be ignored only when qualified stable identity proves equivalence.
4. Resolve the exact pair uniquely in the validated current report and require it to be loadable. Reuse the existing slot parser and builder only after identity validation. Derive the numeric tray inside the Connector from this same validated map, verify that the derived tray resolves back to the retained pair, and pass a separate local object holding only that derived tray to the unchanged builder. Never use a browser numeric value for this path, and never write the derived tray into the signed args.
5. Record the correlation pair `{ target, tray }` for this attempt, where `target` is the original signed reference.
6. Recheck current connection, assignment, opt-in, printer/feed state and target validity immediately before returning the frame to the existing dispatcher. Invalidate pending references when relevant source state changes. Produce exactly the existing `feedInOrOut` frame for the qualified pair.
7. After the send, require a fresh post-send feed-done report and source-qualified completion evidence for the resolved pair and this attempt. Revalidate the recorded context and invalidate confirmation on changed or ambiguous topology, identity or connection generation. Produce no exact-target effect if this evidence is missing or unqualified. When qualified, produce the effect with the target re-read from the original signed args and required to equal the recorded target. Preserve current confirmation, uncertainty, replay and refusal behavior. A send with uncertain outcome never triggers an automatic retry.

The existing feed-state allowlist remains 0, 3, 14 and 100. Models `F022` and `F039` remain unsupported. Empty filament type, absent slot and ambiguous unload selection retain their refusals. Return existing structured reasons without leaking private identifiers.

## Why this boundary

Client flattening is impossible to qualify with today's lossy material records. Publishing only the Connector's computed numeric tray also fails because the same number can resolve to a different pair after membership changes. A signed explicit pair plus revision could solve part of this problem, but still needs scoped physical continuity and freshness validation. The opaque reference keeps that state and evidence in the Connector and adds one flat arg. It adds a small bounded in-memory lookup, whose loss safely makes the operation unavailable.

Correlating on the original signed reference, rather than on a derived tray, is what keeps the confirmation honest. A derived tray can be produced by any path inside the driver; the Connector issues the reference, and the issuer signature binds that selected reference to the command. The signature proves command integrity and authority, not physical completion. Source-qualified completion evidence must separately connect the resolved pair to the observed effect. The dispatcher stays generic, strict and driver-agnostic, and gains no resolver.

The token is not a substitute for source qualification. With the evidence inspected here, physical replacement detection and complete-report semantics remain unresolved. Consequently the design's eligible-target set is empty until a reviewed, pinned source contract resolves those facts. Existing opted-in numeric backend callers are not evidence that this UI path is qualified.

## Bounded ownership and implementation sequence

Only this report is owned now. After independent closure of this revised plan, implementation proceeds as separate bounded units, one coherent commit each. Each unit owns the listed paths and must keep every existing assertion in the listed test files. Select tests by exact file path only; never by directory, related-file expansion, name filter, full suite, browser, journey, e2e, integration or acceptance run.

| Step | Owned paths                                                                                                                                | Exact test files to run                                                                                 | Acceptance                                                                                                                                                                                                          |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | `packages/farm-protocol/src/control-actions.ts` (`load_filament` args at `:531`)                                                           | `tests/unit/macro-filament-actions.test.ts`; `tests/unit/control-actions-args.test.ts`                  | `{}`, `{ tray: 0 }` and `{ tray: 15 }` still parse; `{ cfs_target }` parses; both keys, unknown keys, non-string, empty and 65-character references are rejected; unload unchanged.                                 |
| 2    | New `packages/connector/src/creality/cfs-exact-target.ts`; additive gate in `packages/connector/src/creality/filament.ts`                  | New `tests/node/creality-cfs-exact-target.test.ts`; `tests/node/creality-filament.test.ts`              | Pure resolution with a supplied monotonic clock and literal expected values. `supportedCrealityActions()` still excludes load, unload and `feed_cfs_slot`, and the builder still throws without a slot report.      |
| 3    | `packages/connector/src/creality/control-driver.ts`                                                                                        | New `tests/node/creality-cfs-exact-effect.test.ts`                                                      | The signed args object is unchanged after execution; the derived tray appears only in the local builder object and in the effect; the effect appears only after a fresh post-send feed report; exactly one attempt. |
| 4    | `packages/connector/src/control/pause-dispatcher.ts` (schema at `:138`, matcher at `:222`, parse at `:1207`)                               | `tests/node/control-evidence.test.ts`; `tests/node/pause-dispatcher.test.ts`                            | An exact effect correlates only to the same signed reference; mismatched, missing and stale evidence finalize `outcome-unknown` with no retry; legacy numeric and unload matching are unchanged.                    |
| 5    | `packages/farm-protocol/src/command-v2.ts`, only if a demonstrated compatibility issue requires it                                         | `tests/unit/protocol-command-v2-boundaries.test.ts`; `tests/unit/command-v2-signing-boundaries.test.ts` | Canonical encode and decode preserve the exact args inside the existing byte, lifetime, depth, value-count and string-length limits; altered args fail verification.                                                |
| 6    | `packages/connector/src/creality/index.ts`; `packages/connector/src/runtime/creality-collection.ts`; `packages/farm-protocol/src/state.ts` | `tests/node/creality-collection-reference.test.ts`; `tests/node/creality-state-reference.test.ts`       | The bounded observation field appears only for qualified records, is forwarded unchanged, and carries no private identity in display text.                                                                          |
| 7    | `apps/farm/app/utils/farm-macros.ts` and its existing picker and event callers                                                             | `tests/unit/farm-macros-view.test.ts`                                                                   | Separately authorized. Forwards the reference unchanged, never falls back to numeric args or `{}`, and changes no AMS or station behavior. No activation.                                                           |

Step 3 requires a bounded in-process unit harness for driver effect production, with injected reports and a supplied clock, without opening a socket or starting a simulator. Its new exact test file must exercise the driver path, rather than restating the matcher. If that cannot be isolated within the listed ownership, revise the bounded plan before coding. The existing `tests/node/creality-speed-cfs.test.ts` starts a simulator, and `tests/node/pause-dispatch-driver-integration.test.ts` exercises integration resources. Both remain deferred under project policy. Steps 3 and 4 form one dependent confirmation contract: step 3 prepares effect production without enabling it, then step 4 adds strict parsing and matching. Neither step activates commands or advertises exact-target support.

Adding an args form and an observation member also touches documented command policy. The drift gate `tests/node/docs-drift-command-security.test.ts` reads `docs/COMMAND-SECURITY.md` and `docs/fullfarmmanager/DRIVER-EVIDENCE.md`. When step 1 changes the accepted `load_filament` args, update the `load_filament` arguments cell in `docs/COMMAND-SECURITY.md` and run that exact drift file. Do not edit either document from this report; neither is owned here.

Do not combine this work with unload redesign, Spoolman identity, new scopes, model expansion or a general material schema rewrite.

## Literal no-hardware unit acceptance

These are acceptance requirements for later implementation, not checks claimed complete here. Exercise real parsers, resolvers, schemas, matchers and frame builders with synthetic data and a supplied monotonic clock. Invoke no socket, driver connection, printer discovery, simulator or physical command. Assert literal expected values rather than reproducing the mapping algorithm in test code.

| Synthetic case                                                                                                                                  | Required result                                                                                                                                                       |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Complete qualified fixture with external box 0, CFS box 1 and CFS box 2; select pair `2:1`                                                      | Exact args contain only the Connector reference. Resolution builds exactly `{"method":"set","params":{"feedInOrOut":{"boxId":2,"materialId":1,"isFeed":1}}}`.         |
| Valid exact-target completion: frame sent once, fresh post-send feed state 3 plus qualified completion evidence for pair `2:1` and this attempt | Effect is `{ kind: 'filament-exact-target', target: <the signed reference>, tray: 5, observedMono }` and the dispatcher matches it against the original signed args.  |
| Same completion, but the effect target differs from the signed reference                                                                        | No match. Result is `outcome-unknown` with reason `state-unconfirmed`.                                                                                                |
| No fresh post-send feed report, or an effect older than the send or beyond the freshness limit                                                  | No effect or no match. Result is `outcome-unknown` and the command is not retried.                                                                                    |
| Legacy effect `{ kind: 'filament', tray: 5 }` against exact-target args                                                                         | No match. A legacy effect never correlates with an exact-target command.                                                                                              |
| Exact-target effect against numeric args, or against `{}`                                                                                       | No match. Two absent values are never compared.                                                                                                                       |
| Exact-target effect with `tray: null`, a tray above 15, or an empty or 65-character target                                                      | Strict observation parse fails. Result is `outcome-unknown`.                                                                                                          |
| Unload `{}` with an exact-target effect                                                                                                         | No match. Unload still requires `{ kind: 'filament', tray: null }`.                                                                                                   |
| Driver execution with a derived internal tray                                                                                                   | The signed args object is byte-identical before and after execution and contains no `tray`; the derived tray appears only in the local builder object and the effect. |
| Same displayed pairs but box 0 changes from external to CFS                                                                                     | Old reference refuses with no frame, even though numeric tray 5 now resolves elsewhere.                                                                               |
| Hole `1:1` has empty type; pair `2:1` exists                                                                                                    | Hole remains unavailable. It never compresses later slots into earlier indices.                                                                                       |
| Duplicate CFS box ID or duplicate material ID; external/CFS identity collision                                                                  | No exact target and no frame. Generic telemetry acceptance must not override stricter command qualification.                                                          |
| Missing `materialBoxs`, partial report, timeout, stale observation or unknown completeness                                                      | No target or refusal before frame construction. A recent partial frame cannot refresh old identity.                                                                   |
| Box replacement reuses the same IDs and material metadata                                                                                       | Refuse unless pinned source evidence independently establishes the same physical identity. An equal hash is insufficient.                                             |
| Correct reference with wrong assignment, account, agent, capability, transport or generation                                                    | Existing authorization or target-context refusal, no frame. Copying another printer's reference cannot authorize it.                                                  |
| Reference absent, expired, invalidated, replayed, malformed, or sent with `tray`                                                                | No fallback to numeric or first slot. Strict schema or existing replay/context guard refuses.                                                                         |
| Unsupported source/model, `cfsFeed` false, busy feed state, reconnect while awaiting report                                                     | No frame. Existing opt-in and safety gates remain mandatory.                                                                                                          |
| Valid exact-target args are altered after signing                                                                                               | Existing signature verification refuses. Canonical encode/decode preserves valid args within current limits.                                                          |
| No physically qualified source, even with a valid pair report                                                                                   | All CFS UI load choices remain unavailable.                                                                                                                           |
| Existing numeric AMS/station args and unload `{}`                                                                                               | Existing schema and behavior remain unchanged; unloading does not qualify load selection.                                                                             |
| Generic feed state 3 or delivery ACK, without qualified completion evidence for the resolved pair and attempt                                   | No exact-target effect. A sent command remains `outcome-unknown`, without retry.                                                                                      |
| Post-send topology, identity or generation changes, or completion evidence for a different pair                                                 | No exact-target effect and no success, even if the original reference is echoed.                                                                                      |

## Evidence and limitations of this report

This revision is documentation only. No implementation file was changed, and no unit test, lint, typecheck, build, integration, browser, journey, e2e or acceptance suite was run. A documentation-only change to `docs/architecture/` owns no executable unit test, so no test file was selected or executed; the drift gate named above reads two other documents and was not run because neither is touched here.

During the inherited revision, Gortex navigation was attempted once and failed: `gortex query symbol readCrealityCfsSlots --index primary --limit 5 --format json` returned `Error: search_symbols: context deadline exceeded`. No index, daemon, hook or configuration was changed, and no second writer was started. Bounded text reads of exact file ranges and local Git history supplied the evidence instead.

The inherited revision records that every code claim above was read at `b01461f9f5d5d8d768656ed5798ff09bdf683716` in the paths and line numbers cited. The counterexample in the confirmation section was traced by reading the driver, the observation schema, the matcher and the dispatcher's parse and finalize path; it was not executed. All four named revisions were confirmed as ancestors of the inspected head, and `44f63a6280f66e32c3a3c869b4df28cd2c2bb891` was confirmed as an ancestor of `775db4043e61afc9559f544aaf2d1dd67749747f`, which is why the identity report is present here as a formatting revision of the original.

Physical qualification remains unsupported. No eligible exact target exists with the evidence available, so the design's target set stays empty and no UI choice is enabled. No publication occurred and required publication gates remain separate. Integration, database, security integration, browser, journey, e2e and final acceptance checks remain deferred under project policy.

Recovery review retained the inherited correction and read the independent findings directly from committed `73cc382f73d076d246305e5aa79ecf7f6fa9de98`. The current Gortex attempt reported an unbound linked-worktree view; no reconciliation or indexing was performed. Bounded reads confirmed the driver effect, strict observation and matcher. The revision now explicitly requires qualified slot-specific completion evidence, distinguishes Connector issuance from issuer signing, and defers simulator and integration files in the proposed implementation sequence.

The inherited evidence step failed before any check ran because its shell tried to execute `Static` as a command. Reproduction uses executable documentation checks instead: `git diff --check b01461f9f5d5..HEAD` and `prettier --check docs/architecture/creality-cfs-exact-slot-control.md` using the existing repository formatter. The worktree-local formatter was absent, so the existing repository formatter was reused without installing dependencies. Check results are reported with the recovery commit. No executable unit test is owned by this documentation change. Native publication gates retain lint, typecheck and build ownership.
