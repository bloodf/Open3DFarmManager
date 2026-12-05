# Mesh derived-value and projection-gesture closure

Both P2 findings in [the consumer context review](library-mesh-consumer-context-review.md)
are closed by source inspection of immutable fix
`dc923f7a39cec308a3368b9a0dfa439c078a7666`. No residual accepted P2 remains.
This conclusion covers those original findings only. It does not claim a passing
execution gate, mounted browser behavior, or closure for another revision.

The review checkout HEAD was `01cba46f2d7737cb7c11dd86de3a0677e96dd3e5`.
It does not contain the fix. All fix evidence below comes from `git show` and
`git ls-tree` against the immutable commit, rather than the working files.

## Exact reviewed blobs

Paths are relative to the repository. Line numbers below refer to these blobs.

| Path                                                         | Blob                                       |
| ------------------------------------------------------------ | ------------------------------------------ |
| `apps/farm/app/utils/library-mesh-selection.ts`              | `e5fabe9fb8e69d2116a475c82a0465c7d75f08a1` |
| `apps/farm/app/components/library/LibraryMeshSelection.vue`  | `f4475e776177f3e3257668dd0e2ba8ca47fcfe41` |
| `apps/farm/app/components/library/LibraryMeshProjection.vue` | `4e97e855dc7652e4a4d880383be991887c4f83c9` |
| `apps/farm/app/components/library/LibraryMeshFaceList.vue`   | `d28399fcda2956feffcbb80da9213df1e558bf8c` |
| `apps/farm/app/components/library/LibraryDetail.vue`         | `2d6fa7de431c20c38e11862afa6b3dde87cf5064` |
| `packages/shared/src/print-file/library-mesh-selection.ts`   | `da872c665488306af2d7579439d9082c9955a097` |
| `tests/unit/library-mesh-selection.test.ts`                  | `ec3b2a8d74e0de89841addb321d7062e9c8f7368` |

## P2: finite inputs overflowing display calculations

The prior reproduction uses the accepted triangle `[-1e308, 0, 0]`,
`[1e308, 0, 0]`, `[1e308, 1e308, 0]`. Shared validation still accepts finite
positions without a magnitude bound, at shared schema lines 228–250. Previously,
subtracting the x extrema overflowed the viewBox width. Subtracting the first
vertex from the second also overflowed a face edge, corrupting the cross product
and area.

The fix establishes a consumer display boundary. Utility lines 31–42 require
finite display coordinates with absolute value at most `1e30`.
`projectTriangle`, lines 103–113, checks every projected point.
`projectionViewBox`, lines 198–225, checks the padded result too. The literal
prior triangle now throws before its overflowing width calculation can publish.
Finite points whose padded span exceeds the bound are also refused.

For geometry admitted through all three projections, each referenced x, y and z
coordinate is bounded by `1e30`. Edge differences are at most `2e30`; each
cross-product component is at most `8e60`, within finite double range.
`Math.hypot` computes the normal length. `faceCard`, lines 242–280, divides each
coordinate by three before summing its centre, then checks the centre, area and
normal for finiteness. A direct helper call on the prior huge triangle throws
`RangeError` when its readout is nonfinite. This is bounded display support,
not a promise to render every finite IEEE-754 coordinate or exact arithmetic
for arbitrarily tiny triangles.

The actual publication path is `LibraryDetail.vue:459–468`, which mounts the
inspector with `meshContext`, then `LibraryMeshSelection.vue:62–81,287`, which
creates the controller, binds context and invokes `load`. Utility lines 514–548
parse and check response identity, then preflight every instance in top, front
and side projections and every original face card. Any failure publishes
`refused` with kind `unsafe` before the `ready` publication at lines 550–558.
The component derives polygons and cards only from `ready`, at lines 95–153,
and renders refusal separately at lines 296–303. This blocks unsafe values at
the consumer boundary even when the shared DTO schema accepts the input.

Picking also refuses unsupported values. `hasProjectedArea` catches projection
failure and rejects nonfinite area. `pickFaces` rejects nonfinite or oversized
points and returns no hits on projection failure. `contains` checks finite area,
edge length and distance. Unsupported geometry cannot become a fallback hit.

