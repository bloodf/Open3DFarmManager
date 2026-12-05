# Selected-face browser integration

## Decision and inspected source

This is a design for one read-only browser slice, not an implementation report.
The inspected commit is `49c4c572ad4343a97ef875b68c6aaa07cd9c36f2`.
The working tree was clean before this report. No implementation or test files
are changed by this decision.

Preserve the default `library-mesh-selection-v1` response exactly. Add one
explicit, optional parser-profile field to the existing mesh-preview request
before mounting analysis UI. The opted-in response carries a truthful server
descriptor. Do not reinterpret today's `analysis: 'unavailable'` as permission
to enable analysis.

The existing selected-face endpoint remains the sole source of analysis data.
Parser support grants compatibility only. It grants no farm access, source
authority, worker capability, or permission to save or command anything.

## What exists at the inspected commit

- `packages/shared/src/print-file/library-mesh-selection.ts` defines the strict
  `MeshDisplayDTO`. Its exact fields include `profile: 'library-mesh-selection-v1'`
  and `analysis: 'unavailable'`. `parseMeshDisplayResponse` rejects a different
  marker or extra fields.
- `apps/farm/server/utils/library/mesh-preview-route.ts` accepts a strict
  `{ sha256, plate }` body and emits that unavailable marker. Adding a descriptor
  to every response would break existing strict clients.
- `apps/farm/server/utils/library/routes.ts` handles mesh-preview and
  selected-face-analysis as authorized library reads. It authenticates the
  session, applies the boundary and rate limit, resolves the scoped live version,
  and returns private, noncached JSON. Existing read authority is sufficient.
- `apps/farm/server/utils/library/selected-face-analysis-route.ts` accepts
  `{ sha256, plate, instanceKey, triangleIndex }`, reopens verified source,
  resolves the original triangle, invokes analysis, disposes source, and
  rechecks live access/source before publication. Its operation deadline is
  5,000 ms. The response is bounded to 16,384 bytes.
- `packages/shared/src/print-file/library-selected-face-analysis.ts` owns
  `parseSelectedFaceAnalysisResponse`, `sameSelectedFace`, and the actual public
  success DTO. Success has exactly `ok`, `profile`, `units`, `selection`, `normal`,
  `tilt`, and `centre`. The profile is `library-selected-face-analysis-v1`, units
  are `mm`, normal is a finite unit vector, tilt is `flat`, `side`, or `tilted`,
  and centre is a finite triple or null. Refusal has exactly `ok`, `code`, `reason`.
  Worker protocol fields and server generations are not public DTO fields.
- `apps/farm/server/utils/library/selected-face-executor.ts` resolves only a
  packaged worker beside a canonical built server entry. Source/dev layout,
  missing assets, launch failure, closed or broken executor, and contention
  cannot be treated as successful analysis. There is no synchronous fallback.
- `apps/farm/app/utils/library-mesh-selection.ts` owns selection, projection,
  original face keys, and the controller. `setView` advances generation while
  preserving selection. `selectTriangle` currently changes selection without
  advancing generation, so generation alone cannot bind a future analysis.
- `apps/farm/app/utils/library-mesh-response.ts` already streams before parsing,
  checks UTF-8 and aborts pending reads. Its current ceiling is 1 MiB, unsuitable
  as the selected-face response ceiling without a lower limit parameter.
- `apps/farm/app/components/library/LibraryMeshSelection.vue` displays the
  unavailable message. `LibraryFaceAnalysis.vue` is a pure panel with analyze
  and cancel events and idle/loading/ready/refused/error states. It is not mounted
  there. A null centre already renders as `Indisponível`.

## Minimal compatible descriptor

Use the existing mesh-preview route, session, and source binding. No capability
endpoint, handshake session, polling, or general negotiation framework is needed.
The following fields are proposed changes, not existing runtime support.

