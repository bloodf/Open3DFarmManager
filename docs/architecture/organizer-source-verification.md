# Organizer streamed source verification

## Decision and evidence

Inspected code at `51fcc4fbf7136f8c4ca8911aad5a7a17bc600cfa`. This is a prerequisite contract, not an implemented facade. Product code remained read-only. Preserve the [final organizer design](../roadmap/organizer-application-design.md), with one runtime adaptation: the first apply profile owns verification and verified-source authority in the server adapter, rather than exporting a general shared `verifySource(ZipSource, expectedSha256)` function.

Actual facilities and constraints:

- `packages/shared/src/print-file/zip.ts` defines only `size` and asynchronous random-access `read(offset, length)`. It supplies no immutable ownership, stream, digest or cancellation contract. `bufferSource` aliases caller-owned memory. Neither freezing its wrapper nor a TypeScript brand protects its bytes.
- `apps/farm/server/utils/library/blob-store.ts` already uses `node:crypto` `createHash('sha256')` incrementally during `put`, with a bounded upload counter, private temporary file and content-addressed rename. Reuse this platform facility and file-handling pattern, not handwritten crypto. `read` opens a pathname stream on each call. Content addressing describes intended ownership; it does not prove that later pathname reads return the bytes hashed earlier.
- `apps/farm/server/utils/library/ingest.ts` exports `blobSource`, which collects each requested range through `BlobStore.read`. It is appropriate for existing metadata callers but is not a verified source. Do not silently strengthen its contract or change upload callers.
- `apps/farm/server/utils/library/routes.ts` binds uploads to the digest returned by storage and passes ranges into ingestion. `store.ts` records SHA-256, size and storage location; `addVersion` has no derived-source binding and its post-insert returned failure still needs the separate transaction correction. No completed migration or atomic filesystem-plus-SQL operation is implied here.
- `3mf-plate-model.ts` now exposes `readPlateModel` and keeps transform spans in a private WeakMap. `plate-arrangement.ts` now exposes `planPlateArrangement`, `bbox-quarter-v1`, numeric matrices, grid resolution and effective spacing. Reuse these implementations and domain semantics. A numeric matrix in a low-level plan is not permission to expose transform strings or edit spans through the organizer facade.
- The package serves browser/server consumers, but the actual ZIP reader currently imports Node streams and zlib. No incremental shared SHA-256 interface exists. WebCrypto `digest` requires a complete input buffer. Do not describe either current ZIP code or a new injected callback as a portable browser verifier.

Choose a server adapter with private disk snapshot ownership. No shared hashing injection, new dependency, toolchain change, ambient browser type shim or paid facility is needed. Browser consumers receive proposals and send choices plus reviewed digests through the existing design's route. A future bounded browser verifier remains unsupported until it has an independently justified platform implementation; it is not a prerequisite for server apply.

## Authority and ownership

Proposed owner: `apps/farm/server/utils/library/organizer-source.ts`. Only trusted server composition imports its constructor. It accepts the server's configured `BlobStore`, a live version selected under the existing authorization context, and the request's source digest. It must not accept a request-supplied `ZipSource`, pathname, hasher, callback, or claimed verification flag.

The route first checks writer authorization, same farm/item/version, live and unpurged state, kind `3mf`, storage location `server`, and exact lowercase hex64 equality between request and version SHA-256. Connector-relay storage refuses `unsupported-for-apply`. Digest equality is a precondition, not proof of bytes.

The adapter obtains the original through the configured server blob store, copies it into a fresh exclusively created private snapshot file, and hashes the exact bytes successfully copied. Use a private directory with mode 0700, file mode 0600, exclusive creation, and no public pathname or writable handle. Handle partial writes explicitly. Finalize only after EOF, exact size verification and completion of all writes; compare the computed SHA-256 against the live version digest. Close the writer and retain a read-only handle to the completed snapshot before issuing authority. Remove its pathname once safely supported by the platform, or retain it inside the private directory until disposal. Never reopen the original blob for planning or checking.

