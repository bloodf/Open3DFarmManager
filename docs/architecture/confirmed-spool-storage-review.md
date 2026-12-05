# Review: confirmed spool storage

## Verdict

Reviewed SHA: `94fac8323fca5f1e83cd3434dc59346586b4d89d`, file `apps/farm/app/utils/confirmed-spool-storage.ts`, against [the binding design](spool-service-binding-design.md). The in-flight picker and projection were not reviewed.

**Narrow acceptance: the read and refusal side only.** No probed input made a `confirmed` result carry a binding for the wrong farm, printer, assignment or agent, took a binding from legacy data, or fell back to legacy past a present v2 value.

**Not accepted yet as the write primitive for the picker.** F1 blocks confirmation after a legitimate reassignment, and F3 reports `saved` for a binding it did not persist. F2 and F4 need a decision before the picker relies on them.

## Findings

Each "observed" line comes from a literal in-memory probe of the reviewed module. `a` is a valid scope, `b` is `{ spoolId: 11, serviceId: S1 }`.

### F1. A reassigned printer can never be confirmed again (high)

The storage key holds only `farmId` and `printerKey`. The envelope also holds `assignmentId` and `agentId`. `writeSlot` returns the failure of the preceding read, so an envelope from an older assignment refuses every later write.

- Probe: save under `a`, then use `a` with a new `assignmentId`.
- Observed: read `invalid/scope`, save `failure/scope`, remove `failure/scope`.
- Reachable in normal use: revocation keeps the old assignment row, and a new assignment for the same printer key gets a new UUID (`postgres-printer-ownership.ts`). The database allows one _active_ assignment per farm and printer key (migration `0015`), so the key is reused across assignments.

Refusing to reuse the old bindings is correct. Having no way to replace them is not: the design requires an explicit new confirmation, and this API cannot record one. The same applies to `invalid/data`: the design asks for a repair prompt, but no operation can repair. Deleting the v2 key outside the module would bring the legacy map back, and `SpoolStorage` has no delete.

Smallest direction: a separate, explicit replace operation that writes a fresh v2 envelope for the live scope and carries over **no** old slot. Keep `saveConfirmedSpool` and `removeConfirmedSpool` refusing. The module cannot tell which side is newer, because a tab holding a revoked assignment also sees `scope`. The caller must recheck the live assignment before replacing.

The existing test asserts that save and remove refuse a changed assignment or agent. That assertion can stay.

### F2. The first v2 write hides every untouched legacy slot (medium)

- Probe: legacy `{"x":11,"y":12}`, then save slot `x`.
- Observed: read returns `confirmed` with only `x`. Legacy bytes are unchanged, but `y` is no longer returned.
- Probe: legacy `{"y":12}`, then remove a slot that does not exist.
- Observed: read returns `confirmed` with `slots: {}`.

The design says other legacy slots "stay visibly unconfirmed until individually confirmed or removed". It also says a present v2 key is authoritative. With this envelope, the first statement cannot survive a reload. A caller must not work around it by reading the legacy key itself: v2 records no removals, so removed selections would come back.

Nothing is resurrected or granted grams, so this fails toward unknown. It is still a visible loss of the user's other selections. Decide before the picker ships: amend the design to say the first v2 write retires the whole legacy map (and tell the user), or schedule a schema change as its own unit.

### F3. Slot `__proto__` reports `saved` and persists nothing (low)

- Probe: `saveConfirmedSpool(storage, a, '__proto__', b)`.
- Observed: `{ kind: 'saved' }`, and the stored envelope has `slots: {}`.
- Probe: stored v2 with `"slots":{"__proto__":"junk"}`.
- Observed: `confirmed` with `slots: {}`, not `invalid/data`.

`__proto__` passes the 1 to 32 character slot schema. The record parser (zod 4.6.7) silently drops that key, so the `Object.defineProperty` in `writeSlot` has no effect. This contradicts "do not claim persistence" and "reject malformed". Reaching it needs a slot with that name, which no known printer reports.

Smallest direction: refuse the slot `__proto__` on write, and refuse a parsed JSON value whose `slots` has it as an own key, before schema parsing. Add that case to the exact test file.

