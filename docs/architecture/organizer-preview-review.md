# Organizer preview and plan digest review

## Scope and result

Reviewed `cb5f20819f3b1a5e9f95c74b574ce47fccd2d39e`, specifically `apps/farm/server/utils/library/organizer.ts` and `packages/shared/src/print-file/3mf-arrange.ts`, against the [final design](../roadmap/organizer-application-design.md#plan-digest-private) and [verified-source contract](organizer-source-verification.md). Both reviewed files and the source-registry implementation match that pin in the review checkout.

No concrete accepted-input counterexample was found in this bounded review. There is no proposed product correction. This conclusion covers preview composition and digest binding only. It does not approve publication, a result writer, a route, save authority, hardware behavior or full-project acceptance.

## Contract checks

| Contract | Evidence at the reviewed source pin | Assessment |
| --- | --- | --- |
| Verified original only | `organizer.ts:344`, `:389`; `organizer-source.ts:374`, `:395` | The facade obtains facts through registry membership and reads the owned snapshot. It accepts no caller ZIP reader, hash assertion, transform or registration callback. Fabricated and disposed tokens cannot supply bytes. |
| Range adaptation | `organizer.ts:290`; `organizer-source.ts:32`, `:395`; `3mf-plate-model.ts:50` | A reader request is capped at the existing 64 MiB part limit. Requests above the source's 4 MiB range ceiling are assembled into one bounded buffer through sequential ranges of at most 4 MiB. Every piece uses the real registry reader, preserving its membership, lifecycle, size and complete-read checks. This is bounded part allocation, not constant-memory planning. |
| Real composition | `organizer.ts:404`, `:414`, `:419` | The actual strict `readPlateModel` result enters the actual `planPlateArrangement`. Source failures retained by the adapter override the reader's collapsed archive refusal. Source facts are checked again before placement. No injected planner or fabricated proposal is used. |
| Canonical binding | `organizer.ts:51`, `:108`, `:137`, `:191`, `:202` | The domain prefix and fixed schema bind source SHA-256, apply profile, algorithm, selected plate and count, normalized choices, bed, origin, grid resolution, effective spacing and source, blocked rectangles, and each selected build index, turns and serialized transform. Keys sort, array order remains significant, finite numbers use ECMAScript text and negative zero becomes zero. Unexpected or missing fields refuse canonicalization. |
| Public summary | `organizer.ts:354`; `3mf-arrange.ts:34`, `:49` | Explicit copies expose identity, turns, plate-frame before/after bounds, bed, plate/count, effective spacing and opaque digest. Transforms, XML spans, edit lists, raw bytes, source handles and version IDs are absent. The digest grants no authority. |
| Typed refusals | `organizer.ts:65`, `:396`, `:410`, `:424`; `3mf-arrange.ts:63`, `:113` | Expected source, reader, placement and canonicalization failures produce the discriminated refusal shape with pt-BR reasons, without a partial proposal. Unexpected programming exceptions are not claimed to be domain refusals. |

The transform serialization uses matrix indices `0,4,8,1,5,9,2,6,10,3,7,11`, matching the design's 3MF transform order. Proposal bounds subtract the plate origin while the digest retains the origin and full transforms. The source digest already binds identity and archive metadata omitted from the per-item digest records. No additional public source identifier is needed for this preview contract.

## Cancellation and limits

The snapshot adapter forwards cancellation for each range and checks between chunks. The facade checks before composition, after reading and after placement; the planner also polls the supplied signal. The planner is synchronous with a default search budget of 16,777,216 steps, not a wall-clock timeout. A timer or request-abort callback queued on the same event loop cannot run during placement, and the immediately following synchronous check does not itself yield to deliver it. There is no claim of prompt interruption, background execution or bounded elapsed time.

Preview returns no output stream and performs no persistence. A later save must open its own verified original, recompute and compare the reviewed digest, retain private edits, independently check the result and enforce its final pre-commit cancellation point. Those obligations remain outside this review.

## Evidence and limitations

A new small stored-ZIP fixture contained one original literal triangle model, one relationship and a 100 by 100 mm printable bed. The item began at translation 50,50,0. Choices were plate 1, spacing 2 mm and no quarter turns. The real source constructor, reader and planner produced bounds 2,2 through 12,12. An independently written canonical string with grid resolution 1 mm produced the same SHA-256 as the facade. Repeated preview matched; enabling quarter turns changed the digest. Pre-aborted and disposed-source requests returned `cancelled`; spacing 21 returned `invalid-choices`. The proposal's exact top-level keys matched the domain contract.

The first probe invocation used Node's strip-only mode, which cannot load the planner's TypeScript parameter property. It was rerun successfully with Node's experimental transform-types mode. An initial probe expectation incorrectly used a 0.5 mm grid; inspection of `plate-arrangement.ts:345` corrected that expectation to the specified minimum of 1 mm. Neither issue required a product edit. These were standalone probes, not unit-suite results.

Large-entry chunk adaptation, nonzero plate origins and all refusal variants were inspected statically, not dynamically covered by this tiny fixture. Existing tests were read for context but not replayed. Gortex navigation failed because the assigned worktree had no bound view; bounded text navigation was used without indexing, reconciliation or daemon changes.

Required document checks: `git diff --check` and `test -s docs/architecture/organizer-preview-review.md`. Lint, typecheck and build belong to the gate and were not run here. Integration, database, security, browser, journey, hardware and final acceptance checks remain deferred under the project rules.
