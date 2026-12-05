# Remaining backlog admission

## Result and source cut

**No new independent ready unit was established by this bounded review.** This
is an admission result, not a claim that the product is complete. No issue,
label, implementation, or existing gate was changed by this report.

Source cut: assigned integration at
`b01461f9f5d5d8d768656ed5798ff09bdf683716`, inspected on 2026-12-05.
The report branch starts at that same commit. Current source below means that
cut, not root `main` or an older roadmap snapshot. Repository-relative paths
are evidence anchors at that commit unless another revision is given.

The issue query returned all 157 open issues within its 300-result bound.
The native PR read returned nine open PRs with no continuation: dependency
updates #1188, #1186, #1181, #1026, #1010, #1013, #1012, #1008 and #1011.
Those PRs already claim their dependency work. The local live plan was also
checked: absence of a product PR does not make an assigned unit unclaimed.

The retained plan and launch/integration manifests were read as evidence only.
The archived 102 pending gating branches remain excluded; none was re-gated,
replayed, or admitted from its old status. Retained branch/source pairs and
current claims are recorded in the bounded local evidence ledger. Public
source revisions below avoid private operational identifiers.

## Delivered work excluded from admission

| Issue or workflow                                                                                                                                         | Exact evidence                                                                                                                                                                                                                                                                                                                                                                                            | Disposition                                                                                                                                                                    |
| --------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [#972](https://github.com/bloodf/Open3DFarmManager/issues/972), queue-clock flake                                                                         | `fa45ebaaeec4b545f365e372520f2d48b5fba3c4` is an ancestor of the source cut. `tests/node/moonraker-collection-refresh.test.ts:372` now freezes the wall clock for the disconnect/tie interval and asserts refusal for a real backward step. `packages/connector/src/cloud/queue.ts:469` rejects strictly backward time.                                                                                   | The issue text describes the earlier fixture. No missing behavior established; do not rerun this unchanged test to fill capacity.                                              |
| [#992](https://github.com/bloodf/Open3DFarmManager/issues/992), generic Moonraker status                                                                  | Filename publication fix `570229715896638c4268580fea8d36b0c3211a44` and inactive-estimate fix `05cd82a6e0cc4272bcc46a185eae7f314c21f7e1` are ancestors of the cut. `packages/connector/src/moonraker/subscription.ts:485` includes filename in the fingerprint. `packages/connector/src/moonraker/normalize.ts:119` requires ready plus printing/paused for the derived estimate.                         | The two units in `moonraker-status-next-work.md` are delivered, not a new queue. Total-duration projection is also present through `f0bcd44d39690df415b71e5eb7004e6500738045`. |
| [#993](https://github.com/bloodf/Open3DFarmManager/issues/993), metadata editing                                                                          | Retained manifest records implementation commit `280c2fd6c563c9b7ff2e7f62d37e8829022cd8dd`, then retained integration head `79ca58773b88e3fe3e83ed9aed48f762a9684cf7`. Current `apps/farm/server/utils/library/item-metadata.ts`, `routes.ts` and `store.ts` implement the revision-checked PATCH path. Current reviews are `library-metadata-concurrency-review.md` and `library-edit-cursor-review.md`. | The old issue statement that no edit route exists is not current source evidence. No new metadata/cursor defect established. Database acceptance remains deferred.             |
| [#1058](https://github.com/bloodf/Open3DFarmManager/issues/1058) / [#1060](https://github.com/bloodf/Open3DFarmManager/issues/1060), retained helper work | Current-plan manifests record integrated commits `0d56070bc138db6e4d0667c0d3293bcf32d5fa25` and `c1262f2cd1eb9e12c492647c9bd508a2d5e3837c`. Sources are `packages/shared/src/orca-spooler/spooler-usage-orphans.ts` and `spooler-history-export.ts`.                                                                                                                                                      | Do not restart preserved implementations from old issue state. Helper delivery does not establish a live RFID/history consumer.                                                |
| [#1178](https://github.com/bloodf/Open3DFarmManager/issues/1178), source-port evidence                                                                    | `docs/roadmap/source-port-evidence.md`, last changed by `0e872d352b926364530b7382a888636b1ec27d89`, distinguishes source ports, reference-only material and unqualified hardware.                                                                                                                                                                                                                         | The issue's old queued/no-commit handoff does not establish missing documentation. No duplicate inventory unit admitted.                                                       |

## Actual gaps that are not independent ready units

These are dispositions, not implementation assignments. No new owned paths or
test commands are allocated for them.

| Issue and missing behavior                                                                                                                                                                                                                                                                                    | Current source boundary                                                                                                                                                                                                                                                                                                                      | Dependency and claim status                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [#1133](https://github.com/bloodf/Open3DFarmManager/issues/1133): durable exact-attempt recovery after reload                                                                                                                                                                                                 | `docs/architecture/replay-attempt-recovery-design.md` at approved design `7faf3cf9512950c57604800976d868f2484793fc`; wire foundation owns `packages/farm-protocol/src/replay-recovery.ts` and its exact test.                                                                                                                                | **Approved and already dispatched**, not owner-blocked. The current plan claims the wire foundation and active-writer fence design. Later journal/RTC/browser wiring depends on those contracts and qualifications. No parallel recovery implementation admitted. Broader principal/origin recovery remains unauthorized.                                                                      |
| [#1135](https://github.com/bloodf/Open3DFarmManager/issues/1135): select current Spoolman rows beyond the eight-row summary                                                                                                                                                                                   | `docs/architecture/full-spoolman-read-picker.md`, approved design `7722d6f3f4f856201a21496065edd3e06a3cc2ee`; `packages/farm-protocol/src/inventory.ts`, `ActiveSpoolAssign.vue`, and inactive `packages/connector/src/spoolman/inventory-read-session.ts` show the summary/selector boundary.                                               | **Approved and already dispatched**, restricted to operator/admin/owner and existing summary fields. The current plan claims issuer role authorization in `postgres-signalling-authorization.ts` / `spool-read-authorization.ts` and its exact test. Selector availability or RFID ACK alone does not authorize runtime emission. Follow-on wiring is dependent, not an independent duplicate. |
| [#1061](https://github.com/bloodf/Open3DFarmManager/issues/1061), [#1063](https://github.com/bloodf/Open3DFarmManager/issues/1063), [#1144](https://github.com/bloodf/Open3DFarmManager/issues/1144), [#1148](https://github.com/bloodf/Open3DFarmManager/issues/1148): source-matched detail/rate statistics | Retained detail helper commit `47a3aba669823d10bcd54b8f7e2ac9563cd03879`; current shared statistics exports exist. `apps/farm/server/storage/postgres-spool-usage.ts:158` returns capped local usage rows and currency, without history completeness/cursor or historical service/spool binding. See `spool-statistics-product-consumer.md`. | **Contract prerequisite missing.** Current inventory identity cannot establish historical usage identity. A complete provenance-bearing history contract must precede a source-matched product consumer. No guessed origin, unbounded read, schema expansion or new statistics endpoint admitted.                                                                                              |
| [#1155](https://github.com/bloodf/Open3DFarmManager/issues/1155)–[#1158](https://github.com/bloodf/Open3DFarmManager/issues/1158), [#1169](https://github.com/bloodf/Open3DFarmManager/issues/1169) / [#1170](https://github.com/bloodf/Open3DFarmManager/issues/1170): useful filament preset download       | Existing pure preset/parent/tuning helpers are distinguished from product export in `filament-preset-product-export.md` (`19a9da3498baca471761cbe8860bb9a67c06e00d`) and `explicit-slicer-snapshot-input.md`.                                                                                                                                | **Source/data prerequisite missing.** A proposed snapshot shape does not supply a pinned version-specific complete parent configuration and successful flattening contract. Do not add an always-refusing route or infer compatible presets from material names.                                                                                                                               |
| [#1137](https://github.com/bloodf/Open3DFarmManager/issues/1137): useful organizer result application                                                                                                                                                                                                         | Existing preview/mesh work is separate from apply. `organizer-apply-fixture-profile.md` and `docs/roadmap/organizer-application-design.md` record that the qualified profile does not yet cover an ordinary representative Orca save, including assembly and filament-sequence entries.                                                      | **Representative-source qualification missing.** Preview or nesting helpers do not prove safe archive rewriting. Do not remove exporter entries or relax refusal rules to manufacture an accepted fixture. Selected-face descriptor/browser work is separately claimed by the current plan.                                                                                                    |
| [#995](https://github.com/bloodf/Open3DFarmManager/issues/995) / [#996](https://github.com/bloodf/Open3DFarmManager/issues/996): caller-to-status transfer outcome mapping                                                                                                                                    | The open canonical issue contract separates `packages/connector/src/moonraker/upload.ts` helper/audit work from `runtime/file-upload.ts` and `qidi/index.ts` caller ownership. `docs/architecture/moonraker-upload-outcomes.md` documents uncertainty.                                                                                       | **Existing separate ownership and dispatch prerequisites.** A helper timeout label cannot establish end-to-end outcome certainty. No caller takeover or protocol change admitted.                                                                                                                                                                                                              |

[#967](https://github.com/bloodf/Open3DFarmManager/issues/967), broader driver
qualification under [#663](https://github.com/bloodf/Open3DFarmManager/issues/663),
and whole-project acceptance are not spare implementation units. HALOT write
prerequisites, physical compatibility and final acceptance require their actual
owner/source/phase evidence. No new driver, hardware claim, physical command,
retry policy, or production work is authorized by this report.

## Acceptance and limitations

There are zero newly admitted units, so there are no new implementation owners
or executable test targets. A future admission must name an actual missing
behavior, disjoint exact paths, satisfied prerequisites, current claim status,
and literal observable acceptance cases with exact changed test files. An open
issue, exported helper or free worker slot does not satisfy those conditions.

This pass inspected issue bodies, native open-PR metadata, selected retained
manifests, live plan claims and the named current source paths. It did not audit
every issue comment or prove absence of defects in every module. Claims can
change after the source cut; admission must recheck them before dispatch.
Gortex refused navigation because the worktree view was unbound; bounded Git
and text reads were used without reconciliation, indexing or daemon changes.

Validation for this documentation-only change is manual Markdown and final
source/link review plus `git diff --check`. Prettier was unavailable in the
worktree and the checked integration location; no dependency was installed. No tests were run: no executable or
test file changed. Native gating owns separate lint, typecheck and build checks
before publication. Integration, database, security, browser/e2e, simulator and
hardware acceptance remain pending under project policy; this report runs none.

Disk, Git and worktree baselines were recorded outside the repository. No
process, worktree, dependency, build output, simulator, container, image, volume
or network was created. Only bounded local audit evidence remains; pre-existing
resources were not removed.

## Executable evidence gate

The documentation gate runs this command from the candidate checkout:

```sh
git diff --check && test -s docs/architecture/remaining-backlog-admission.md
```

The earlier evidence setting contained a prose description, which the gate
executed as a command and rejected with exit 127. The task-specific setting now
uses the command above. This checks whitespace and report presence; the bounded
source review remains the substantive evidence recorded in this report.

## Formatting retry

The retry starts at `674ce514` on the assigned integration, rather than root
`main`. It restores the retained report from `5ff1bafb`; the source cut and
admission findings above remain historical evidence, not a new exhaustive audit.
A fresh bounded listing returned 157 open issues, and a native open-PR read was obtained. The
open PR list still contains the same nine dependency claims listed above. No
new implementation unit is admitted by this retry. Recovery and expanded
inventory foundations remain excluded from duplicate ownership.

The previous native gate reported a formatting failure in this document, with
typecheck and build passing. This retry uses an existing Prettier installation
to format and check the exact owned document, without installing dependencies.
It also checks whitespace and document presence. The earlier statement about
Prettier availability describes the original pass only. Native lint, typecheck
and build must run for this new head before publication. No unit test applies
to this documentation-only change; deferred integration checks remain pending.

Gortex navigation did not complete during the retry. No index, view, daemon or
configuration was changed. The retry used retained Git evidence and bounded
reads; it does not renew every source or claim finding from the original cut.
