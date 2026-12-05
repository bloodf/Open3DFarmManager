# Closure review: confirmed spool storage repair

## Verdict

Reviewed the repaired `apps/farm/app/utils/confirmed-spool-storage.ts` against findings F1 to F4 of [the storage review](confirmed-spool-storage-review.md) only. The picker, its callers and the projection were not reviewed.

**F1 to F4 are closed at the storage layer.** Every probed input behaved as the amended design requires: ordinary save and remove still refuse a stale scope, an explicit replace recovers the current scope without any old binding, untouched valid legacy selections survive in a separate unconfirmed map, removed entries never come back, invalid data can be deliberately repaired, prototype-sensitive keys cannot report a persistence that did not happen, and a denied storage stays a failure.

This is a bounded review of one module. It is not a publication authorization, not a merge decision and not project acceptance.

## Pinned artifact

| Item                     | Value                                                                                                |
| ------------------------ | ---------------------------------------------------------------------------------------------------- |
| Reviewed file            | `apps/farm/app/utils/confirmed-spool-storage.ts`                                                     |
| Reviewed blob            | `5e7aedd7b6650074dcb4ae55c5175bd084cbaf16`                                                           |
| Correcting commit        | `1dc393b96f24f9fea75f84adc03700a011f0d748`                                                           |
| Review head              | `751b19346e5d58b11dbc4ecf2bd7116d9d40cd03`                                                           |
| Originally reviewed      | `94fac8323fca5f1e83cd3434dc59346586b4d89d`                                                           |
| Amended design paragraph | `docs/architecture/spool-service-binding-design.md`, blob `c9f6bfd0db5b47f7f9e3c010662a106ec5e0474c` |

The reviewed blob at the review head is byte-identical to the blob at the correcting commit, which is an ancestor of the review head. Nothing in the module changed after the repair.

## Finding status

| Finding                                                    | Status | What closes it                                                                                                                                                                                            |
| ---------------------------------------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1 — a reassigned printer can never be confirmed again     | Closed | `replaceConfirmedSpool` writes a fresh envelope for the caller's live scope with only the target confirmation and an empty unconfirmed map. `saveConfirmedSpool` and `removeConfirmedSpool` still refuse. |
| F2 — the first v2 write hides every untouched slot         | Closed | The first ordinary v2 write imports valid untouched legacy selections into `unconfirmed`, minus the deliberately confirmed or removed target. Legacy is never read again once v2 exists.                  |
| F3 — slot `__proto__` reports `saved` and persists nothing | Closed | `__proto__` is refused as a requested slot, and a raw own `__proto__` key in `slots`, in `unconfirmed` or in a legacy map is refused before schema parsing.                                               |
| F4 — a bad legacy record blocks all v2 writes              | Closed | `replaceConfirmedSpool` does not depend on the preceding read, so it repairs malformed or over-bound v2 and legacy data. Ordinary save and remove still refuse it.                                        |

## Observed behaviour

Each row comes from a literal in-memory probe of the reviewed blob. `a` is a valid scope and `bind` is `{ spoolId: 11, serviceId: <uuid> }`.

