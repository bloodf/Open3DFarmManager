# Independent closure of the exact CFS correlation finding

## Decision

**PASS for design closure only.** The revised plan closes the effect-correlation finding in `73cc382f73d076d246305e5aa79ecf7f6fa9de98`. It defines a continuous contract from the original signed reference, through resolution and effect production, to strict observation parsing and dispatcher matching. It neither mutates signed args nor relies on two absent values matching. The original review remains unchanged.

Reviewed plan: `docs/architecture/creality-cfs-exact-slot-control.md`, last changed in `4e60c4036f759a4f43117556f3df139e9e1c8492`. Independently inspected tree: `674ce5141cffdf6497bc17f08a830ce94f92c769`. This is a source trace of a proposed design, not an executed implementation or a passing hardware qualification. It authorizes no implementation, activation, publication, opt-in change or hardware operation.

## Actual boundary and proposed correction

The current code still cannot accept the proposed exact form. `packages/farm-protocol/src/control-actions.ts:531` accepts only strict optional numeric load args, and `packages/connector/src/creality/filament.ts:95` rejects keys other than `tray`. The original counterexample therefore concerns a future args/resolver change without a corresponding confirmation change, not a currently reachable exact-target command.

At the inspected tree, `creality/control-driver.ts:333` retains `actionArgs = args`; `:154` requires a newer post-send feed-state frame; `:183` constructs a legacy filament effect from `actionArgs.tray`. `control/pause-dispatcher.ts:138` requires that effect's tray to be an integer 0–15 or null, and `:222` compares it with the original args tray. An exact-only args object would yield an invalid undefined tray; substituting derived tray 5 would still fail equality with the absent signed tray. Neither route produces success.

The revised plan's “Confirmation correlation contract” explicitly changes all four links:

1. Strict load args gain the exclusive `{ cfs_target }` variant while preserving `{}` and numeric trays, including 128–135. Unknown keys and mixed forms remain invalid. `command-v2.ts:39`, `:52` and `:85` already validate both signing forms through `ControlArguments` and canonicalize the payload. The plan retains those checks and decode limits.
2. The driver retains the original args, resolves the reference in its qualified context, derives a separate builder-only tray, and records `{ target, tray }` for this attempt. It rereads `actionArgs.cfs_target` and requires equality with the recorded target before emitting an effect. It must also prove completion for that resolved pair and attempt; copying the reference onto a generic feed completion is explicitly insufficient.
3. A separate strict `filament-exact-target` union member requires a present 1–64 ASCII target, integer tray 0–15 and `observedMono`. The legacy member stays strict and unchanged. This is an explicit new discriminant, not relaxed validation of the existing member.
4. The dispatcher branches on the signed args form. Exact args require the exact effect kind and equality between two present target strings. Numeric args require the legacy kind and a numeric args tray. Unload still requires the legacy kind with null tray. The dispatcher need not resolve a reference or infer identity from the tray.

The revised ownership steps 1, 3 and 4 name the args schema, driver, strict observation and matcher, with exact-file acceptance requirements. Driver preparation must remain disabled until the dependent observation/matching change exists. These are future implementation obligations, not completed checks.

## Concrete trace and counterexamples

Use the literal fixture in `tests/node/creality-speed-cfs.test.ts:23`: external box 0, CFS box 2 with material IDs 0 and 1, and CFS box 1 with IDs 0, 1 and 2 (material 1 has empty type). `readCrealityCfsSlots` at `filament.ts:49` filters external boxes, sorts CFS IDs and reserves four positions per box without compressing holes. Thus tray 5 resolves to box 2/material 1. The builder at `:148` returns exactly:

```json
{
  "method": "set",
  "params": { "feedInOrOut": { "boxId": 2, "materialId": 1, "isFeed": 1 } }
}
```

For the proposed path, let the original signed args be `{"cfs_target":"fixture-target-A"}`. Assume qualified identity, completeness, continuity and all existing authorization/context checks; these assumptions are not established by this fixture. Let send time be 100, effect time 110 and receipt time 111, within the configured freshness window and with current assignment, generation and a newer sequence.