The trust boundary includes the server process, its configured storage implementation and operating-system file isolation. Trusted code must not mutate the snapshot. Arbitrary code with the same process authority or an administrator who can alter private files is outside this guarantee. Read-only file descriptors alone do not make other writable handles impossible. The snapshot constructor must retain sole ownership, expose only fresh copied read buffers internally, and never accept an untrusted assertion that a source is immutable.

An opaque object is registered in a module-private WeakMap whose value holds the snapshot handle, computed SHA, size, version binding and lifecycle state. Every operation checks membership and state at runtime. A cast, copied object, serialized token, public digest or structurally matching object cannot enter that registry. Do not export a registration function, token deserializer or capability factory taking caller callbacks. Trusted adapters in tests may exercise the real constructor with synthetic byte streams; that does not grant public consumers proof authority.

## Signatures and lifetime

These signatures specify future server code, not current exports. Domain proposal/choice/refusal types retain the final design. `LiveServerVersion` is an internal selection result, not a request DTO; the route supplies it from authenticated storage lookup.

```ts
// organizer-source.ts; server-only, private registry checked at runtime.
declare const authority: unique symbol
export type VerifiedSource = { readonly [authority]: true }
export type SourceResult =
  { readonly ok: true; readonly source: VerifiedSource } | ArrangeRefusal

export function openVerifiedLibrarySource(
  blobs: Pick<BlobStore, 'read'>,
  version: LiveServerVersion,
  requestSha256: string,
  options?: { readonly signal?: AbortSignal; readonly maxBytes?: number },
): Promise<SourceResult>
export function disposeVerifiedSource(source: VerifiedSource): Promise<void>

// organizer.ts; server-only facade. No public raw-source accessor.
export function planArrangement(
  source: VerifiedSource,
  choices: ArrangeChoices,
  signal?: AbortSignal,
): Promise<{ ok: true; proposal: ArrangementProposal } | ArrangeRefusal>
export function buildArrangement(
  source: VerifiedSource,
  choices: ArrangeChoices,
  reviewedPlanDigest: string,
  signal?: AbortSignal,
): Promise<
  | {
      ok: true
      archive: AsyncIterable<Uint8Array>
      check(result: ZipSource, signal?: AbortSignal): Promise<CheckResult>
    }
  | ArrangeRefusal
>
```

`CheckResult` is `{ ok: true } | ArrangeRefusal`. The checker accepts untrusted result bytes because proving their exact derivation is its job. It never registers that input as an original. The adapter's internal operations supply a bounded `ZipSource` over its private snapshot to the existing reader/writer; no public function retrieves that source or its handle.

One source belongs to one request. Preview disposes it after returning domain summaries. Save opens and verifies a new snapshot and recomputes the plan; there is no cross-request in-memory authority token. Within save, the same owned snapshot survives planning, lazy output consumption, independent result checking and the final pre-commit cancellation point. The route uses `try/finally` to dispose on success, refusal, abort, exception or consumer abandonment. Disposal is idempotent, marks authority closed before awaiting handle closure, stops active streams and removes only its own snapshot resources. Serialized operations prevent disposal racing a read; closed tokens refuse without I/O. Do not rely on WeakMap garbage collection to close files.

## Bounds, rereads and cancellation

The first profile caps original compressed bytes at 512 MiB, matching the writer's output ceiling; lower per-request limits are allowed, increases are not. Refuse invalid/nonintegral sizes, zero-length/non-ZIP input, size above the cap, truncation, extra bytes and size disagreement with the version row. Count actual incoming bytes before writes and hashing; never trust a declared length to terminate verification early. Use 64 KiB stream/read chunks and explicit complete-write loops. Bound disk by one snapshot per admitted request plus separately budgeted result storage. Admission must account for concurrent requests; this contract does not authorize unbounded temporary disk use.

Verification uses O(64 KiB) byte buffers plus constant hash state, and O(original bytes) private disk. No `arrayBuffer`, archive-wide `Buffer.concat`, or accumulating chunk array is permitted in this path. Reader metadata/model allocations retain their existing independent limits; this is not a claim that the entire organizer uses constant memory. The trusted stream must be configured with bounded chunks; reject an oversized supplied chunk rather than retaining it. Hash bytes from the same private copied chunk that is completely written, with no writable references escaping.

