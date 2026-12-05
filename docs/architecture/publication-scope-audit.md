# Publication scope audit

## Scope

This mechanical provenance, privacy and license scan is pinned to integration
`d773f05f6687933f3419f63590b85af9365ae7e1` against `origin/main`
`7cb022dae958c8afa70f62e3daeda8d53ae2b1f4`. It inspected the 44 changed
tracked paths in that comparison only. This report is outside those pinned
inputs; it does not assess edits made afterward.

## Findings

- `docs/roadmap/next-u1-runtime-slice.md` — operational/private host and
  worktree/task metadata is present. Its cleanup correction is already
  assigned and remains pending; this audit does not create a duplicate task.
- `docs/roadmap/next-estimate-integration.md` — the known estimate-baseline
  correction remains pending with its existing assignment.
- `docs/architecture/spool-service-binding-design.md` — UUIDs are explicitly
  described as synthetic test identifiers; treated as benign fixtures.
- `packages/shared/src/orca-kobra/kobra-discovery-replies.ts` and
  `tests/unit/orca-ports/kobra-discovery-replies.test.ts` — multicast and
  reserved/example network literals are protocol/test data, not owner host
  addresses. `docs/architecture/zip-rewrite-review.md` uses IP literals for
  specification section references, not network endpoints.
- `packages/shared/src/orca-kobra/kobra-discovery-replies.ts` and
  `packages/shared/src/orca-kobra/kobra-mqtt-framing.ts` — derived ports
  identify GPL-3.0-only provenance in SPDX headers; matching third-party
  `LICENSE` and `NOTICE` files are present under `third_party/orca-ports/`.
- `packages/shared/src/print-file/3mf-plate-model.ts` and
  `packages/shared/src/print-file/plate-arrangement.ts` — headers identify
  original AGPL-3.0-or-later implementations and distinguish documented
  upstream semantics from copied code. The referenced upstream source path is
  public and the existing vendored reference is named in the source comments.
- No credential-like values, email addresses or AI/model attribution were
  found in the scanned changed paths. No dependency manifest or lockfile
  changed, so this diff adds no declared dependency.

## Limits

The Gortex index reports stale state and has no view bound to this worktree, so
symbol navigation was unavailable. One bounded Gortex file read succeeded;
the remaining review used the pinned Git diff and changed-path-only text
inspection. The unchanged previous MIT notice is outside this SHA-scoped scan
and was not independently revalidated. This is not a product code review or
acceptance result; lint, typecheck and build remain with their gate owner.