| Case                                                                                                            | Required result under the revised contract                                                                                                                                                                              |
| --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reference A resolves uniquely to `2:1`; fresh feed state 3 plus qualified completion for `2:1` and this attempt | Driver emits `{ kind: 'filament-exact-target', target: 'fixture-target-A', tray: 5, observedMono: 110 }`. Strict parsing accepts it; the exact branch compares A with signed A and matches. Signed args retain no tray. |
| Same feed state 3 but completion identifies another pair, attempt or generation                                 | Driver emits no exact effect, even if A can be echoed. Sent result remains `outcome-unknown` / `state-unconfirmed`. Generic state 3 cannot identify the slot.                                                           |
| Valid exact effect names `fixture-target-B` while signed args name A                                            | Strict shape can parse, but target equality fails. Result is unknown, with no retry.                                                                                                                                    |
| ACK only, no completion report, missing effect or unknown/unqualified completion evidence                       | No exact effect and no success. Delivery acknowledgement is insufficient.                                                                                                                                               |
| Effect time 100 or earlier; effect after receipt; effect older than `freshStateMs`; stale receipt/context       | Existing timing or dispatcher freshness/context gates reject confirmation. Result is unknown, with no retry.                                                                                                            |
| Legacy `{ kind: 'filament', tray: 5 }` against exact args                                                       | Wrong effect kind; no match.                                                                                                                                                                                            |
| Exact effect against numeric `{ tray: 5 }`, empty load `{}`, or unload `{}`                                     | No match. Numeric and unload branches require the legacy kind; empty load cannot pass the numeric guard.                                                                                                                |
| Exact effect has missing/null/out-of-range tray, absent/empty/65-character target, or unknown fields            | Strict observation parsing fails; no applied result.                                                                                                                                                                    |
| Numeric `{ tray: 5 }` with fresh legacy tray 5; unload `{}` with fresh legacy null tray                         | Existing matching remains valid under all unchanged timing/context guards. Numeric schema support for 128–135 is preserved; this does not widen the filament effect's 0–15 bound.                                       |
| Box 0 becomes CFS, or identity/topology continuity is uncertain                                                 | Old reference refuses before a frame. Numeric tray 5 would now map to `1:1`, so it cannot serve as the exact identity anchor.                                                                                           |

These are hand-traced literal cases, not synthetic executions. The valid row is conditional on future source-qualified evidence. The mismatching feed-3 row distinguishes physical completion from mere string correlation: the dispatcher trusts a qualified driver effect, so the driver must suppress it when completion belongs elsewhere.

`controlEffectMatches` at `pause-dispatcher.ts:151` rejects missing effects and effects at/before send or after receipt. The dispatcher at `:1207` strictly parses the observation; `:1225` additionally checks freshness, matcher result, assignment, printer key, connection generation, sequence and observation times. Failures finalize unknown with `state-unconfirmed`; the applied branch follows those checks. Signature verification at `:954` precedes matching. The driver at `control-driver.ts:315` permits one attempt, sets `attempted` before planning, and returns `acknowledged: true` only after its wait; that boolean is not a dispatcher effect. The revision retains these boundaries and prohibits automatic retry.

## Reproduction and limits

The review used these bounded source reads at the inspected tree:

```text
git rev-parse HEAD
git log -1 --format='%H %s' -- docs/architecture/creality-cfs-exact-slot-control.md
git show 73cc382f73d076d246305e5aa79ecf7f6fa9de98:docs/architecture/creality-cfs-exact-slot-plan-review.md
sed -n '45,165p' packages/connector/src/creality/filament.ts
sed -n '150,190p' packages/connector/src/creality/control-driver.ts
sed -n '230,350p' packages/connector/src/creality/control-driver.ts
sed -n '120,232p' packages/connector/src/control/pause-dispatcher.ts
sed -n '945,965p' packages/connector/src/control/pause-dispatcher.ts
sed -n '1190,1268p' packages/connector/src/control/pause-dispatcher.ts
sed -n '525,558p' packages/farm-protocol/src/control-actions.ts
sed -n '35,92p' packages/farm-protocol/src/command-v2.ts
sed -n '17,33p' tests/node/creality-speed-cfs.test.ts
sed -n '175,195p' tests/node/creality-speed-cfs.test.ts
```

Gortex navigation was attempted with `gortex query symbol CFS --index primary --limit 5 --format json`. It reported an unbound linked-worktree view. No reconciliation, index, daemon or hook change was made; bounded text reads supplied the evidence. No external source was fetched or independently requalified in this closure.

The plan still lacks qualified physical continuity, complete-report semantics and slot-specific completion evidence. Its eligible-target set therefore remains empty. This PASS closes only the original design-completeness finding; it does not claim any exact-target command currently works. Later code must prove the literal cases through the specified isolated unit harness and strict parsers without weakening existing assertions.

Only this new document is changed. No executable unit test is owned or selected, and no unchanged test is replayed. Formatting and `git diff --check` are the local checks; lint, typecheck and build remain separate native publication gates. Integration, database, security integration, browser, journey, e2e and final acceptance remain deferred. No physical command, connection, service, simulator, VM, container, dependency installation or activation occurred.

The external task ledger records the initial clean Git state, existing worktree inventory and disk baseline. Task resources consist only of that bounded ledger and review evidence; no process or generated build output requires cleanup. Existing resources and other edits are preserved. Final cleanup and disk availability are returned with the commit.