Check abort before opening storage, between chunks, after awaited reads/writes, before issuing authority and before each later snapshot read. Destroy the owned input stream on abort/error and remove the partial snapshot. Never hash an aborted prefix into a successful identity. A generic unresolved `ZipSource.read` cannot be forcibly interrupted; await its settlement and refuse before exposing bytes, issuing another read or emitting completion. Owned Node streams can be destroyed promptly. Retain the ZIP review's separate cancellation corrections in scan and immediately before EOCD.

Short snapshot reads before expected EOF, changed handle size, I/O failures or any detected digest disagreement invalidate the operation and prevent save. Rehash the complete private original before build output begins and again before successful `check` returns, comparing with the registered SHA; use the same bounded Node hasher. These checks detect damage but are not a substitute for exclusive snapshot ownership: concurrent arbitrary mutation between checks would still be unsafe. Output/check use only that snapshot, never a newly opened blob path or caller memory. Storage changing while initial copying produces either the exact expected digest or `source-changed`; no mixed stream gains authority unless its complete SHA matches.

Invalid public digests refuse at the route boundary; original mismatch/size change maps to `source-changed`, reviewed-plan mismatch to `plan-changed`, abort to `cancelled`, malformed ZIP to `unreadable-archive`, and failed derivation verification to `write-verification-failed`. Storage I/O failure uses the existing storage-unavailable route outcome. Diagnostic details remain server-side and accessible reasons remain pt-BR. No uncertain save retries automatically.

## Reviewed plan and stale review

Keep the final design's domain-separated digest exactly:

```text
SHA-256(UTF-8("o3dfm-organizer-plan/v1\n" + canonicalJson(x)))
```

The server uses Node `createHash('sha256')` here too. `x` contains the verified original SHA, profile `organizer-apply-v1`, algorithm `bbox-quarter-v1`, selected plate, plate count, normalized choices, validated bed, plate origin, grid resolution, effective spacing and its source, blocked rectangles and selected items `{ buildIndex, quarterTurns, transformText }`. Generate transform text privately from validated matrices with the final writer's deterministic number formatting; never accept caller transform text. Keep items in build order and blocked rectangles in the reader's deterministic order. Do not add transient file names, object identities, timestamps or user notes.

Construct a fixed-schema canonical object. Sort object keys recursively, preserve array order, emit no whitespace, use ECMAScript shortest finite number text and normalize negative zero to zero. Reject nonfinite values, undefined fields, sparse arrays and unexpected keys instead of letting JSON silently omit or coerce them. Use JSON string escaping with UTF-8 encoding and no locale formatting or Unicode normalization. Canonicalization includes nested rectangles and choices. Source-byte SHA covers the entire original ZIP, including comments and opaque entries, rather than parsed XML or ZIP CRCs.

Build rereads the owned original through `readPlateModel`, runs `planPlateArrangement` again and recomputes this canonical digest before obtaining private edits. Only an exact hex64 match to the reviewed digest allows output. A changed source, choices, geometry, algorithm or profile therefore invalidates review. Keep algorithm/profile versions pinned to their semantics and bump them for a semantic change; deployment changes must never reuse an identity for a different algorithm. Preview and save each recompute from independently verified original bytes. A forged digest can request a plan but cannot supply edits or bypass recomputation.

A matching plan digest does not prove the version is still live. Preserve the final design's `addDerivedVersion` source-row check under the farm transaction: same source version/farm/item, live/unpurged and same SHA, otherwise `stale-revision`. Snapshot lifetime does not hold a database lock across user review. Filesystem writes and SQL commit remain separate; failed cleanup can leave an orphan for retention. The provenance migration and rollback correction remain future work.

## Implementation order and literal acceptance

These are bounded future units, not authorization to implement in this documentation task.

