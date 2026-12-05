# Bounded selected-face executor

## Decision and inspected boundary

Use one disposable `node:worker_threads` Worker per selected-face analysis in the farm's existing Nitro `node-server` process. A process-owned executor admits one job, with no queue. It terminates the Worker on every terminal path. Do not run `face_centre` on the request event loop, including as a fallback. This document specifies the next implementation unit; no executor or product capability exists as a result of this document.

The inspected head is `4adb365dc45640855bc5e8da3e78db1310fcd5bf`. The prerequisite is [the source-bound mesh read model](library-mesh-read-model.md), including its unimplemented geometry extraction and identity contract. This executor consumes that model; it does not replace extraction, loosen the strict profile, or reconstruct geometry from bounds.

Evidence at that head:

| Source                                                                | Constraint on this decision                                                                                                                                                                                                                                                                     |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/shared/src/orca-embedder/face-centre.ts`                    | `face_centre(pos, idx, tri, normal, dist = 1e-3, cos_tol = 1 - 1e-4)` is synchronous and has no cancellation argument. It rounds edge endpoints to four decimals, groups by undirected coordinate keys, and repeatedly scans incident triangles. A surrounding AbortSignal cannot interrupt it. |
| `packages/shared/src/orca-embedder/surface-tilt.ts`                   | `triangle_normal` and `tilt` already supply winding normal and tilt classification. Use their actual semantics, including inclusive five-degree thresholds.                                                                                                                                     |
| `packages/shared/src/orca-embedder/embedder-frames.ts`                | Shared vector normalization underlies both helpers. Retain its degeneracy cutoff and finite-value preconditions.                                                                                                                                                                                |
| `apps/farm/server/utils/library/organizer-source.ts`                  | `VerifiedSource`, `verifiedSourceFacts`, `rehashVerifiedSource` and `disposeVerifiedSource` keep source authority in the parent. A worker must never receive this capability, a path or archive bytes.                                                                                          |
| `apps/farm/nuxt.config.ts`                                            | Nitro preset is explicitly `node-server`. No worker entry or worker asset packaging is configured.                                                                                                                                                                                              |
| `apps/farm/package.json`                                              | Build currently runs `nuxt build` and copies LICENSE and THIRD_PARTY.md to `.output`. It does not produce a selected-face worker.                                                                                                                                                               |
| `package.json`, `packages/connector/build.mjs`                        | Node 22/24 is supported; esbuild 0.28.2 is already a root development dependency. Connector build demonstrates Node-targeted ESM bundling through its API. Reuse the tool, not Connector code or native imports.                                                                                |
| `scripts/test-pairing-http.ts`, `scripts/test-browser-device-http.ts` | Existing packaged-server launches use `node apps/farm/.output/server/index.mjs`. Do not assume a server chunk's `import.meta.url` is the server entry directory.                                                                                                                                |

Bounded searches for `worker_threads` and `new Worker` under apps, packages and scripts found no reusable executor. Gortex symbol navigation returned `search_symbols context deadline exceeded`; bounded `rg` and direct file reads supplied the evidence. No index or daemon configuration was changed. This is a packaging design supported by the existing Node/esbuild toolchain, not a claim that a packaged worker was built or run here.

## Build and resolve contract

Add `scripts/build-selected-face-worker.mjs` with `buildSelectedFaceWorker({ outputDirectory }): Promise<URL>`. Resolve its source entry relative to the script URL, never the caller's working directory. Bundle `apps/farm/server/workers/selected-face.worker.ts` and its shared helper imports with the existing esbuild API: `bundle: true`, `platform: 'node'`, `format: 'esm'`, `target: 'node22'`, `splitting: false`, `legalComments: 'external'`. Emit `selected-face.worker.mjs` into the supplied directory. Retain any generated legal-comments file and explicitly copy the applicable helper license/NOTICE files there; do not assume SPDX comments alone cause esbuild to emit legal notices. External imports may only be Node built-ins; do not import Nitro, Connector, database, network or native printer modules.

Extend the existing farm build command after successful `nuxt build` to invoke that script with `apps/farm/.output/server/workers` resolved from the repository script location. Run it before the existing notice-copy step. A bundle failure fails the build. Do not clear `.output` from this script. Retain required GPL port notices, AGPL project license and previous MIT notice; the existing `.output` license copies remain required. No new dependency, installation, service or host worker is needed.

Production resolves the worker from the trusted Node entry argument: canonicalize `process.argv[1]`, require the packaged `server/index.mjs` layout, then use `new URL('./workers/selected-face.worker.mjs', pathToFileURL(entry))`. Never resolve from a bundled facade's `import.meta.url`, the repository source tree, an HTTP parameter, or a runtime TypeScript loader. The asset must be a readable regular file within that server directory. A relocated `.output` retains this relative layout. Unsupported launch layouts, dev mode without a packaged entry, absent assets, or unavailable Worker support return `analysis-unavailable`; no synchronous fallback or source-path probing. Tests inject a trusted fixture URL through an internal factory, never through a public request.

The current tree has no such artifact: availability remains blocked until the build command, resolver and real-worker unit below land together. This path deliberately needs no unverified Nitro Rollup worker rewrite or special runtime asset API. Production packaging must retain the complete `.output/server/workers` directory and notices. This design does not authorize deployment or prove a release image's copy rules.

## Authority and exact messages

Only an already authorized library operation can call the facade. Resolve farm/library/version access before opening source, looking up selection membership or reporting geometry failures. Inaccessible, missing and foreign versions use the existing indistinguishable access refusal; do not reveal foreign digest, plate, instance, triangle count, worker outcome or version existence. Worker identity fields are correlation data, never authority.

Use this exact schema, with no optional geometry fields or extra properties. Names below are proposed types, not current exports. Validate every message at the boundary; accept no SharedArrayBuffer, getter-bearing object or arbitrary prototype. The internal source-bound model is immutable and server-produced, never a client-provided mesh.

```ts
type RootKey = { buildIndex: number; objectId: number; occurrence: number }
type InstanceKey = {
  rootPartKey: RootKey
  component:
    | { kind: 'direct' }
    | {
        kind: 'component'
        componentIndex: number
        partKey: string
        objectId: number
      }
}
type Selection = {
  sourceSHA: string
  versionId: string
  plate: number
  instanceKey: InstanceKey
  triangleIndex: number
}
type Binding = {
  protocol: 'selected-face-v1'
  jobId: string
  contextGeneration: number
  selection: Selection
}
type Execute = Binding & {
  kind: 'execute'
  positions: Float64Array
  indices: Uint32Array
}
type WorkerReply = Binding &
  (
    | {
        kind: 'ok'
        normal: [number, number, number]
        tilt: 'flat' | 'side' | 'tilted'
        centre: [number, number, number] | null
      }
    | {
        kind: 'refused'
        code: 'degenerate-geometry' | 'non-finite-number' | 'limit-exceeded'
      }
  )