1. Extend the strict mesh-preview request with optional
   `parserProfile: 'library-mesh-selection-v2'`. Omission selects today's exact
   request/response behavior. Reject unknown profile values and unknown fields.
   Keep the existing 1 KiB request limit and geometry/response budgets.
2. Only an explicit v2 request receives `mesh.profile: 'library-mesh-selection-v2'`.
   Keep the same envelope and geometry fields. In this profile, `analysis` is
   exactly `'unavailable'` or `'requestable'`. No endpoint URL, worker path,
   internal health reason, or authority token is disclosed.
3. Add an explicit profile parameter to the canonical mesh response parser,
   defaulting to v1. A v1 caller continues to reject v2. A v2 caller requires v2
   success and validates all its geometry and descriptor fields strictly.
   Refusal envelopes retain their existing strict schema. Share the geometry
   validator; do not cast v2 into v1 or silently rewrite its descriptor.
4. The browser requests v2 once as part of its explicit geometry load. A missing,
   malformed, v1, or unknown-profile reply cannot enable analysis. An older
   server may reject the request. Show a bounded incompatibility/refusal state;
   do not retry with v1 or infer capability from endpoint existence.

`requestable` means the existing process executor can currently admit an
attempt with a resolved packaged worker. It does not promise a result for this
face. Add only a read-only availability observation on that executor/facade,
derived from its already resolved worker URL and existing closed, broken, and
active state. Do not resolve a separate worker URL for advertisement, launch a
probe worker, replace a broken executor, or add a queue/recovery policy. Unknown
state is unavailable. If this observation cannot be supplied truthfully, keep
the descriptor unavailable and the action disabled.

The descriptor is a snapshot, never a reservation. A later busy slot, missing
asset, launch error, source change, or authorization change still produces the
endpoint's existing refusal. A previously unavailable descriptor stays disabled
until another explicit geometry load obtains a new descriptor. No automatic
refresh or retry follows a refusal. Never emit a blind `available` marker.

This opt-in is necessary because v1 has both an exact field set and a literal
unavailable marker. Replacing that marker globally breaks old parsers; enabling
the action while retaining it ignores the server. A single request profile
keeps the compatibility change on the existing bounded read.

## One explicit UI action

Mount the existing `LibraryFaceAnalysis.vue` under the selected-face readout in
`LibraryMeshSelection.vue`. Reuse `Button`, `ErrorState`, status announcements,
and existing layout tokens. The parent supplies presentation strings and binds
events to the existing controller. The panel makes no requests itself.

An idle action needs a current selected original triangle and a validated
`requestable` descriptor. Otherwise provide a pt-BR disabled reason. Loading
offers `Cancelar análise`. Ready shows only returned normal, localized tilt,
and centre in millimetres. A null centre remains `Indisponível`, even though
the existing geometric face card can compute a triangle centroid. Never copy
that centroid into the analysis result. Neither readout claims printable support,
collision clearance, stability, or print success.

Geometry load, triangle selection, instance selection, and view changes never
trigger analysis. Only `Analisar face` sends one POST. Refused and error states
contain fixed, bounded pt-BR copy selected from known codes/status classes;
never render raw server errors, markup, or operational details. A 401/403/404,
429, invalid response, or incompatible server produces a terminal state for
that attempt. This slice adds no automatic retry or fallback and no new recovery
controls. A new selection/context clears the previous result.

## Request and lifecycle binding

Extend `createMeshSelectionController` in its existing utility. Keep one analysis
state union and at most one analysis AbortController, timer, and request epoch.
Do not introduce a second application controller or mutable global browser store.

At explicit analyze, copy the complete selected `MeshSelection`, current context
including farm/item/version/digest/plate, controller generation, and a monotonically
advancing local request epoch. Build the relative same-origin URL
`/api/farms/{farmId}/library/versions/{versionId}/selected-face-analysis` from
validated context identifiers, never from a response descriptor. Send only the
existing body fields. Use the existing host-only session, same-origin credentials,
no token endpoint, redirect rejection, POST JSON, and `retry: 0`.