1. **Own `apps/farm/server/utils/library/organizer-source.ts` and `tests/unit/library-organizer-source.test.ts`.** Implement private snapshot ownership and Node streaming SHA using existing storage facilities. Acceptance: exact synthetic original SHA succeeds; a same-size different stream, truncated stream, extra byte, over-limit stream and wrong expected SHA never issue authority. Mutating caller buffers or replacing the original storage path after verification cannot change snapshot reads. An object cast to `VerifiedSource` refuses. Abort and double disposal leave no owned file or open handle. Partial writes preserve every original byte. Assert bounded reads and no archive-wide allocation. No production blob-store behavior change is required.
2. **Own `apps/farm/server/utils/library/organizer.ts` and `tests/unit/library-organizer.test.ts`.** Compose the existing reader/placement, source registry and canonical plan digest. Add only a narrowly private internal helper in `organizer-source.ts` if needed; do not export a registry bypass. Acceptance: two verifications of identical bytes/choices yield equal plan digests; changing each bound field invalidates review; negative zero canonicalizes to zero; reordered object keys hash equally; nonfinite/undefined inputs refuse; changed source bytes refuse. Public proposals contain only domain summaries, no XML spans, transforms as strings or edit arrays. No duplicate reader or placement implementation.
3. **ZIP correction prerequisite, owned separately:** `packages/shared/src/print-file/zip-rewrite.ts`, `packages/shared/src/print-file/zip.ts`, and `tests/unit/print-file-zip-rewrite.test.ts` (`tests/unit/print-file-zip.test.ts` only if modified). Satisfy the literal CRC-collision and both cancellation cases already specified in [the ZIP review](zip-rewrite-review.md). This document does not rerun or duplicate that review. A server snapshot does not close the general mutable-`ZipSource` writer defect. If generic collision-resistant span checking remains needed, use the already Node-dependent ZIP implementation's platform SHA-256, not a public injected assertion or custom crypto; that owner must verify compatibility before changing it.
4. **Result-writing unit, only after unit 3:** `packages/shared/src/print-file/3mf-plate-model.ts` for a non-root-exported safe internal transform application/checking operation, `apps/farm/server/utils/library/organizer.ts`, and `tests/unit/library-organizer.test.ts`. Acceptance: recompute before writing; closure compares the result independently against the same private original and exact private edits; source rehash mismatch refuses; every copied byte and required central metadata matches; changing a copied entry with the review's CRC collision fails. Export neither XML spans nor arbitrary edit constructors. Preserve the raw-copy writer profile and existing refusal semantics.
5. **Later route/storage integration:** `apps/farm/server/utils/library/routes.ts`, `apps/farm/server/utils/library/store.ts`, `apps/farm/server/api/farms/[farmId]/library/versions/[versionId]/organize.post.ts`, and exact changed unit files `tests/unit/library-organizer-route.test.ts` and `tests/unit/library-organizer-store.test.ts`. Required provenance migration ownership is separate and not assigned here. Acceptance: authorized server-only source binding; finally-disposal after lazy output/check; final cancellation before transaction; stale source refuses; all failures after insert throw; no new result is reported saved without verification. No claim of completed database migration or integration acceptance.

All result writing still refuses assembly records, sliced selected plates, selected plate JSON/slice records, possible prime towers, nonprintable selected items and unsupported entries per the final qualified allow-list. Supporting these requires separate qualified profiles and provenance-backed fixtures. Geometric membership, repeated build occurrences, plate origins, component transforms, clearance, quarter turns, fixed item set and all-or-nothing placement remain unchanged.

## Validation and remaining work

The streaming hash placement has a concrete existing platform implementation; there is no need to invent a shared crypto facility. The facade is still unimplemented. ZIP review corrections, private transform/check operations, route binding, provenance/transaction work and resource admission remain implementation prerequisites. Portable browser-side streamed verification is deliberately unresolved outside this server profile.

For this documentation change, bounded code/design inspection and `git diff --check` are the evidence. The owned document passes Prettier 3.10.1 formatting checks; the formatter ran from an isolated temporary cache without repository dependency changes. No unit file changed, so no unit suite was run. Lint, typecheck and build belong to the gate owner. Browser/e2e, database, security integration, Go/RTSP and final acceptance remain deferred under repository policy. Gortex could not navigate this worktree because no view was bound; bounded text search supplied the evidence without daemon/index changes.
