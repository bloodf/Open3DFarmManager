# Moonraker upload outcomes

This reference records what the Connector upload helper and its current test source establish. It does not define a new upload contract.

## Source basis

The local implementation is [`upload.ts` at base `53397c9a40bbfbdb6073e810e56937364b22d5df`](https://github.com/Open3DFarmManager/Open3DFarmManager/blob/53397c9a40bbfbdb6073e810e56937364b22d5df/packages/connector/src/moonraker/upload.ts#L1-L65). The related Node test source is [`moonraker-upload.test.ts` at the same base](https://github.com/Open3DFarmManager/Open3DFarmManager/blob/53397c9a40bbfbdb6073e810e56937364b22d5df/tests/node/moonraker-upload.test.ts#L12-L78). The test source is read as evidence only; it was not executed for this audit.

The pinned upstream contract is [Moonraker file manager upload documentation at `6a4006717457dd2162eace93324608e6878d5dbb`](https://github.com/Arksine/moonraker/blob/6a4006717457dd2162eace93324608e6878d5dbb/docs/external_api/file_manager.md#L1051-L1142). It defines `root` as `gcodes` by default, allows `gcodes` and `config`, supports a relative subdirectory through the filename or `path`, creates a missing subdirectory named by `path`, and reports an error when a directory in the filename does not exist (lines 1051-1057, 1078-1088). Optional `checksum` is SHA256; a mismatch returns 422 (lines 1089-1093). The response includes uploaded item `size` in bytes (lines 1102-1137). Successful uploads return 201 and a `Location` header with the full uploaded path (lines 1139-1141).

Gortex could not query `openfarm` because its daemon reported that this worktree had not been bound to a view. This audit left the daemon and index unchanged and used bounded source reads instead.

## Current helper behavior

`uploadMoonrakerFile()` returns `Promise<void>`. It builds a multipart `POST` to `/server/files/upload`, sends the form field `root` with value `gcodes`, and streams the file as `application/octet-stream` (lines 17-46). It replaces carriage return, line feed, double quote, and backslash in `input.name` with underscores (line 25). That protects the multipart filename field from those characters; it does not reject path separators or establish a safe destination path. The Qidi adapter separately accepts only a plain `.gcode` filename ( [`qidi/index.ts`](../../packages/connector/src/qidi/index.ts#L212-L221)).

The helper does not send `path`, `checksum`, or `print`; it cannot request a subdirectory or server-side checksum comparison through this call. It does not inspect the response body, `item.path`, `item.size`, or `Location`. It cancels the response body, then treats any `response.ok` status as success. Thus a 2xx response other than the documented 201 also resolves, while an HTTP 201 without a valid item or `Location` also resolves. Redirects are rejected (`redirect: 'error'`, line 45).

The helper maps 401 and 403 to `unauthorized`, 413 to `too-large`, and all other non-2xx statuses to `offline` (lines 48-51). A thrown error maps to `aborted` when the caller signal is aborted, `timeout` when the internal 30-second signal is aborted, and otherwise `offline` (lines 27-28, 52-60). The error carries only one of `unauthorized`, `too-large`, `timeout`, `aborted`, or `offline` and a fixed message (lines 5-14). The helper destroys the request body and file stream in `finally` (lines 61-64).

The Node test source checks multipart root, filename and contents, mappings for 401, 403, and 413, plus an abort and a server that does not answer. These are test definitions, not results for this audit. They do not define server storage state after a disconnect or timeout.

## Outcome cases

The table distinguishes what the current code can identify from what the sources cannot establish. “Before send” means a known local rejection before a request can be accepted. “Verified completion” means the helper has evidence of the stored file and its identity. “Post-send unknown” means request bytes may have reached Moonraker, but the helper cannot establish whether the file was stored. The current helper has no verified-completion outcome.

| Case | Source observation | Outcome class available to caller |
| --- | --- | --- |
| Unsupported target or failed authorization in the runtime dispatcher | `uploadFile()` rejects these before it calls the Moonraker helper ([`file-upload.ts`](../../packages/connector/src/runtime/file-upload.ts#L112-L126)). | Before-send rejection at that caller boundary. |
| Filename containing CR, LF, quote, or backslash | The helper substitutes `_` in the multipart filename. It does not report that substitution to the caller (`upload.ts`, line 25). | No distinct result; a later resolved promise does not report the effective name. |
| Slash or subdirectory in the filename | The helper leaves `/` untouched. The upstream API treats filename path components as relative to the root and errors if a referenced directory does not exist. The helper does not expose `path` (`upload.ts`, lines 25-32; upstream lines 1051-1088). | An HTTP error is `offline`; success does not report the final path. |
| Existing filename, overwrite, or collision | The local source does not check for an existing file or select an overwrite policy. The cited contract describes a `create_file` response but this local helper does not inspect it (upstream lines 1102-1128). | Unknown from local evidence; no collision-specific result. |
| Partial body transmission | The source streams the file and destroys streams on exit. It has no upload progress, byte count, or partial-upload result (`upload.ts`, lines 29-34, 61-64). | If an error occurs after transmission begins, storage may be unknown. |
| Timeout before any body bytes are sent | A 30-second abort signal is combined with the caller signal. The catch maps it to `timeout` without recording whether transmission started (`upload.ts`, lines 27-28, 52-60). | `timeout`; cannot prove this was pre-send. If independently known to precede transmission, it is a pre-send failure, but the helper does not provide that fact. |
| Connection drop after body bytes are sent | The helper catches a fetch failure as `offline` unless an abort signal won. It has no server-side status query or idempotency key (`upload.ts`, lines 52-60). | Post-send unknown; `offline` does not prove storage failure. Do not automatically retry an unknown outcome. |
| Disk full on Moonraker | No local source observes Moonraker's filesystem. A resulting HTTP status other than 401, 403, or 413 maps to `offline`; a connection lost during the response maps to `offline` or `timeout`. | May be an HTTP-reported failure or post-send unknown. Storage state and status are not established by this helper. |
| File too large | There is no local size limit or preflight. An HTTP 413 maps to `too-large`; other server behavior follows the general status mapping (`upload.ts`, lines 48-51). | `too-large` only when a 413 response arrives; this does not establish whether every oversized upload is rejected before storage. |
| Optional checksum mismatch | The upstream contract allows a checksum and returns 422 for mismatch (upstream lines 1089-1093). The helper sends no checksum, and maps 422 to `offline` (`upload.ts`, lines 36-51). | No checksum-specific result; `offline` cannot distinguish mismatch from another status. |
| Unexpected HTTP status | 401/403 map to `unauthorized`, 413 to `too-large`, other non-2xx statuses to `offline`; any 2xx resolves (`upload.ts`, lines 48-51). | The fixed error union loses status detail. A 2xx is not verified storage. |
| Invalid or missing success body, item size, or `Location` | The helper cancels the response body without parsing it and does not read headers (`upload.ts`, lines 46-47). | Any 2xx resolves, even when the documented response details are absent or invalid. No verified-completion result. |
| Caller cancellation | The caller's `AbortSignal` is combined with the timeout; if it is aborted by catch time, the helper reports `aborted` (`upload.ts`, lines 27-28, 54-56). | The reason is known, but whether cancellation occurred before or after server storage is not. Post-send cancellation remains unknown. |

## Limits of the current result type

`Promise<void>` communicates only resolve or reject. On resolve, the caller receives no server path, byte count, status, or storage identity. On rejection, the error union communicates one coarse category. It does not preserve HTTP status, request progress, whether the server saw the complete body, or whether storage completed.

Therefore `timeout`, `aborted`, and `offline` are not proof that upload failed. A timeout before sending may be a known non-delivery only when transmission state is independently known; this helper does not expose that state. After a request may have reached Moonraker, callers must treat the result as unknown and must not automatically retry it. Likewise, an HTTP success alone is not verified storage because the helper neither requires the documented 201 nor checks `Location` or the returned item.

These statements are source observations, not executed fixtures or hardware proof. The test file contains synthetic loopback test definitions. This audit ran no tests and contacted no printer.

## Deferred acceptance

The Mac-owned runtime caller and status work remains in [`runtime/file-upload.ts`](../../packages/connector/src/runtime/file-upload.ts#L112-L160) and [`qidi/index.ts`](../../packages/connector/src/qidi/index.ts#L212-L221). That work must decide how user-visible status handles a resolved upload, a known pre-send rejection, and an unknown post-send result. This audit does not prescribe a new return type or protocol.

Issue995 feature implementation remains blocked first by G0, then by G1 and #992. Allocation and phase gates remain prerequisites. Any later scoped tests must cover caller/status acceptance and source-defined outcomes without sending commands to physical printers. This document does not claim implementation, runtime, simulator, or E2E completion.
