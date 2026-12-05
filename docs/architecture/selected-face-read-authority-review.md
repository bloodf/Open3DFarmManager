# Selected-face HTTP read authority review

Inspected implementation: `0c380ba6d385e2084050cb5023ee65b8cfcd61d6`.

Result: no reproduced finding and no severity assigned. This is a bounded source review of the actual registered HTTP route and its production caller. It does not certify runtime deployment, database behavior or performance. No synthetic probe was warranted by a concrete reachable counterexample. Existing worker tests and release gates were not repeated.

## Reachable authority

The default export in `selected-face-analysis.post.ts` calls `libraryRoutes(event, 'selected-face-analysis', ...)` using router farm/version identifiers. It supplies no dependency overrides, geometry, source token, worker URL or current-context predicate.

`routes.ts` validates UUIDs, sets the authentication response headers and `Vary: Cookie`, enforces POST, checks the configured HTTPS origin with `checkMutationOrigin`, and rejects content encoding. It authenticates the session and obtains the sealed session record ID. The operation-specific session rate limit runs before the library runtime, body parsing and blob work; refusal is 429 and limiter failure becomes storage-unavailable. These checks are present in the actual caller, not just an injected fixture.

Both version reads use the same `readVersion` closure and authority. `PostgresLibrary.getVersion` enters `scoped`, which evaluates the account/session, checks an unrevoked farm membership in the transaction, then reevaluates the session before committing. The version query scopes both farm and version and excludes deleted versions. The caller maps a nonmember farm to 404 for this read, and foreign/missing versions to 404. Authentication loss remains 401. Final access errors propagate rather than becoming a geometry success.

## Request, geometry and operation limits

`readSelectedFaceAnalysisBody` requires JSON, bounds declared length and actual streamed bytes to 16,384, and uses strict nested schemas. The stream reader has a five-second upload timer, fatal UTF-8 decoding, bounded JSON depth/value/string limits, cancellation and lock release. The body contains only the digest, plate, exact instance identity and triangle index. Extra client geometry or authority fields fail parsing. This bounds retained accepted body bytes; it is not a claim that an upstream transport cannot allocate a larger incoming chunk.

`resolveSelectedFace` requires exactly one matching original instance. `sameInstanceKey` compares root build index, object ID, occurrence, root part, component kind and all component identity fields. Digest and plate must match the server mesh, and the triangle index must address that geometry's original indices. The executor takes plate-frame positions from the matched server instance and triangle indices from its geometry. The mesh reader copies the original indices, applies the reader's transforms to positions and freezes the nested model.

The route opens a real verified server 3MF source and calls `readVerifiedLibraryMesh` directly. No request value constructs a mesh or token. The source registry uses object identity in a private WeakMap: a structural lookalike cannot obtain registered facts or bytes. `BoundLibraryMesh` itself is a structural internal type, not a separate unforgeable token; this is not an HTTP authority bypass because the reachable route constructs it through the real reader. Calls to trusted internal factories with manufactured meshes do not demonstrate an HTTP exploit.

The operation's process-local `inFlight` lease rejects concurrent admitted work with 429 and has no queue. It spans source opening, mesh reading, execution, disposal, final authorization and serialization, and releases in `finally`. The executor separately has one process-owned active job and no queue; its immediate contention refusal does not create another route operation. Neither limit is a cluster-wide semaphore. The operation deadline is 5,000 ms; the executor deadline is 1,000 ms. These are cancellation/check boundaries, not proof that arbitrary filesystem or database promises always settle within those times.

The selected-face route uses the lower mesh-preview budgets: 6,144 parsed/expanded vertices, 2,048 parsed/expanded triangles, 32 occurrences/components and 1,048,576 logical output bytes. The shared parser accepts only lowered overrides. The source ceiling remains 512 MiB. The executor additionally checks shape, finite values, every triangle, edge incidence and its 16,777,216 logical-byte budget before charged allocations. Logical accounting is not a measurement of process RSS.

`serializeSelectedFaceAnalysis` measures the complete JSON envelope in UTF-8 against 16,384 bytes, validates its response shape and replaces oversized/invalid envelopes with fixed refusals. The actual caller returns that measured JSON with private/no-store caching. The cap applies to the selected-face JSON envelope, not framework-generated authentication/error pages or HTTP headers.

## Worker and source cleanup

The farm build runs the worker bundler after Nuxt. The bundler creates a self-contained Node ESM worker, restricts bundled source inputs and bare imports, and copies license notices. Runtime resolution accepts a readable worker under the canonical built `server/index.mjs` directory. Unsupported or missing packaging refuses analysis; there is no synchronous fallback. This review inspected that wiring, not a freshly produced bundle.

The production executor uses a real Node Worker with empty environment/arguments, fresh transferred geometry and job/generation/selection correlation checks. This is a bounded trusted worker, not an OS security sandbox. Success, refusal, timeout, abort and worker errors all pass through termination and exit awaiting. Unknown termination leaves the executor broken rather than replacing its slot. Candidate success then rechecks source facts and fully rehashes the borrowed source before release.

The source constructor copies and hashes actual bounded stream bytes into a private snapshot, verifies declared size/digest and inode identity, opens a read handle and removes owned paths when possible. Only it registers source tokens. Mesh publication requires live registered facts and a full snapshot rehash. Snapshot I/O is serialized; disposal closes authority before awaiting pending reads, closes the handle and removes only recorded owned paths. Removal failures retain ownership for explicit cleanup recovery and cannot reopen authority.

