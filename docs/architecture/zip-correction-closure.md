# ZIP preservation correction closure

Reviewed correction SHA: `2cc7d7c7207949def264e36f3a7f1e8028c9cf88`.
Inspection checkout SHA: `af6368f83162355d97e7317ed83ab01e02c76b46`.
The two product files below are identical at these commits.

This review closes the three concrete counterexamples in
[the original ZIP review](zip-rewrite-review.md), which reviewed
`351cd10a5955e0be30c4af861f85d132921ee5ea`. That report remains the failure
history. Its original probes demonstrated successful CRC-colliding mutation,
EOCD emission after cancellation, and four payload reads after scan cancellation.
The correction changes those outcomes. Product files remained read-only.

## Findings and closure

### Copied-span collision evidence

The original 12-byte payloads `6f726967696e616c30303030` and
`6d6f646966696564192c2940` both have CRC-32 `3435cc06`.
`zip-rewrite.ts` now records SHA-256 for each copied raw-span chunk during
planning. Streaming hashes each reread chunk and compares its digest before
`yield emit(chunk)`. The literal mutation now throws `source-changed` and emits
zero chunks when the changed entry is first. It cannot emit the changed bytes
or EOCD. Earlier matching chunks can already have been emitted when a later
chunk fails; callers must await successful completion before publishing.

Both passes use `spanChunks`, starting at the same physical span offset and
advancing exactly 65,536 bytes, with a shorter final chunk. Reads copy bytes
into private buffers. Digests are private and ordered per span; the streaming
path also checks the digest count. A standalone second-chunk mutation confirmed
reads at offsets 0 and 65,536, each of length 65,536, and rejection before the
second yield.

Digest memory grows with chunk count, not payload buffering: 32 digest bytes
per chunk plus Buffer, array and Map overhead. For copied spans of lengths
`L_i`, digest payload is `32 * sum(ceil(L_i / 65536))` bytes. ZIP32 offsets and
the 1,024-entry ceiling bound this to roughly 2.04 MiB of digest payload even
before the final output budget is applied. This is not constant memory or a
measured heap bound. Accepted output is capped at 512 MiB by default. Planning
still validates and fingerprints before enforcing that output limit, so it is
not an early I/O budget. Each digest operation processes at most one 64 KiB
chunk, with transient copies rather than an archive-sized hash input.

`requireDigest` refuses missing WebCrypto or a missing digest function with
`integrity-unavailable`. A rejected SHA-256 operation maps to the same code
through `chunkDigest`; this rejection branch was inspected, not executed.
The missing-crypto probe executed and refused planning. There is no CRC-only
fallback. SHA-256 supplies collision-resistant evidence, not mathematical
certainty or proof that the source was immutable throughout planning.

### Cancellation after the central directory

The stream now checks the signal immediately before yielding EOCD, after the
central-directory yield resumes and after the output-length check. The literal
sequence of receiving the central chunk, aborting, then requesting the next
chunk throws `cancelled` and emits no EOCD. This satisfies the original narrow
counterexample. It does not redefine a later server transaction's final
cancellation point or retract chunks already delivered.

### Cancellation during validation

`rewriteZipEntry` passes the signal to `ZipArchive.scan` and translates the
reader's `cancelled` error into the rewrite's `cancelled` error. `scan` checks
before source chunks, supplies the signal to the active stream pipeline, and
checks cancellation on pipeline failure and completion. The original
200,000-byte STORE-entry sequence now aborts from its first 65,536-byte payload
read, reports `cancelled`, and makes exactly one payload read. No second chunk
is requested.

An arbitrary unresolved `ZipSource.read` promise remains non-interruptible
under this interface. Cancellation stops further reads and tears down the
pipeline; it does not cancel work inside an external source implementation.
DEFLATE pipeline teardown was inspected in source, not exercised by this
STORE-only literal probe.

## Preserved guards and ownership limits

The diff against the original reviewed product retains ZIP CRC-32 computation,
replacement CRC fields, local/central size checks, descriptor checks, actual
inflated-size overflow and final equality checks, final CRC equality, declared
per-entry and aggregate limits, and the declared compression-ratio refusal.
The cancellation changes add checks and pipeline options; they remove none of
those guards. This is source evidence, not a replay of unchanged guard tests.
The original stable-source preservation trace remains applicable. Directory
payload scanning and opaque-extra semantics retain the original report's limits.

The standalone raw-copy guarantee covers reread copied local spans against
their planning digests. Central metadata and archive comments use the planning
snapshot; the replaced payload is intentionally not reread. Planning is not an
atomic snapshot of a caller-owned mutable source. Matching planned chunks
cannot establish that bytes validated earlier were the same bytes later
fingerprinted if the source changes between those operations.

The [application design](../roadmap/organizer-application-design.md) separately
requires immutable, digest-bound source ownership, whole-source SHA-256
verification, and independent raw-byte result verification through the future
facade. These are still required. They neither excuse the original standalone
failures nor become implemented merely because this correction closes them.
This review makes no claim of whole slicer, model-semantic or printability
validation and does not authorize publication.

## Evidence and limitations

Executed on Node 24.22.2 against the actual TypeScript modules, without
installing dependencies or loading the existing test files:

```text
CRC collision: source-changed, zero chunks emitted
After central directory: cancelled, no EOCD
Validation scan: cancelled, payload reads = 1
Missing crypto: integrity-unavailable
Fixed boundaries: 65536-byte reads; changed second chunk refused before yield
```

The standalone script used explicit synthetic ZIP32 STORE records and literal
assertions. Its script and successful output remain outside the repository as
bounded review diagnostics. No probe attempt failed. Existing regression-test
source was inspected but those unchanged files were not executed. No unresolved
concrete finding remains in these three correction paths within this scope.

Gortex symbol navigation returned `search_symbols: context deadline exceeded`.
Bounded text searches and file reads supplied navigation; no index or daemon
changes occurred. Applied TypeScript review guidance and Unslop writing guidance.
The owned-file formatter is unavailable because this checkout has no executable
`node_modules/.bin/prettier`; no dependency was installed. Required evidence is
`git diff --check && test -s docs/architecture/zip-correction-closure.md`.
Lint, typecheck and build belong to the gate owner and were not run here.
Integration, database, security and end-to-end acceptance remain deferred under
repository policy. No services, hardware, containers, simulators, GitHub changes
or publication were used.

The resource baseline recorded a clean checkout and approximately 204 GiB free.
Only an external task ledger and bounded probe diagnostics were created; they
are retained for reproducibility. No task-owned processes or generated build
outputs remain, and no pre-existing resources were removed.