### F4. A bad legacy record blocks all v2 writes (low)

- Probe: v2 absent, legacy `{"x":0}`, then save a valid binding.
- Observed: read `invalid/data`, save `failure/data`.
- Probe: legacy with 18 valid slots.
- Observed: save `failure/data`.

Legacy is display-only evidence, yet it gates new confirmations, and no operation here can recover. The current numeric reader drops only the bad entries and has no slot count limit, so a user may see selections that this module calls invalid. How often real records exceed these bounds is unknown. The replace operation from F1 would also recover this case.

### F5. Stored assignment and agent UUIDs are case-folded (note)

- Probe: stored `assignmentId` in upper case, lower-case scope.
- Observed: `confirmed`.

`RtcAssignmentRef` lower-cases these two fields, while `farmId` is refused unless already lower case. An upper-case caller scope is refused. It is the same UUID and the writer only emits lower case, so no change is needed.

## Boundaries checked

| Boundary                           | Result at the reviewed SHA                                                                                                                    |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Scope equality                     | All four fields compared after strict parsing. Extra or non-canonical caller fields are refused. A copied envelope is `invalid/scope`.        |
| Present v2, empty or invalid       | Returns before legacy is read. Empty stays `confirmed`; malformed or unknown version stays `invalid`.                                         |
| Legacy enrichment and resurrection | `serviceId` comes only from the caller's binding. Legacy is never written. Removing the last slot leaves an empty v2 envelope.                |
| Unrelated slots                    | Kept between v2 writes (except F3's key, which is never stored). Not kept from legacy: F2.                                                    |
| Local JSON bounds                  | Length and UTF-8 bytes checked before parsing; at most 17 slots; strict objects.                                                              |
| Storage failures                   | A throwing read gives `read`; a throwing write gives `write`. A failed read stops the write. `saved` means `setItem` returned, except for F3. |

## Transitions

| State before             | Read                 | Save or remove                              |
| ------------------------ | -------------------- | ------------------------------------------- |
| No v2, no legacy         | `absent`             | Writes v2 (remove writes an empty envelope) |
| No v2, valid legacy      | `legacy-unconfirmed` | Writes v2 without any legacy entry (F2)     |
| No v2, invalid legacy    | `invalid/data`       | Refused (F4)                                |
| Matching v2              | `confirmed`          | Changes one slot                            |
| Other assignment or farm | `invalid/scope`      | Refused (F1)                                |
| Malformed v2             | `invalid/data`       | Refused, no repair operation (F1)           |
| Read throws              | `invalid/read`       | Refused with `read`                         |

## Callers and their preconditions

At the reviewed SHA and at the review base, no product code imports this module; only its unit test does. Nothing yet enforces the following, so future callers must:

- Pass exactly the four scope fields, taken from the current authenticated assignment, and recheck them immediately before writing.
- Obtain `localStorage` inside a `try`; the property access itself can throw before this module is entered.
- Look up slots with `Object.hasOwn`. A slot name such as `constructor` is valid.
- Compare `serviceId` with current inventory evidence. The module stores it as given and does not check it against any service.
- Enforce one slot per spool if wanted. The module accepts the same spool in several slots.
- Treat concurrent tabs as unprotected: each write is a read then a write, with no change detection.

## Trust limits

A stored record is the user's selection in this browser. Any script on the same origin, or the user, can write it. It is not cryptographic proof that an operator confirmed anything, and not evidence that a spool is physically installed. It grants no command, and nothing in this module sends one. Service replacement that reuses a service UUID remains undetectable, as the design states.

## Evidence

- Source reading of the reviewed module, its schemas, its test file, the design, the current numeric reader and writer, and the assignment storage and migration named above.
- A throwaway in-memory probe on Node 24 with zod 4.6.7, producing the observations above. The module and the schemas it imports are identical at the reviewed SHA and the review base.
- Gortex navigation was unavailable (checkout not bound to a view); bounded text search was used.
- No test suite, lint, typecheck, build, browser or hardware run. Cross-tab behavior and real browser storage failures were not exercised.
