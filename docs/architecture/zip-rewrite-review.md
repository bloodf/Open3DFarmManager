# ZIP32 replacement preservation review

Reviewed product SHA: `351cd10a5955e0be30c4af861f85d132921ee5ea`.

Scope: `packages/shared/src/print-file/zip-rewrite.ts`, existing `zip.ts`, the final writer and source-identity contract in `docs/roadmap/organizer-application-design.md`, and source inspection of the existing rewrite test file. Product files remained read-only. This review is a prerequisite for result writing, not approval to publish or implement that phase.

## Findings

### P1: CRC-32 does not prove copied bytes stayed unchanged

`zip-rewrite.ts:353` and `:467` fingerprint raw spans with CRC-32; `:530` through `:536` accept any stream with the same fingerprint. The public comment promises that the lazy stream throws on any source change. `bufferSource` retains caller-owned mutable bytes, so this is an executable contract failure, not an assumption about a future source implementation.

Literal counterexample: a stored copied entry contains hex `6f726967696e616c30303030`. Plan a rewrite of another entry, then overwrite that copied payload with hex `6d6f646966696564192c2940`. Both payloads have CRC-32 `3435cc06` and length 12. Keeping their identical local headers makes the full raw-span CRC identical too. The standalone probe completed the archive without error, reopened it through `ZipArchive`, and read the second payload. The copied entry is different from the planned source and still passes its ZIP CRC. No CRC metadata changes are necessary.

Narrow acceptance: fingerprint copied spans with a collision-resistant digest and reject this exact mutation before emitting EOCD. Keep the ZIP entry CRC-32 for ZIP compatibility. Retain the final design's immutable, digest-bound source requirement and independent raw-byte result verification; a ZIP CRC is not a substitute for either. This finding concerns the rewriter's mutable-source guarantee. The design's content-addressed server blobs reduce exposure but do not make the current standalone guarantee true.

### P2: cancellation after the central chunk still completes the ZIP

`zip-rewrite.ts:538` checks cancellation before yielding the central directory at `:539`, but `:542` emits EOCD without checking again. A consumer can receive the central chunk, abort the signal while the generator is suspended, and request the next chunk. The probe received EOCD signature `06054b50` and then normal iterator completion. This contradicts the documented cancellation-before-end-record contract at `:30` through `:33`.

Narrow acceptance: check the signal immediately before emitting EOCD. With the same sequence, the next iterator request must throw `ZipRewriteError` with code `cancelled`, and emit no EOCD. This does not change the later server transaction's explicitly defined final cancellation point.

### P2: validation scans ignore cancellation until the entry ends

`zip-rewrite.ts:454` through `:458` check the signal before `archive.scan`, but `zip.ts:285` accepts no signal and its read loop at `:329` through `:337` never checks one. The probe aborted from the first 65,536-byte payload read of a 200,000-byte stored entry. All four payload reads still occurred before planning eventually reported `cancelled`. A permitted entry can expand to 1 GiB, with 2 GiB across the archive, so an aborted request can continue substantial I/O and inflation work.

Narrow acceptance: propagate cancellation into this scan path, checking before subsequent source chunks and stopping the active pipeline. The same probe must refuse with `cancelled` without requesting the second payload chunk. Preserve all current size, CRC and compression-ratio checks. Cancellation cannot interrupt an arbitrary unresolved `ZipSource.read` promise under the current interface; that separate limitation should remain explicit.

## Preservation and refusal trace

For a stable source, the following paths agree with the narrow design contract:

- Raw local spans include the fixed header, name, local extras, compressed bytes and an optional descriptor. `readSpan` compares local version-needed, flags, method, time/date and raw name against the central record. CRC and sizes must match centrally or be all zero with descriptor bit 3. Descriptor bytes must match central CRC and sizes, in signed 16-byte or bare 12-byte form.
- Sorting spans by physical offset and requiring exact tiling from zero through the central offset refuses prefixes, gaps, overlaps and repeated local offsets. Central records remain in their original order. Each copied central record changes only its four-byte local offset. The output central-directory offset is computed from new local lengths and patched into EOCD; directory length, entry counts and archive comment stay unchanged.
- The replacement preserves the raw name, timestamp/date, version fields, attributes, comment and allowed extras. It changes method to STORE, retains only UTF-8 flag bit 11, writes fresh CRC and both sizes to local and central records, and omits its former descriptor. Clearing deflate-option bits and descriptor bit 3 is consistent with this transformation. Local and central extras are checked separately.
- The existing reader refuses duplicate names case-insensitively, invalid UTF-8 names, path traversal, encryption bit 0, unsupported methods, ZIP64 sentinel sizes/offsets/counts, multidisk archives and declared inflation limits. The writer further rejects unsupported flag bits, ZIP64 extras, known encryption/alignment extras, malformed extra framing, nonzero per-entry disk numbers and unexplained central-directory bytes. Replacement extras use an allow-list. Refusals are intentionally stricter than general ZIP support.
- Each output chunk is copied by `emit`; source reads and replacement data are also copied into private buffers. Caller mutation of a yielded chunk cannot alter private central/header/data buffers or another iteration. Copied entries are reread lazily. Central metadata and archive comments use the planning snapshot; they are not reread during iteration. The replaced payload is intentionally not reread. Do not interpret the implementation as rehashing the whole source at iteration time.
- Defaults bound entries to 1,024, central bytes to 4 MiB, names to 255 bytes, replacement to 64 MiB and output to 512 MiB. Overrides only lower limits. Copies use 64 KiB chunks, except bounded central/header records. Validation scans check actual inflated size and CRC with streaming inflation. The output-size check occurs after validation and fingerprinting, so it is not an early work budget for oversized input. Directory entries are skipped by the payload scan; this review does not claim every directory payload was inflated or CRC-validated.

No additional preservation defect was established in the stable-source offset, descriptor or method/flag transformation paths. Opaque extras on copied entries remain byte-identical; general support for their semantics was not inferred.

## Primary specification

Checked PKWARE's official [APPNOTE.TXT version 6.3.10](https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT), revised November 1, 2022. Sections 4.3.9.1 through 4.3.9.4 specify descriptor placement, ZIP32 versus ZIP64 widths and optional descriptor signature. Sections 4.4.4, 4.4.5, 4.4.7 and 4.4.16 define flags, methods, CRC and local-header offsets. These support the descriptor and offset interpretation above. No specification text or upstream implementation was copied into product code.

## Evidence and limits

A bounded standalone Node 24.22.2 script imported the actual TypeScript modules without installing dependencies. It built tiny synthetic STORE archives, asserted the CRC collision, reopened the changed result, and exercised both cancellation boundaries. Successful output:

```text
collision 6f726967696e616c30303030 6d6f646966696564192c2940 3435cc06 completed valid ZIP with changed copied payload
cancel after central: EOCD emitted and stream completed
cancel during scan: scan continued to next-entry boundary; first chunk reads 4
```

The first probe attempt failed because its own signature check read a three-byte payload as a four-byte integer. The probe was corrected to check chunk length and rerun successfully. This was not a product failure. The final probe, results, specification download and resource ledger are retained outside the repository as bounded diagnostics for unresolved findings.

Gortex symbol navigation returned `search_symbols: context deadline exceeded`. Bounded `rg` and direct file reads supplied navigation; no indexing or daemon changes were made. Applied the TypeScript review guidance and Unslop writing guidance.

No unchanged unit suites, dependency installs, services, browser checks, hardware, databases or containers were used. `git diff --cached --check` supplements the standalone probe. The owned-file formatter was attempted but unavailable because the checkout has no `node_modules/.bin/prettier`; no dependency was installed. Lint, typecheck and build belong to the gate owner and were not run here. Integration, database, security and end-to-end acceptance remain deferred under repository policy. No publication or GitHub mutations were performed.