Use the raw streamed response pattern already used by `createMeshPreviewFetch`.
Parameterize `readBoundedMeshResponse` with a lower-only byte ceiling, retaining
the current 1 MiB default for mesh preview; selected-face analysis passes
`SELECTED_FACE_ANALYSIS_MAX_BYTES`, 16,384. Count actual bytes before retaining
or decoding each chunk, independently of Content-Length, for success and error
bodies alike. Reject an oversized declared length early, but never trust a small
or absent length. Decode fatal UTF-8 and use the existing bounded JSON parser
before the canonical public DTO parser. Do not call `response.json()` first.

Start one 5,000 ms browser deadline before awaiting fetch; retain it through
stream consumption and validation. Race both fetch and pending reader reads
against cancellation/deadline, so a stalled transport cannot leave loading
indefinitely. Abort fetch and cancel the reader on rejection, overflow, timeout,
or cancellation. Release its lock, detach listeners, and clear the timer on
every terminal path. Any eventual completion of abandoned work stays ignored.

Call `parseSelectedFaceAnalysisResponse(value, savedSelection)`. Before publishing
any result, including a refusal, require an un-aborted signal, unexpired deadline,
matching saved generation and request epoch, matching current context, and
`sameSelectedFace(currentSelection, savedSelection)`. For success require the
response's exact source digest, version, plate, complete instance key, and original
triangle index. Instance identity includes root buildIndex/objectId/occurrence,
rootPartKey, component kind, and componentIndex/partKey/objectId when present.
No equality by display label, visible face number, geometry object alone, or
serialized worker binding is sufficient.

Invalidate the analysis epoch and abort/drop its state on any accepted triangle
selection, instance change, context change, reload, cancel, unsupported/closed
inspector, or disposal/unmount. This includes A-to-B-to-A selection before a reply.
Guard callbacks by their own epoch so an old finalizer cannot clear a newer
timer/controller. Repeated analyze while loading is a no-op.

Reuse `setView`'s generation advance: keep the selected original triangle and
geometry, abort/drop analysis, and reject old render keys and pointer gestures.
Reset the component's pending pointer/candidate state as it already does. A new
view must never reinterpret an old gesture as a different original face. View
changes do not recompute or automatically rerun analysis. List paging or opening
the face list alone neither changes face identity nor sends a request.

## Owned implementation boundaries for the later slice

The future implementation has these concrete responsibilities. This report
does not modify these paths.

- `packages/shared/src/print-file/library-mesh-selection.ts`: opt-in profile and
  descriptor union, strict profile-aware parser, shared geometry checks.
- `apps/farm/server/utils/library/mesh-preview-route.ts`: strict optional request
  profile and conditional descriptor serialization within existing budgets.
- `apps/farm/server/utils/library/selected-face-executor.ts`: read-only observation
  of existing availability, without changing worker execution or failure policy.
- `apps/farm/app/utils/library-mesh-response.ts`: lower-only response ceiling and
  bounded read cleanup. Preserve default mesh behavior.
- `apps/farm/app/utils/library-mesh-selection.ts`: profile-aware fetch, explicit
  analysis action/state, local epoch, binding, deadline, and disposal.
- `apps/farm/app/components/library/LibraryMeshSelection.vue`: mount and bind the
  existing panel; consume the descriptor instead of the unconditional message.
  `LibraryFaceAnalysis.vue` remains presentation-only.

The selected-face POST route, public analysis DTO, source verification, library
read authorization, worker protocol/driver, inventory policy, and recovery policy
keep their existing responsibilities. No save/apply/export, file output, physical
command, HTTP command fallback, public token access, or new owner approval flow
belongs to this slice.

## Exact-file acceptance for later implementation

These are required literal behavioral cases, not tests executed for this report.
Add cases only in the affected files and run each changed test file explicitly.
Keep all existing assertions and security/data-loss checks in those files.