The route awaits disposal in the inner `finally`. It then calls the real `currentVersion` closure even when disposal failed and was converted to storage-unavailable. It compares version ID, digest, size, kind, storage location and deletion/purge state, checks cancellation/deadline and validates the success selection before serializing. Only afterward does the outer `finally` release operation admission. An initial precheck refusal or cancellation before source opening can return without this final read; those paths publish no geometry and own no source. Authorization is checked at the final database read, not held atomically through network delivery.

Geometry facts grant no apply, save, print or command permission. This route contains no such action.

## Evidence and limits

Commands used for evidence were bounded `git show <commit>:<path>` reads, with `sed -n`, `head` or `rg -n` excerpts; `git ls-tree -r --name-only <commit>` filtered for relevant names; and `git rev-parse <commit>:<path>` for the blob table below. Relevant outputs included the registered `libraryRoutes` call, the two `getVersion` calls through `readVersion`, `await disposeVerifiedSource(opened.source)` before `await input.currentVersion()`, and worker `terminate()` plus exit awaiting before slot release. Source copies were read directly from the immutable commit, not from the starter checkout's HEAD.

Navigation attempt: `~/.local/bin/gortex query symbol libraryRoutes --index primary --limit 5 --format json` failed because the daemon had no bound view for this worktree. Bounded Git source reads supplied the fallback; no indexing, hooks or daemon configuration changed. Baseline commands were `git status --short`, `git rev-parse HEAD`, `git worktree list --porcelain` and `df -h .`. Initial status was clean; starter HEAD was `49c4c572ad4343a97ef875b68c6aaa07cd9c36f2`; disk showed 168 GiB available. No implementation from that starter HEAD was substituted for the inspected commit.

No installs, services, simulator/hardware commands, browser runs, integration/acceptance suites, unit suites, builds, lint or typecheck were run. This report adds no release criterion. Integration and final acceptance remain deferred under repository policy. No code or tests changed; only this owned report is committed. No publication or deployment occurred.

## Exact inspected source blobs

All paths below are resolved within the inspected commit.

| Source path                                                                                       | Git blob                                   |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| `apps/farm/server/api/farms/[farmId]/library/versions/[versionId]/selected-face-analysis.post.ts` | `45dbd03c276f2b4c56c267b64dba24bf92aa27fc` |
| `apps/farm/server/utils/library/routes.ts`                                                        | `1ab1560f45970ea06b8a48442d4442ef8110fa75` |
| `apps/farm/server/services/authenticated-session.ts`                                              | `cf2be5e527980f6e1c3344b479ec1d2d85e3e813` |
| `apps/farm/server/utils/auth/boundary.ts`                                                         | `9f23a5ee6b5733339e31f1d61cfac8719d2e5245` |
| `apps/farm/server/utils/library/store.ts`                                                         | `e6413db1baa5f994cddf44036780ea923bc17de1` |
| `apps/farm/server/services/printer-assignments.ts`                                                | `ffe1957de17836baa70da892df3df19b55a740a1` |
| `apps/farm/server/utils/library/selected-face-analysis-route.ts`                                  | `48fca21bbdffc51086d52157399cb67f8b6c16bd` |
| `apps/farm/server/utils/library/organizer-source.ts`                                              | `26369b4febb235bff286817f1562babee66d83d1` |
| `apps/farm/server/utils/library/organizer-mesh.ts`                                                | `e9b08ddd85779a1ffff34bda14f51bad7501c82f` |
| `apps/farm/server/utils/library/mesh-preview-route.ts`                                            | `cfc7d6df7441b5f721eb766aef968f6a92892d93` |
| `apps/farm/server/utils/library/selected-face-executor.ts`                                        | `e3ecbac3f105351a3247f4f6de1b9732ba3efa00` |
| `apps/farm/server/utils/library/selected-face-protocol.ts`                                        | `dde10ff284043beaee05d4be00dfd7540edea1fc` |
| `apps/farm/server/workers/selected-face.worker.ts`                                                | `174199b9869eaf6ecef66c653f266f97a748fc49` |
| `packages/shared/src/print-file/3mf-mesh-read-model.ts`                                           | `b6cb6d09ec0d6396eef4446234f0187ec2a56d03` |
| `packages/shared/src/print-file/3mf-plate-model.ts`                                               | `a2a7512ec0350f78034a92fc71b66d68657f0a87` |
| `packages/shared/src/print-file/library-mesh-selection.ts`                                        | `da872c665488306af2d7579439d9082c9955a097` |
| `packages/shared/src/print-file/library-selected-face-analysis.ts`                                | `fd87ca6cc7e85b37ff716dc55d7c6c9de9e106be` |
| `scripts/build-selected-face-worker.mjs`                                                          | `d009ae8703729a6d991562dbdce486bd6570709c` |
| `apps/farm/package.json`                                                                          | `b0e1811c95d342c79ec59c3bb205d64de1ff6f4c` |
| `package.json`                                                                                    | `652aa0b005fa496c438f771aec4596e6e97529b6` |
| `apps/farm/nuxt.config.ts`                                                                        | `5d4b9cebf9783f3ec3aee83ce7adc7eb6c21822d` |

## Resource audit

The task recorded disk, Git and worktree baselines outside the repository in its assigned temporary directory. It created only bounded source copies, baseline text and a local resource ledger. Disposable source copies were removed after report verification; baseline and ledger files remain as bounded review evidence. No task-owned processes, services, containers, images, volumes, networks, dependencies, worktrees or build outputs remain. No pre-existing resources or other edits were removed. The final disk check reported 170 GiB available. No cleanup was blocked by ownership or active use.
