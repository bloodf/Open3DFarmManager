# Library mesh HTTP authority review

Reviewed source: `01daa872137f33dada8f442f4709d7378bf87e92`.
The checkout HEAD matched that commit and had no tracked or untracked changes
at the baseline. The reviewed implementation blobs matched that commit;
this review adds only this document. No later implementation delta was observed.

## Result and evidence limits

No concrete authority bypass or unbounded geometry-result allocation was found
in the inspected integrated code. This is a source review, not a passing runtime
verification. New, task-local probes targeted the real `libraryRoutes` with
mock session authority, store and blob reads. The runner selected exactly one
new probe file but collected zero tests: the checkout lacks generated Nuxt
TypeScript configuration and, after disabling configuration discovery only in
the temporary runner configuration, cannot resolve `nuxt/server`.
No probe assertion ran. No unchanged tests, database, server, browser or
integration suite ran. Dependencies were not added to the repository.

Gortex navigation failed with `search_symbols: context deadline exceeded`.
The review used bounded text searches and reads instead; no graph was indexed.

## HTTP authority

The actual `mesh-preview.post.ts` delegates to `libraryRoutes(event,
'mesh-preview', { farmId, versionId })`. In `routes.ts`, both UUIDs are checked
before runtime use. `boundary` requires POST, the configured origin and no
content encoding. The route authenticates the session, resolves its sealed
record ID and consumes `library:mesh-preview:<sessionRecordId>` rate capacity.
A failed limiter refuses before store or blob work. Preview is an ordinary
library read, outside `MUTATIONS`, while retaining the POST origin boundary.

`readMeshPreviewBody` requires JSON and streams at most 1 KiB with four JSON
values and depth two. Its strict schema accepts only lowercase SHA-256 and
plate 1 through 256. The route then calls `getVersion` with the sealed session,
idle policy, farm and version IDs. `store.ts:getVersion` uses `scoped`, which
checks the live session/account and unrevoked farm membership. Its SQL selects
by both farm and version with a live-row condition. Missing or foreign versions
return not-found; forbidden farms become 404 for this read. These failures
precede `meshPreview`, so the source contains no blob-read path for them.
The digest is an equality condition after row authorization, never a grant.

## Source, counts and geometry

`mesh-preview-route.ts:precheck` refuses non-server/non-3MF rows, deleted or
purged rows, mismatched or malformed SHA, and nonpositive, unsafe or over
512 MiB sizes before admission or blob access. `organizer-source.ts` repeats
the source checks, copies through bounded chunks into a private snapshot and
checks actual size and SHA. Its module-private registry owns source authority.

The route passes lower-only reader limits of 6,144 parsed and expanded
vertices, 2,048 parsed and expanded triangles, 32 occurrences, 32 components
and 1 MiB logical output. `3mf-plate-model.ts` charges parsing and expanded
occurrences before instance/matrix allocation. `3mf-mesh-read-model.ts:plan`
charges geometry, strings, matrices and transformed positions before building
the result. Repeated geometry consumes expanded budgets for each occurrence.
These are whole-read mesh budgets, not only selected DTO length checks.

The 1 MiB logical-output limit is not a 1 MiB archive-I/O limit. The source
facade allows 4 MiB individual ranges, assembles reads up to the parser part
limit and retains the parser's 128 MiB XML budget. The route does not lower
those archive/parser limits. Thus a claim that the entire HTTP operation reads
or allocates at most 1 MiB would contradict the actual implementation.

The shared reader composes build/component transforms and subtracts the plate
origin once. The DTO copies `platePositionsMm` and original triangle indices;
it applies no further transform or winding change. Identity retains build
index, root object, occurrence, root part and direct/component identity.
`meshDisplayDTO` caps 32 instances, counts repeated vertices/triangles and
caps each identity string at 1,024 UTF-8 bytes before DTO array copies. It
checks target identity, duplicate keys, finite positions and index ranges.
`serializeMeshDisplay` accepts at most 1,048,576 UTF-8 bytes of the complete
success envelope before the route creates its Response.

## Final authorization and lifetime

`organizer-mesh.ts:readVerifiedLibraryMesh` checks registered facts, uses the
strict reader, rechecks facts and fully rehashes the snapshot before binding
geometry to the registered version and SHA. `meshPreview` awaits disposal in
`finally` before its successful second authorized `getVersion` call. The
second read uses the same farm/session authority and must match ID, SHA,
size, kind, location and live state. A reader refusal does not need that
second read because it returns no geometry.

Disposal closes authority before waiting for pending reads, closes the handle
and removes owned snapshot paths. Disposal failure prevents success; the
extraction lease releases in the outer `finally` only after disposal settles.
There is one process-local extraction slot with immediate 429 on contention,
not a deployment-wide semaphore. Failed cleanup retains ownership for explicit
recovery; lease release alone does not prove deletion succeeded.

The DTO has no source handle, path, bytes or matrices. It explicitly reports
`analysis: 'unavailable'`. This endpoint offers no save, print or apply grant,
and digest equality supplies none. Successful responses use private no-store
caching. A second authorized read cannot eliminate revocation after that read;
no stronger transaction-wide authorization claim is made here.

## Pending verification

The blocked original probes cover method, origin, absent session, invalid
UUID, rate refusal, foreign-version zero blob reads, the 512 MiB precheck and
wrong-source SHA. Success geometry, transform/origin values, exact budget
boundaries, reauthorization races and disposal/lease interleavings were traced
in source but were not executed. Native lint, typecheck and build remain the
owning gate's responsibility. Integration and final acceptance remain deferred.