- `tests/unit/library-mesh-selection-dto.test.ts`: default parser accepts the
  unchanged v1 fixture and rejects v2; explicit v2 parser accepts only v2 with
  `unavailable` or `requestable`. Reject unknown descriptors, extra keys, and
  malformed geometry. Parser opt-in alone must not create requestable state.
- `tests/unit/library-mesh-preview-route.test.ts`: omitted profile returns the
  exact v1 shape; explicit v2 returns the exact v2 shape. Missing packaged worker,
  dev layout, closed/broken/busy executor yield unavailable; a synthetic healthy
  executor observation yields requestable. Unknown profiles fail before source
  work. Existing source and response bounds still apply. Use injected synthetic
  state, never a real worker launch or packaging integration test.
- `tests/unit/library-mesh-response.test.ts`: a valid body padded to exactly
  16,384 bytes reaches parsing; 16,385 streamed bytes are rejected before JSON.
  Cover missing/lying length, split multibyte UTF-8, malformed UTF-8, invalid JSON,
  and a never-settling read canceled at the deadline. Assert reader cancellation
  and that the unchanged 1 MiB default still serves mesh responses.
- `tests/unit/library-mesh-selection.test.ts`: load/select/view alone send zero
  analysis requests; explicit action sends exactly the saved body and URL once.
  Unavailable descriptor sends zero. A valid response publishes literal normal
  `[0, 0, 1]`, tilt `flat`, and null centre, without borrowing the face centroid.
  Reject each independently changed source/version/plate/instance field/original
  triangle, extra DTO fields, wrong units/profile, and non-unit normal through
  the real public parser. Exercise A-to-B-to-A selection, reload, view, instance,
  context, cancel, and dispose while fetch or read is pending. Resolve abandoned
  promises afterward and assert no stale publication and no retry. After changing
  view, assert the same original selection remains and old face keys fail.
  Fake-clock deadline checks assert loading ends at 5,000 ms, abort fires, and
  an old finalizer cannot clear the next request's deadline.

For example, if those four files change, run exactly
`npx vitest run tests/unit/library-mesh-selection-dto.test.ts tests/unit/library-mesh-preview-route.test.ts tests/unit/library-mesh-response.test.ts tests/unit/library-mesh-selection.test.ts`
and confirm the runner reports only those files. Do not replay unchanged analysis
DTO/route tests. No test path is invented for the pure panel. Browser accessibility,
packaged-worker integration, and end-to-end acceptance remain deferred under the
project completion rule. This document does not claim those checks passed.

## Evidence and limits

Inspection used `git rev-parse HEAD`, `git status --short`, `git worktree list`,
`df -h .`, bounded `rg` searches, and bounded reads of the paths above, plus
`AGENTS.md` and `docs/ai-tooling.md`. The exact inspected HEAD is recorded above.
`git status --short` produced no entries at baseline. Disk inspection reported
172 GiB available, 64% used. Worktree inventory and resource ownership were
recorded in a local ledger outside the repository.

The navigation command
`~/.local/bin/gortex query symbol LibraryMeshSelection --index primary --limit 5 --format json`
returned `Error: search_symbols: context deadline exceeded`. Inspection therefore
used bounded text fallback. No index, hook, embedding, or service was changed.
Some shell output was condensed by existing tooling; source reads were bounded
and no token-savings claim is made.

No test, build, simulator, browser, service, or worker process was started. No
synthetic probe was needed to establish the strict literal/parser boundary.
Lint, typecheck, and build were not run for this documentation-only local commit;
they remain separate required gates before publication. Integration and final
acceptance remain deferred, not waived. Runtime availability and browser behavior
are design requirements here, not measured results.

Only this report is task-owned repository output. Local evidence consists of
the baseline and navigation records; no task-owned containers, images, volumes,
networks, services, or worktrees were created. Retain the bounded local ledger
for handoff. Cleanup must preserve other tasks' resources and edits.
