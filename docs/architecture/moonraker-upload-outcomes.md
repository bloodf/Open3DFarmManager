# Moonraker upload outcomes

This reference records what the Connector Moonraker upload helper accepts as a stored-file receipt, and what its failures can and cannot tell a caller. It does not change the public result type, the error reasons, or any caller or protocol contract.

## Basis

| Item              | Value                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Local base        | `8cedacfba387b25669625941527b9ddd1a7c9f5e`. Before this change, `packages/connector/src/moonraker/upload.ts` and `tests/node/moonraker-upload.test.ts` were byte-identical to `53397c9a40bbfbdb6073e810e56937364b22d5df`.                                                                                                                                                                                                                                                               |
| Earlier audit     | `docs/architecture/moonraker-upload-outcomes.md` at `216188a9179264885eaf24f935835e38d20ce66e`. This document replaces it for the current helper.                                                                                                                                                                                                                                                                                                                                       |
| Upstream contract | [Moonraker `file_manager.md` lines 1051-1142 at `6a4006717457dd2162eace93324608e6878d5dbb`](https://github.com/Arksine/moonraker/blob/6a4006717457dd2162eace93324608e6878d5dbb/docs/external_api/file_manager.md#L1051-L1142), plus `FileUploadHandler.post` in `moonraker/components/application.py` at the same commit.                                                                                                                                                               |
| Changed files     | [`upload.ts` at `70e1c490998d88b310c69245e697cfe46fd195a9`](https://github.com/bloodf/Open3DFarmManager/blob/70e1c490998d88b310c69245e697cfe46fd195a9/packages/connector/src/moonraker/upload.ts#L17-L172), [`moonraker-upload.test.ts` at the same revision](https://github.com/bloodf/Open3DFarmManager/blob/70e1c490998d88b310c69245e697cfe46fd195a9/tests/node/moonraker-upload.test.ts), and this document. The coupled Qidi simulator and its fixtures are in the same candidate. |

Upstream facts used here: a successful upload returns HTTP 201 with a bare JSON object (not wrapped in `result`) containing `item` (`root`, `path`, `size`, among others), `action` (`create_file`), `print_started` and `print_queued`. It sets an absolute `Location` header to the uploaded file, with each path component URL-escaped. An optional `checksum` form field holds a SHA256 hex digest; the server compares it with the digest of the streamed file before it finalizes the file, and answers 422 on mismatch. A filename may contain relative directory components under `root`.

## What the helper now requires

`uploadMoonrakerFile()` still returns `Promise<void>` and still rejects with `MoonrakerUploadError` and one of `unauthorized`, `too-large`, `timeout`, `aborted` or `offline`, with a fixed message that never contains the API key, response body or local file path.

Before sending, it computes the effective filename by replacing CR, LF, double quote and backslash with `_`, as before. It then refuses, with `offline` and without any request, an effective name that is empty, absolute, contains an empty, `.` or `..` component, or contains NUL or another control character. It does not normalize the path. A caller signal that is already aborted rejects with `aborted` and sends no request.

The request stays a single streamed multipart `POST` to `/server/files/upload` with `redirect: 'error'`, the `root` field set to `gcodes`, the file part, and a trailing `checksum` field. The checksum is the SHA256 of the bytes actually streamed from the file, computed in the same pass; the file is not buffered. No `print` field, extra request, retry or status query is sent.

The promise resolves only when all of these hold:

- the request body generator ran to completion, so the size and checksum describe the complete streamed file;
- the status is exactly 201;
- the response body is at most 64 KiB, valid UTF-8 and valid JSON;
- `item.root` is `gcodes`, `item.path` equals the effective filename, and `item.size` equals the number of file bytes streamed;
- `action` is `create_file`, and `print_started` and `print_queued` are each either absent or the boolean `false`; any other value, such as `"true"`, `1` or `null`, is refused;
- `Location` resolves to the same origin as the request, has no query or fragment and no dot segments, and its path is `/server/files/gcodes/` followed by the same components after one `decodeURIComponent` per component.

Any other 2xx, a missing or malformed receipt, or any mismatch rejects with `offline`. 401 and 403 still map to `unauthorized`, 413 to `too-large`, and every other non-201 status to `offline`. A thrown error maps to `aborted`, then `timeout` (30 seconds), then `offline`, as before. The response body is read through one reader that is cancelled on every path, and the request body and file stream are destroyed in `finally`.

A resolved upload is API evidence that Moonraker reported this file, path and size, and that it accepted the checksum. It is not evidence of physical durability, of printer hardware behavior, or of any vendor firmware.

## Outcome cases

“Pre-send rejection” means the helper refused before any request. “Verified receipt” means the resolve conditions above held. “Post-send unknown” means the request may have reached Moonraker and the helper cannot say whether the file was stored.

The runtime dispatcher rejects an unsupported target or failed authorization before calling the Moonraker helper ([`file-upload.ts` at `e883978d578e1d5fc5dbb49cc430209152b58385`, lines 112-126](https://github.com/bloodf/Open3DFarmManager/blob/e883978d578e1d5fc5dbb49cc430209152b58385/packages/connector/src/runtime/file-upload.ts#L112-L126)). This caller-boundary rejection does not change the helper’s post-send uncertainty rules.

| Case                                                                            | Helper behavior                                                                                                                                          | Outcome class                                                                                            | Test definition (`tests/node/moonraker-upload.test.ts`)                                                                       |
| ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Canonical stored upload                                                         | 201 bare receipt, matching path, size and `Location`, checksum of the streamed bytes                                                                     | Verified receipt                                                                                         | `streams multipart and maps failures without exposing keys`; `canonical 201 receipt with checksum of streamed bytes resolves` |
| Relative subdirectory, literal `%`, Unicode                                     | Sent as given; `Location` decoded once per component and compared                                                                                        | Verified receipt when the receipt matches                                                                | `canonical 201 receipt…` (`sub dir/50% ü.gcode`); `mismatched or malformed receipts…` (`50%2525` is rejected)                 |
| CR, LF, quote or backslash in the name                                          | Replaced with `_`; the effective name must match the receipt                                                                                             | Verified receipt for the effective name                                                                  | `canonical 201 receipt…` (`a"b\c\r\n.gcode` → `a_b_c__.gcode`)                                                                |
| Absolute, empty, dot or traversal component; NUL or control character           | `offline` before any request                                                                                                                             | Pre-send rejection                                                                                       | `invalid paths and pre-aborted signals never send a request`                                                                  |
| Caller signal already aborted                                                   | `aborted` before any request                                                                                                                             | Pre-send rejection                                                                                       | `invalid paths and pre-aborted signals…`                                                                                      |
| Empty or unverified 2xx (200, 204, 201 without body or with `{}`)               | `offline`                                                                                                                                                | Post-send unknown                                                                                        | `rejects a 2xx without a verified stored-file receipt`; `mismatched or malformed receipts…`                                   |
| Wrapped `result`, wrong root, path or size, wrong `action`, positive print flag | `offline`                                                                                                                                                | Post-send unknown                                                                                        | `mismatched or malformed receipts reject once without retry`                                                                  |
| Print flag present but not a boolean (`"true"`, `1`)                            | `offline`                                                                                                                                                | Post-send unknown                                                                                        | `malformed print flag … rejects once` (two cases)                                                                             |
| Missing, cross-origin, wrong-path, dot-segment, query or undecodable `Location` | `offline`                                                                                                                                                | Post-send unknown                                                                                        | `mismatched or malformed receipts…`                                                                                           |
| Invalid UTF-8, malformed JSON, body over 64 KiB                                 | `offline`; reader cancelled                                                                                                                              | Post-send unknown                                                                                        | `mismatched or malformed receipts…`                                                                                           |
| Checksum mismatch (422), disk full or other server error (500, 507)             | `offline`                                                                                                                                                | Server-reported failure; storage not proven by the helper                                                | `server checksum mismatch, disk-full and oversize are errors…`                                                                |
| File too large (413)                                                            | `too-large`                                                                                                                                              | Server-reported failure                                                                                  | `streams multipart…`; `server checksum mismatch…`                                                                             |
| 401 or 403                                                                      | `unauthorized`                                                                                                                                           | Server-reported failure                                                                                  | `streams multipart…`                                                                                                          |
| Connection dropped after the server read the whole body                         | `offline`                                                                                                                                                | Post-send unknown                                                                                        | `post-body drop and truncated 201 stay unknown…` (fixture holds the complete bytes)                                           |
| Truncated 201 response                                                          | `offline`                                                                                                                                                | Post-send unknown                                                                                        | `post-body drop and truncated 201…`                                                                                           |
| Caller abort while the receipt is pending                                       | `aborted`                                                                                                                                                | Post-send unknown                                                                                        | `caller abort while the receipt is pending reports aborted`                                                                   |
| No response within 30 seconds                                                   | `timeout`                                                                                                                                                | Post-send unknown                                                                                        | `streams multipart…`                                                                                                          |
| Timeout before the transport consumed any request body                          | `timeout`                                                                                                                                                | Nothing sent in the stub; callers cannot tell this from a post-send timeout and must treat it as unknown | `timeout before any body byte is consumed (stubbed transport)`                                                                |
| Existing file, overwrite or collision                                           | Upstream overwrites and still reports `create_file`; the helper cannot tell an overwrite from a new file. A receipt naming a different path is rejected. | Verified receipt for the reported file only                                                              | Path mismatch in `mismatched or malformed receipts…`                                                                          |

All network cases use a `127.0.0.1` loopback fixture. The timeout before any body byte is consumed is the one exception: it replaces `fetch` with a stub that never reads the body, and shortens the internal timer after checking that the helper asked for 30 seconds. It makes no network request. It shows the helper's control flow under a controlled transport, not real network timing or storage durability.

## Remaining gaps

The error union cannot separate a pre-send rejection from a post-send failure: invalid paths and receipt mismatches both report `offline`, and `timeout` and `aborted` can occur before or after Moonraker stored the file. A rejection after the request started does not prove that nothing was stored. Callers must treat it as unknown and must not retry it automatically; the tests assert one request per attempt where it applies. The helper does not roll back a stored file when it rejects a receipt.

Moonraker may normalize a filename it receives (for example Unicode normalization). The helper does not predict that; it rejects a receipt whose path differs from the effective name.

The runtime caller in `packages/connector/src/runtime/file-upload.ts` and the Qidi adapter in `packages/connector/src/qidi/index.ts` await this helper and are unchanged. The Qidi simulator, its protocol test and the upload-wiring test now use the 201 receipt described here and are part of this candidate. The simulator verifies only the documented `checksum` field; it no longer accepts a `sha256` alias, which Moonraker does not define. Caller status handling and RTC, vendor and hardware acceptance remain deferred.

## Evidence

Required failing run before the helper change, with only the new regression test added, Node `v24.22.3`, command `node --test tests/node/moonraker-upload.test.ts`:

```text
✔ streams multipart and maps failures without exposing keys (30141.253577ms)
✖ rejects a 2xx without a verified stored-file receipt (18.86122ms)
ℹ tests 2
ℹ pass 1
ℹ fail 1
  AssertionError [ERR_ASSERTION]: Missing expected rejection.
    actual: undefined,
    operator: 'rejects',
exit 1
```

The failure is the missing rejection of a 200 response with an empty body.

A second failing run covers the malformed print flags. It used the same Node binary and command at `1bc49d4045acad04e264782b515849bb86b9cedf`, with only the two flag cases added and before the flag check was tightened:

```text
✖ malformed print flag {"print_started":"true"} rejects once (10.193061ms)
✖ malformed print flag {"print_queued":1} rejects once (8.473325ms)
ℹ tests 10
ℹ pass 8
ℹ fail 2
  AssertionError [ERR_ASSERTION]: Missing expected rejection.   (both cases)
exit 1
```

The stubbed timeout case was added after that run and has not been run. No test has been run after the flag check was tightened; the passing result is pending the coordinator's run, which is recorded separately. No hardware, simulator, browser, end-to-end or RTC check was run.
