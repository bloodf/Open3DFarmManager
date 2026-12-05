# Independent review of the exact CFS slot plan

## Decision

**Needs-correction.** The target-resolution design is conservative and suitable for further bounded design work, but its confirmation contract is incomplete. Correct that contract before treating the plan as ready for dependent code. This review supplies the independent review required by #992; it does not authorize implementation, activation, publication, opt-in changes or hardware use.

Reviewed plan: `a88a71db59b136982e191301dabaf607e87da7d6`, `docs/architecture/creality-cfs-exact-slot-control.md`. Independently inspected code: `49c4c572ad4343a97ef875b68c6aaa07cd9c36f2`. A path-limited Git diff between those revisions was empty for the schema, signing, Creality filament parser/driver, dispatcher, API authority, WebRTC session and UI utility paths listed below. The telemetry decoder differs in job-state/error handling; its material-pair construction is unchanged. This is a review of committed code and a proposed contract, not a claim that the proposal is implemented. The prerequisite identity report was also read from `44f63a6280f66e32c3a3c869b4df28cd2c2bb891`.

## Required correction: correlate exact-target effect confirmation

The proposed signed args contain only `{ "cfs_target": "<reference>" }`. However, `packages/connector/src/creality/control-driver.ts:169` constructs a filament effect from `actionArgs.tray`. `packages/connector/src/control/pause-dispatcher.ts:137` requires the effect tray to be an integer 0–15 or null; its load effect matcher at line 222 compares `effect.tray === args.tray`. The plan's bounded ownership list omits this shared confirmation contract.

Concrete counterexample, traced through the code rather than executed: an authorized exact reference resolves to pair `2:1`, the frame is sent once, and a newer report contains feed state 3. With the proposed original args and unchanged effect construction, the effect has `tray: undefined`. The dispatcher rejects that observation and retains an unknown outcome. Changing only the driver to report its internally derived tray 5 still fails the match against the original signed args, whose tray is absent. Thus the fresh completion report cannot traverse the existing confirmation boundary under either straightforward implementation.

The correction must define how the resolved exact target correlates with the original signed command throughout driver effect production, strict observation validation and dispatcher matching. Explicitly include those files in later bounded ownership and acceptance conditions. Preserve existing numeric callers and unload behavior. Do not mutate the signed args into numeric args, loosen observation validation, compare two absent values, accept any feed completion as slot identity proof, or substitute delivery acknowledgement for effect evidence. Add a literal synthetic acceptance case for valid exact-target completion and cases for mismatched, missing and stale effect evidence. Unsupported firmware evidence must still leave the result unknown; a sent unknown command must never be retried automatically. No new command kind or scope is needed or approved by this finding.

This is a compatibility and plan-completeness finding. The current strict dispatcher fails closed in the counterexample; this review does not claim an existing false-success vulnerability.

## Findings at the other boundaries

- **Generic command schema and signing.** `packages/farm-protocol/src/control-actions.ts:531` currently accepts only a strict optional numeric tray for load, including AMS HT IDs 128–135. Unload uses a strict empty object. A strict union inside the existing load args can retain both existing forms without adding an action. `command-v2.ts:39`, `:52` and `:85` validate and canonicalize those args for both signed and unsigned forms. Its 8192-byte wire, 5000-ms lifetime, depth 4 and 32-value decode limits remain applicable. An old peer rejects the new args safely. Capability advertisement alone must not imply support for them, and rejection must not cause numeric fallback or retry.
- **Source-qualified fresh targeting.** `creality/control-driver.ts:244` requires `cfsFeed`, requests a newer `boxsInfo` frame, rechecks current binding and feed state, then builds the command. A newer frame proves neither complete topology nor physical continuity. The plan correctly adds both as prerequisites, binds references to current authority and connection context, and invalidates them on partial, stale, changed or ambiguous data. The existing parser is reusable only after those stricter checks.
- **Exact pair despite reorder, holes and duplicates.** `creality/filament.ts:49` excludes non-CFS boxes, sorts CFS IDs and assigns four numeric positions per box. With external box 0 and CFS boxes 1 and 2, tray 5 addresses `2:1`; making box 0 CFS changes tray 5 to `1:1`. The plan explicitly rejects this remapping and keeps holes. It requires unique qualified identities, rejects cross-type collisions and replacement with reused IDs, and permits reorder equivalence only under qualified stable identity. Array position and a snapshot hash are insufficient. These are proposed acceptance conditions, not existing completeness guarantees.
- **UI material identity.** `creality/index.ts:182` emits a pair string while omitting box type. `runtime/creality-collection.ts:66` forwards materials; `farm-protocol/src/state.ts:275` has no exact-reference field. `apps/farm/app/utils/farm-macros.ts:26` recognizes station/AMS targets rather than qualifying CFS pairs. The proposed bounded observation field and opaque forwarding address that loss without interpreting a UI index as a physical slot. Source qualification must precede issuance. No picker activation is approved.
- **Authorization and refusals.** The plan retains owner opt-in, supported model/feed state checks, existing signatures, replay protection and refusal reasons. `control/pause-dispatcher.ts:954` verifies the signed command; `webrtc/pause-control-session.ts:151` checks the transport/farm/agent/assignment/account binding. `runtime/api-command.ts:283` rechecks expiry, signed scope, grant revocation and offline freshness before send. A reference is only a selector within that authority, never a grant. Browser WebRTC-only transport and issuer-signed owner-scoped API commands remain prerequisites; no transport fallback is proposed.
- **Uncertainty.** `creality/control-driver.ts:154` requires a post-send feed-state observation rather than a delivery ACK. Its single-attempt send at line 315 and the dispatcher's observation/current-context checks preserve unknown outcomes. The plan explicitly retains no automatic retry. Reject any later implementation that removes those checks to make the new target shape appear successful.