type RefusalCode =
  | 'stale-selection'
  | 'cancelled'
  | 'limit-exceeded'
  | 'degenerate-geometry'
  | 'non-finite-number'
  | 'analysis-unavailable'
  | 'source-changed'
type AnalysisResult =
  | {
      kind: 'ok'
      binding: Binding
      normal: [number, number, number]
      tilt: 'flat' | 'side' | 'tilted'
      centre: [number, number, number] | null
    }
  | { kind: 'refused'; code: RefusalCode; reason: string }
```

`sourceSHA` is the exact registered lowercase 64-hex digest; `versionId` is the exact server version string. Plate is the existing 1-based number. Root and component indices and original `triangleIndex` are nonnegative safe integers; object IDs and part keys follow the strict reader's domain. Direct instances must not acquire a component index. Compare every key field, not labels or object ID alone. Component index is its original root component-list position. `triangleIndex` addresses the unchanged original triangle order in the selected instance's geometry. Never weld, reorder, drop or concatenate triangles.

The parent allocates job IDs as process-local monotonic decimal strings (maximum 20 UTF-8 bytes; refuse exhaustion) and context generations as safe integers. It holds an internal current-context predicate supplied by the owning authorized operation. A generation change, cancellation, changed digest/version/plate/key/triangle, missing instance or triangle outside the current geometry refuses as `stale-selection`. Repeated component references and repeated builds remain distinct. Never rebind to the nearest face. Bound version IDs and part keys to 1,024 UTF-8 bytes each before copying them; a longer otherwise valid selection refuses `limit-exceeded`.

Positions are flat xyz plate-frame millimeters for this single instance. Indices are flat original-order triples into those positions. No transform or normal supplied by a client crosses the boundary. The worker computes the selected triangle's winding normal and tilt, then calls `face_centre` with its existing defaults and that normal. A `null` centre is a legitimate geometric answer, not permission to substitute a centroid, click point or another face. Result exposes no internal mesh, patch membership, path, source token, recovery handle or exception text.

## Admission and preflight before geometry allocation

The facade owns an executor singleton for the one Node process, not one executor per request. Reserve its only slot before geometry work; a second authorized operation returns `analysis-unavailable` immediately, without queueing or opening another worker. The slot covers preflight, worker startup, computation, rehash and disposal. This is not a cross-process global quota: the next slice supports one farm process; replicas would require a separate ownership design and are not enabled by this contract.

Start a monotonic deadline at admission (`performance.now() + 1000`). Before source reads, cloning, plate-position allocation, typed-array conversion or worker creation:

1. Check authorization, abort, generation, verified source facts and all selection fields against the bound model. Keep the existing extraction limits; these worker limits do not admit a larger archive. If extraction is needed, its existing owner and budgets remain a prerequisite, not work hidden inside worker startup.
2. Inspect array lengths without copying. Require positive multiples of three, safe checked arithmetic, in-range indices, at least one triangle, and **at most 10,000 triangles in the selected instance**. The original model's local geometry and expansion limits still apply. Bound vertex count by the source model, including unused vertices; triangle count alone is insufficient.
3. Charge the full logical payload, parent-held geometry, derived geometry and planned worker/result copies before their allocation. Each number costs 8 bytes, each string its UTF-8 length, and each record or array 64 bytes plus contents, as in the mesh contract. Count typed arrays as arrays with numeric contents, not only their physical byte length. Count repeated copies independently. Reserve worst-case result envelope and its receiving copy before worker launch. The aggregate retained/derived/job input/output ledger must stay **at most 16,777,216 bytes**; also require each wire envelope to fit that ceiling. Checked addition/multiplication refuses before overflow or allocation. This conservative logical budget is not a JavaScript heap/RSS limit.
4. Scan immutable local vertices and indices, transforming corners into plate coordinates without constructing a second mesh. Validate finite transforms, coordinates, differences, cross products and squared normal length for every triangle; values below `1e-12` refuse `degenerate-geometry`. Check finite normals and safe rounding intermediates. Preserve reflection/winding and nonuniform scale exactly as the mesh contract specifies.
5. Count edge incidence over **all** triangles, even those later excluded by the helper's plane/normal filters. Use the helper's exact rounded-coordinate undirected key semantics, including Python-compatible halfway rounding and collapsed rounded endpoints. Export its existing `edgeKeys` as `roundedTriangleEdgeKeys` and use that same function in both preflight and helper; do not implement an approximately equivalent rounding routine. Preserve its per-triangle multiplicity, including repeated equal keys. For each incidence increment from `d` to `d + 1`, charge `2*d + 1` using checked safe-integer arithmetic. Stop before insertion when the sum would exceed **1,000,000**, so the map never contains more than 30,000 incidence entries. Charge key strings and map entries conservatively as records in the same logical ledger before insertion. No adjacency lists or pairwise comparisons are needed in preflight.
6. Recheck cancellation, deadline and context, then allocate fresh exact-length transferable buffers once, fill plate positions and unchanged indices, and release the temporary edge map. Yield and recheck at most every 256 triangles/vertices during scans and fills. The bounded counter map is the only preflight scratch allocation: shape and byte checks precede it, and each entry is charged before insertion. “Before allocation” means before each charged allocation, not an impossible promise of zero scratch memory.

Preflight and helper execution are separate checks: a caller cannot supply a trusted edge count. A cost exactly equal to a ceiling is allowed. Lower limits may be injected internally for tests; public input cannot raise them. Worker repeats shape, number, triangle and edge-budget validation before calling helpers. The existing helper takes `readonly number[]`, so the worker converts the two typed arrays once with `Array.from` only after reserving those two ordinary-array copies in the parent ledger and rechecking that reservation in the worker. Keep those arrays worker-local; do not group vertices into `Mesh` triples or clone them back. Parent checks before transfer are what prevent an oversized structured clone from happening first.

Transfer only the fresh `positions.buffer` and `indices.buffer` in `postMessage(message, transferList)`; no workerData geometry or ordinary-array clone. The source model's arrays never detach. Preflight reserves output bytes even though this protocol's numeric result is small. A malformed/oversized worker reply is discarded before copying into a public result. The trusted worker constructs only the fixed reply schema; this worker is a termination boundary for approved code, not a sandbox for arbitrary hostile code.

## Lifetime, deadline and cleanup

`createSelectedFaceExecutor({ workerURL, now })` returns `{ run(input, signal): Promise<AnalysisResult>, close(): Promise<void> }`. `run` accepts an internal source-bound model, Selection, generation, current-context predicate and a borrowed VerifiedSource. The facade `analyzeSelectedFace(input, signal): Promise<AnalysisResult>` supplies those values and owns no second queue. `executeSelectedFace(message): WorkerReply` is the pure worker-side geometry entry. The worker entry handles exactly one execute message, posts one reply, closes its parent port, and exits. The pure function may be synchronous because it runs only inside the disposable Worker.

Install parent `message`, `messageerror`, `error`, `exit` and abort handlers before posting input. Set the remaining-deadline timer before Worker construction. Check the monotonic deadline after startup, before posting, on reply, after rehash and before success. The deadline includes preflight and startup; a delayed reply never becomes success merely because the timer callback ran late. Node scheduling is not real-time: termination is requested at expiry and cleanup may finish later. Do not claim a 1,000 ms wall-clock response guarantee under a stalled host.

All terminal paths use one settlement latch. Abort requests Worker termination and resolves `cancelled`; deadline exhaustion resolves `limit-exceeded`; constructor, transport, helper exception, malformed reply, mismatch, early exit (including exit 0 without reply) or missing runtime asset resolves `analysis-unavailable`. A worker refusal maps only its allowed code. Timeout or abort wins over a buffered success once observed; a context change yields `stale-selection`. No partial result or automatic retry survives. Unknown worker error messages and stack traces stay out of user-facing copy.

On a candidate success, validate finite unit normal, allowed tilt, finite centre or null, protocol, job ID, generation and every selection field against the parent's saved binding. Recheck current authorized context and call `rehashVerifiedSource` before release. Digest failure propagates `source-changed` and discards geometry. Parent-side current-version access must still be valid when publishing; changed permissions use the indistinguishable access refusal, not a geometry-specific response.

In `finally`, request termination even after success, await Worker exit/`terminate()` completion, clear the deadline timer, remove every listener, drop transferred-buffer/message/result references and release scratch storage. Release the admission slot only after termination and parent finalization. If termination fails, mark the executor unavailable and retain the occupied slot; never admit overlapping work on a guessed exit. `close()` stops admission, cancels the active operation and awaits the same cleanup, without starting a replacement. Borrowed VerifiedSource disposal remains its caller's `finally` responsibility on every outcome; the executor must not dispose a source it does not own. An operation that opened the source must await its disposal before returning.

Public refusals carry stable codes and accessible pt-BR text, for example `stale-selection`: “A seleção não corresponde ao arquivo analisado.”; `limit-exceeded`: “A análise excedeu o limite permitido.”; `analysis-unavailable`: “A análise não está disponível agora.”; `cancelled`: “Análise cancelada.” Existing source/access refusals keep their established copy. Do not disclose private paths or resource identifiers.

## Independent literal acceptance cases

These are future unit expectations, not measurements or tests run for this document. Construct fixtures from the literals; do not derive expected values by calling the implementation under test.

| Synthetic input                                                                                                         | Literal expected observation                                                                                                                                                                                           |
| ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Positions `[0,0,0, 3,0,0, 0,3,0]`, indices `[0,1,2]`, direct identity instance, triangle 0                              | Normal `[0,0,1]`, tilt `flat`, centre `[1,1,0]`; three single-incidence edges cost 3. Binding is echoed exactly.                                                                                                       |
| Same triangle twice, indices `[0,1,2,0,1,2]`                                                                            | Three edges each have incidence 2, cost 12. This detects accidentally charging unique edges only.                                                                                                                      |
| 10,000 disjoint right triangles: for integer `k` from 0 to 9,999, corners `(4k,0,0)`, `(4k+1,0,0)`, `(4k,1,0)`          | Exactly 10,000 triangles, 30,000 singleton edges, edge cost 30,000; face-count preflight accepts. Adding the literal next triangle at k=10,000 refuses before buffer allocation.                                       |
| 577 copies of the literal first triangle                                                                                | Three incidences of 577 give cost 998,787, accepted by the edge limit. 578 copies give 1,002,252, refused despite only 578 triangles.                                                                                  |
| Budget-only incidence multiset `[1000]` versus `[1001]`                                                                 | Cost exactly 1,000,000 accepts; 1,002,001 refuses. This tests the counter directly, independent of geometry filtering.                                                                                                 |
| Budget ledger reserve at 16,777,216 versus 16,777,217 bytes                                                             | First accepts, second refuses before the allocation callback. Include array/record overhead and two copies explicitly in separate fixtures.                                                                            |
| Positions `[0,0,0, 1,0,0, 2,0,0]`                                                                                       | `degenerate-geometry`, no helper invocation or worker launch. NaN coordinate instead yields `non-finite-number`.                                                                                                       |
| Same object ID in another part, another root occurrence or component index                                              | `stale-selection`, no launch. A changed digest, version, plate or original triangle produces the same refusal. Unauthorized foreign version is rejected earlier through the access boundary without membership lookup. |
| Already aborted signal; abort while a fixture worker loops; fixture worker never replies; throws; exits 0 without reply | Respectively no launch; terminated/cancelled; terminated/limit-exceeded; analysis-unavailable; analysis-unavailable. Each leaves no live worker or listener and admits a subsequent job only after exit.               |
| Reply just after deadline; wrong job or generation; context changes while worker runs; rehash fails                     | No success: limit-exceeded; analysis-unavailable; stale-selection; source-changed. No retry or saved result.                                                                                                           |

Also prove transferred arrays detach only the parent's task-owned copies; the original immutable model is byte-identical afterwards. A second run while the first is terminating must refuse immediately. Test a synthetic mesh whose connected face centre is outside every member triangle and expect `centre: null`, preserving helper semantics. Use independent expected literals in the eventual fixture; do not replace this with a snapshot generated from `face_centre`.

## One implementation unit and stop condition

The next unit owns only these paths, after the source-bound read model prerequisite is implemented:

- `packages/shared/src/orca-embedder/face-centre.ts`: export `roundedTriangleEdgeKeys` from the existing `edgeKeys` body and update its internal callers without changing arithmetic or helper semantics.
- `apps/farm/server/utils/library/selected-face-protocol.ts`: exact types and bounded message validation, logical-byte accounting, streaming incidence budget and pure `executeSelectedFace(message): WorkerReply`.
- `apps/farm/server/utils/library/selected-face-executor.ts`: process singleton, `createSelectedFaceExecutor`, `analyzeSelectedFace`, packaged-entry resolver, source/context checks, admission and termination lifecycle.
- `apps/farm/server/workers/selected-face.worker.ts`: one-message Node worker entry importing the pure operation; no Nitro initialization or source authority.
- `scripts/build-selected-face-worker.mjs` and `apps/farm/package.json`: bundling and farm build wiring described above, preserving existing notice copies.
- `tests/node/selected-face-executor.test.ts`: literal protocol/budget/authority cases and real Worker lifecycle tests. Build worker fixtures into a unique task-owned directory, then remove it in test cleanup. Use tiny inline synthetic worker programs for looping, throw and exit cases; no HTTP server or host service.
- `tests/node/selected-face-worker-build.test.ts`: build the actual entry into an isolated temporary `server/workers` layout, resolve it through a trusted fake `server/index.mjs` entry, relocate that layout and execute its real worker. Assert a literal triangle result, no unresolved workspace/source imports, and required notices. Do not start Nitro or a browser.

Acceptance requires both exact changed test files to pass with Node's runner reporting only those two files:

```sh
node --test --test-concurrency=1 tests/node/selected-face-executor.test.ts tests/node/selected-face-worker-build.test.ts
```

Keep all existing affected-file assertions. A changed existing test is added by its exact path only; unchanged helper or contract suites are not replayed. Assertions must exercise actual termination and source preservation, not only mocked `terminate` calls. The native gate separately owns `npm run lint`, `npm run typecheck` and `npm run build`; they are not unit tests. Build acceptance must confirm the worker and notices exist in the real `.output/server/workers` location. No browser validation, benchmarks, integration, database, security acceptance or e2e suites are authorized here; final integration remains deferred under repository policy.

Stop when this single unit proves the runtime boundary and refusal behavior. It grants no automatic geometry mutation, insertion, nearest-face rebinding, command authority, archive write, result save, recovery or retry permission. There is no new route, database schema, frontend or hardware behavior in the unit. An unavailable packaged boundary must remain `analysis-unavailable`, never fake synchronous signal cancellation.

This document changes no executable files. Its validation is an owned-file formatting check and `git diff --check`; there are no changed unit test files to run. Runtime packaging and termination evidence remain acceptance work for the implementation unit, not claims made by this specification.