The regression assertions at test lines 420–438 use the exact prior triangle
through `readyController`. That helper resolves a deferred fetch through the
real controller at lines 78–103. Assertions require `refused/unsafe`, absence
of selection, an unchanged DTO, `RangeError` from both display helpers and `[]`
from picking. Lines 440–454 require the repeated point `[2,3,4]` to remain
`ready`, with literal viewBox `[1.45,-3.55,1.1,1.1]`, centre `[2,3,4]`, zero area,
null normal and no hit. The extreme pointer `[1e308,-1e308]` must produce `[]`.
These assertions were inspected, not executed in this review.

## P2: stale face gestures across projection changes

Previously, a top-view key remained valid after `setView('front')` because the
view change did not change the key's generation. Checking projected area in the
new view could not establish which view emitted the event.

The view buttons now call component `setView` at lines 182–188 and 325–333.
It calls `controller.setView(next)` before updating the local view, clears the
pointer and clears view-local candidates and notices. Controller lines 565–570
advance generation on an actual ready-state view change and publish the current
state with that new generation. The synchronous component watcher at lines
83–92 also resets the page to one.

`faceKey`, utility lines 611–639, includes generation, digest, version, plate,
complete instance identity and original triangle index. `matchesFaceKey`, lines
643–651, requires exact equality with the current key. The projection child
emits its rendered triangle key and original index for click, Enter and Space
at lines 23–25 and 44–59. Its parent checks that key before either keyboard
selection or pointer handling at lines 239–252. Invalid keys poison any pending
pointer generation, preventing bubbling from turning a rejected event into a
current-view pick. Captured pointers carry generation; resolution checks both
generation and SVG connection at lines 193–225. The child is keyed by
`ready.generation` at lines 346–354, so a changed generation remounts it.
List rows likewise carry generated keys and reach `choose`, which checks the
current controller state before selecting, at lines 145–150,172–175,255–260.

For the original reproduction, the saved top key contains generation G. After
switching to front, the current key contains G+1, so the old emission fails
before the area check. Switching back to top advances again; neither the old
top key nor the intervening front key becomes valid again.

This invalidates gestures while retaining the canonical selection.
`selectFace`, utility lines 185–194, records digest, version, plate, instance
key and original triangle index without projection coordinates. `setView`
spreads the existing state without replacing selection. The component derives
the new highlight key from that retained triangle at lines 99–110.
Regression lines 456–474 select original triangle zero, reject its old key after
front, require equal selection before and after, reject both old keys after
returning to top and accept the newly generated key. Existing literal identity
assertions at lines 133–158 cover root build index 2, object `20`, occurrence 1,
component index 1, part `3d/3dmodel.model`, object `7`, plate 1, digest, version
and original triangle indices zero and one. Preservation is therefore of the
original face identity, not a projected or reordered face number.

## Limits and resource audit

No additional reproduction command was necessary. The exact original numeric
fixture is present in the regression assertions, and the changed event call
chain resolves the original stale-key source finding. The separate gate for
this fix owns test execution and lint, typecheck and build results. None was
duplicated here, and no pass is inferred from assertion inspection.

Browser event scheduling, mounted keyboard and pointer behavior, accessibility
and visual layout remain unverified at runtime. Integration, security
integration, database, simulator, hardware, browser/e2e and final acceptance
checks were not run and remain deferred under repository rules. Producer
reachability of the extreme DTO remains outside the original consumer finding.
No unrelated low-severity idea was added as a release criterion. The old
unmounted header comment was removed in the fixed component.

Bounded Gortex symbol navigation timed out, including the repository-view
query for `createMeshSelectionController`. Bounded text searches and immutable
source reads supplied the evidence. No index or daemon configuration changed.
Only this closure document was created. No implementation or test file changed.

A resource baseline and ownership ledger were recorded outside the repository.
No service, persistent process, simulator, container, image, volume, network, dependency,
build output or worktree was created. No existing resource was removed.
The small task ledger remains outside the repository as review evidence.
Final disk availability was approximately 195 GiB. No cleanup was blocked.

The checkout-local Prettier executable was absent during the initial review.
The subsequent gate rejected Markdown formatting in this document; typecheck
and build passed for that gate revision. The existing shared Prettier installation
then formatted and checked only this document successfully. No dependency was
installed and no test was rerun. The correction also passed `git diff --check`.
