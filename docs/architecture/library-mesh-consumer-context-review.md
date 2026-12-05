# Mesh consumer and context review

Reviewed committed head `01daa872137f33dada8f442f4709d7378bf87e92`.
The checkout remained at that head through the final source inspection. This
review covers the actual consumer blobs, not a proposed starter branch.

## Findings

- **P2: accepted finite coordinates can overflow derived display values.**
  `validMesh` in `packages/shared/src/print-file/library-mesh-selection.ts`
  accepts finite positions without a magnitude bound. The actual
  `projectionViewBox` and `faceCard` functions in
  `apps/farm/app/utils/library-mesh-selection.ts` produce non-finite results
  for an accepted triangle with vertices `[-1e308, 0, 0]`,
  `[1e308, 0, 0]`, and `[1e308, 1e308, 0]`. A direct probe confirmed an
  accepted response, a non-finite viewBox, and a non-finite card area.
  Refuse unsafe derived geometry before publication or establish a coordinate
  bound that makes every display calculation finite. This is a consumer
  boundary finding; reachability through the normal server producer was not
  established by this review.
- **P2: projection view changes do not invalidate emitted face keys.**
  `LibraryMeshSelection.vue:setView` changes the view and clears candidates
  and the point notice, but does not advance a generation or reset the page.
  `faceKey` contains no view identity. A prior-view key therefore remains
  acceptable to `matchesFaceKey` in the same ready state.
  `onProjectionSelect` checks area in the current view, which does not prove
  that the event came from that view. Add a view revision to projection event
  validation if stale-view rejection is required. Retaining the original
  triangle selection across views can remain a separate behavior. This gap
  is established from source; no delayed DOM event was driven in a browser.
- The header of `LibraryMeshSelection.vue` still says it is unmounted.
  `LibraryDetail.vue` already imports and mounts it at this reviewed head.

## Independent function evidence

A bounded local Node probe imported the committed functions directly. It did
not copy their algorithms or replay existing test files. The probe passed:

- Literal top, front, and side coordinates for original triangle 1 were
  `[[2,-3],[8,-3],[2,-9]]`, `[[2,-4],[8,-4],[2,-10]]`, and
  `[[3,-4],[3,-4],[9,-10]]`. The DTO origin was `[100,200]`, confirming
  that the consumer did not subtract it again. The producer's `plateMatrix`
  already subtracts the origin before publishing `platePositionsMm`.
- Two overlapping top projections returned original indices `[0,1]`.
  A distant point returned `[]`, with no nearest-face replacement. The
  edge-on side projection returned no hit. Triangle 1 retained its index,
  instance identity, digest, version, and plate in `selectFace`.
- Triangle 1's card centre was `[4,5,6]` and its area was approximately
  `25.45584412271571`. Fourteen faces yielded twelve cards followed by
  original indices `[12,13]`. Candidate order `[1,0]` remained unchanged.
- Negative, fractional, and out-of-range vertex indices were rejected by
  both response validation and projection access. A 2,049-triangle response
  was rejected. The schema caps expanded totals at 6,144 vertices, 2,048
  triangles, and 32 instances. The SVG renders the accepted instance's
  triangles; the parent pages twelve cards and the child additionally slices
  incoming rows to twenty.
- The actual controller consumed deferred fetches. Farm, item, version,
  digest, and plate changes aborted pending requests and rejected late replies.
  Reply digest, version, or plate mismatches refused as `changed`.
  Instance changes cleared selection and invalidated an old face key.
  Cancellation and disposal suppressed late publication. The fetch adapter
  was also consumed through the controller with a real in-memory Response
  stream and one request, reaching `ready` without retry.
- The bounded reader rejected malformed JSON, duplicate keys, excessive
  nesting, malformed UTF-8, a truncated UTF-8 sequence, and a 1,048,577-byte
  body despite a declared Content-Length of one. A split valid response
  succeeded. Byte accounting and fatal UTF-8 decoding precede the bounded
  JSON parser. The parser scans structure before final object decoding;
  individual string tokens use native JSON decoding during that scan.

## Mount, copy, and accessibility from source

`LibraryDetail.vue` requires an available, undeleted, unpurged server-stored
3MF version and a valid plate. Inspection opens explicitly. Its synchronous
watch closes inspection when dialog, farm, item, version, digest, storage,
kind, deletion, purge, plate count, or plate changes. The child receives the
exact context. Version-history loading clears previous versions and checks
request, farm, and item before accepting a reply. These are source findings,
not mounted runtime verification.

The child disposes its controller on unmount, clears candidates and paging on
controller generation changes, and validates list and keyboard face keys.
Pointer selection converts screen coordinates through the SVG matrix and
offers every overlapping face. Cards describe original triangle geometry.
Analysis is literally `unavailable` in both schema and ready controller state.
The inspector exposes no Apply, save, print, persistence, or new authority.

The source includes pt-BR loading, refusal, unsupported, empty, overlap,
edge-on, and analysis-unavailable copy. SVG polygons expose button roles,
names, pressed state, Enter and Space handlers, and focus styling. Cards use
the shared Button. Pagination announces its page and moves focus to the list
heading. Loading exposes busy and status semantics. Keyboard operation,
screen-reader behavior, focus appearance, contrast, and responsive layout
remain unverified at runtime.

## Scope and validation limits

Gortex symbol navigation timed out. Bounded file searches and direct source
reads supplied the evidence. No index, service, simulator, database, hardware,
dependency, or implementation change was made. Only this document changed.
No unchanged test file or unit suite was replayed. The local probe initially
used exact floating-point equality for area; its expected value was corrected
to a literal with a `1e-12` tolerance before the passing run.

The owned Markdown formatting check and `git diff --check` are the local
document gates. Lint, typecheck, and build belong to the native gate and were
not run here. Browser, screenshot, integration, security integration, and
final acceptance suites were not run and remain deferred. This review does
not approve a later consumer head or establish end-to-end mount behavior.