## Primary source check and qualification limit

Independently fetched the manufacturer bundle at immutable revision [6262848e302b8c0d593f2b341cd01310aa2f58a1](https://github.com/CrealityOfficial/CrealityPrint/blob/6262848e302b8c0d593f2b341cd01310aa2f58a1/resources/web/deviceMgr/assets/D-MKTaRJ.js). The bounded reads returned 7,638,579 bytes, SHA-256 `d09c6782acc07fda5a844688c1f70169e120eda441d9c9b18974a50ca0839a85`. Named excerpts independently confirm `feedInOrOutMaterial` at character offset 4,233,981 and the `feedMaterial:` and `retractMaterial:` handlers at 6,850,181 and 6,850,806. They send the selected box/material pair and feed/retract values 1/0. No upstream code was executed or copied into implementation.

Those excerpts support wire addressing only. They do not establish a stable physical slot across replacement/reconnect, complete-report semantics or slot-specific confirmation. The plan correctly requires no eligible targets with the evidence currently available. Replacing a box with one reporting the same IDs, type and material metadata is a concrete counterexample to treating equal pair/hash data as physical continuity. Any interpretation that enables targets using that shortcut is rejected. Physical qualification remains unsupported by this review, even after the confirmation correction.

## Reproduction and evidence limits

All shell commands exported `T3CODE_HOME` and the task-provided `ORQ_TMP`, `TMPDIR`, `TMP` and `TEMP`. Disk, clean Git status and worktree inventory were recorded outside the repository before review. Only this report is owned.

The following bounded commands supplied the substantive evidence:

```text
git rev-parse HEAD
  49c4c572ad4343a97ef875b68c6aaa07cd9c36f2
git status --short
  empty at baseline
~/.local/bin/gortex query symbol Cfs --index primary --limit 5 --format json
  exit 1: linked worktree has no bound view
git show a88a71db59b136982e191301dabaf607e87da7d6:docs/architecture/creality-cfs-exact-slot-control.md | head -90
git show 44f63a6280f66e32c3a3c869b4df28cd2c2bb891:docs/architecture/creality-cfs-slot-identity.md | head -35
sed -n '525,568p' packages/farm-protocol/src/control-actions.ts
sed -n '1,100p' packages/farm-protocol/src/command-v2.ts
sed -n '45,83p' packages/connector/src/creality/filament.ts
sed -n '145,192p' packages/connector/src/creality/control-driver.ts
sed -n '230,290p' packages/connector/src/creality/control-driver.ts
sed -n '307,355p' packages/connector/src/creality/control-driver.ts
sed -n '120,145p' packages/connector/src/control/pause-dispatcher.ts
sed -n '211,230p' packages/connector/src/control/pause-dispatcher.ts
sed -n '1190,1265p' packages/connector/src/control/pause-dispatcher.ts
sed -n '945,966p' packages/connector/src/control/pause-dispatcher.ts
sed -n '148,161p' packages/connector/src/webrtc/pause-control-session.ts
sed -n '280,326p' packages/connector/src/runtime/api-command.ts
sed -n '1,47p' apps/farm/app/utils/farm-macros.ts
sed -n '178,190p' packages/connector/src/creality/index.ts
sed -n '64,72p' packages/connector/src/runtime/creality-collection.ts
sed -n '270,295p' packages/farm-protocol/src/state.ts
```

The path-limited `git diff` commands covered all eleven implementation paths cited in the boundary findings; ten were unchanged. The only changed path was `creality/index.ts`, with 40 insertions and four deletions in job-state/error handling. Its diff was read and does not alter material-pair construction. Bounded `rg -n` searches located the symbols above. Two Python `urllib.request.urlopen` reads of the same pinned public bundle used a 40-second timeout and `read(16*1024*1024+1)`, rejecting over-limit data. The first extracted the wire helper; its searches for `feedMaterial(` and `retractMaterial(` returned -1. The second used the correct colon-form handler names and found the offsets above. Only bounded excerpts and their digest were retained locally. The full bundle was never saved.

Gortex was unavailable for this worktree; no reconciliation, indexing or hook changes occurred. This review used bounded text fallback. No synthetic probe, unit test, lint, typecheck, build, integration, browser, e2e or acceptance suite was run. There is no changed executable code to test. Publication gates and final integration/hardware qualification remain pending under repository policy. No service, simulator, container, VM or printer connection was created.

Local evidence comprises baseline inventories, source excerpts and the resource ledger. No task-created process or build output needs cleanup. Retain that bounded evidence for the unresolved confirmation finding. No pre-existing resources or other edits were removed. The final resource audit reported 172 GiB available on the checkout filesystem, 64% used. The baseline was 167 GiB available, 65% used; no cleanup by this task caused that change.