| Claim                                                   | Probe                                                                                                              | Observed                                                                                                                                   |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Ordinary save and remove refuse a stale scope           | v2 written under `a`; read, save and remove under a new `assignmentId` and under a new `agentId`                   | `invalid/scope`, `failure/scope`, `failure/scope`; stored bytes unchanged                                                                  |
| Replace recovers the current scope without old bindings | v2 under `a` with two confirmed slots and one pending entry, plus a legacy key; replace under the reassigned scope | `saved` with only the target; the new scope reads `confirmed`; the old scope stays `invalid/scope`; legacy bytes unchanged                 |
| A replaced record is usable                             | ordinary save after a replace, in the new scope                                                                    | `saved` with both slots; the old scope still refuses                                                                                       |
| Untouched valid legacy entries survive separately       | legacy `{"x":11,"y":12}`, save slot `x`                                                                            | `saved` with `slots: { x: bind }` and `unconfirmed: { y: 12 }`; a reload returns the same; a later save keeps `unconfirmed`                |
| Removed entries never resurrect                         | remove `y` after that save, then remove an absent slot                                                             | `unconfirmed` stays empty; the legacy bytes still hold `y` and are never read again                                                        |
| A remove can be the first v2 write                      | legacy `{"ams:0:0":11,"other":12}`, remove `ams:0:0`                                                               | `saved` with `slots: {}` and `unconfirmed: { other: 12 }`; legacy bytes unchanged                                                          |
| An older envelope without `unconfirmed` reads           | v2 without the field, legacy present                                                                               | `confirmed` with an empty `unconfirmed`; legacy is not imported                                                                            |
| Invalid data can be deliberately repaired               | legacy `{"x":0}`, legacy with 18 slots, malformed v2, unknown version, `unconfirmed` with 18 entries               | read `invalid/data`, save and remove `failure/data`, replace `saved`, read after repair `confirmed`                                        |
| Special keys cannot report false persistence            | save, remove and replace with slot `__proto__`                                                                     | all three `failure/data`, and no v2 key is created                                                                                         |
| Stored prototype keys are refused                       | raw own `__proto__` in `slots`, in `unconfirmed`, at the envelope top level and in a legacy map                    | read `invalid/data` in all four; save `failure/data` on the three envelope cases                                                           |
| Other exact keys are preserved                          | slot `constructor`                                                                                                 | `saved`, and readable afterwards as an own slot                                                                                            |
| Bounds hold for both maps                               | `slots` with 18 entries                                                                                            | `invalid/data`, save `failure/data`                                                                                                        |
| Storage denial stays a failure                          | read and write denied; then write denied only                                                                      | read `invalid/read`; save and remove `failure/read`; replace `failure/write`; with only the write denied, save and replace `failure/write` |
| A copied envelope stays out of scope                    | envelope for farm `a` stored under farm `b`'s key                                                                  | read `invalid/scope`, save and remove `failure/scope`                                                                                      |

One boundary moved with the repair. `replaceConfirmedSpool` performs no read, so a storage that denies reads but accepts writes reports `saved`; the probe confirms the envelope is present afterwards, so the report is truthful. This follows from F1 and F4: a repair cannot depend on a read that is expected to fail.

## Limits carried forward

These are inherited from the original review or from the amended design. None is a new finding.

- The module cannot tell which side of a scope mismatch is newer. A caller must recheck the live authenticated assignment and all confirmation evidence before replacing. The function comment repeats this; the module cannot enforce it.
- A replace keeps only the target confirmation. Other confirmed slots and pending legacy entries for that farm and printer key become unknown. They are never resurrected and never grant grams, so this fails toward unknown.
- Legacy bytes are never written, and `SpoolStorage` still has no delete. A v2 key removed outside this module would make the legacy map visible again.
- `readActiveSpoolAssignments` in `slot-spools.ts` still drops only the invalid entries and has no slot count limit, so a person can still see selections that this module calls invalid. This is the second half of F4 and lives outside the reviewed module.
- Preserving pending entries is a storage guarantee. Whether they are shown, and how, belongs to the separately owned caller, which was not reviewed.
- Concurrent tabs remain unprotected: every ordinary write is a read followed by a write, with no change detection.
- A stored record is a selection in this browser. Any script on the same origin, or the person using it, can write it. It is not cryptographic proof that an operator confirmed anything, and not evidence that a spool is physically installed. It grants no command, and nothing in this module sends one. Service replacement that reuses a service UUID remains undetectable.

## Callers

The reviewed module is no longer test-only. `apps/farm/app/utils/active-spool-confirmation.ts` imports read, save, remove and replace, and `apps/farm/app/utils/slot-spools.ts` imports read. Those callers, and the picker they serve, are outside this review.

## Evidence

- Source reading of the reviewed module, its schemas in `packages/farm-protocol/src`, the amended design paragraph, the numeric legacy reader and the caller imports listed above.
- A throwaway in-memory probe of the reviewed blob, imported in place from the checkout: 79 literal checks, no mismatch. Node 24.22.2 with the repository's pinned zod 4.6.7, resolved from the existing install. No repository file was modified to run it.
- Gortex navigation was unavailable: the checkout index is not initialized. Bounded text search was used instead. No index, daemon or service was changed.
- No test suite, lint, typecheck, build, browser, database, container, simulator or hardware run. The unchanged unit test for this module was not replayed. Cross-tab behaviour and real browser storage failures were not exercised.
