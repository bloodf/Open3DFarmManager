# Moonraker upload compatibility gap

Evidence checked 2026-12-05. Open3DFarmManager revision `1e7b64d6e06bcecd8580980f93605842de26bbef`; [issue #995](https://github.com/bloodf/Open3DFarmManager/issues/995) is open. Moonraker reference revision [`73e8d797660c157ba5740820bef4238c5537e731`](https://github.com/Arksine/moonraker/blob/73e8d797660c157ba5740820bef4238c5537e731/docs/external_api/file_manager.md#file-upload). This is a source audit, not a hardware or live-service qualification.

## Finding: upload into a missing subdirectory

The official file upload reference says a directory embedded in the multipart filename must already exist; the optional `path` form field creates a missing subdirectory. The Connector's `packages/connector/src/moonraker/upload.ts` validates slash-separated names but sends the entire name in `filename` and sends no `path` field. Consequently an otherwise valid upload such as `jobs/part.gcode` can fail when `jobs` does not exist. The existing test `tests/node/moonraker-upload.test.ts` accepts a slash in a mock filename, but its mock stores that path directly and does not model Moonraker's directory rule. It does not establish compatibility for a missing directory.

The same helper streams a checksum and accepts only a 201 receipt matching the exact path, size, action and Location, with no print requested. Those checks should remain. Qidi calls the helper from `packages/connector/src/qidi/index.ts`, but restricts its upload name to a plain filename; this specific subdirectory case concerns the generic Moonraker caller in `packages/connector/src/runtime/file-upload.ts`.

## Smallest next unit

Subject to #995's existing ownership and planning prerequisites, assign `packages/connector/src/moonraker/upload.ts` and `tests/node/moonraker-upload.test.ts` together. Split an already validated name into a relative parent `path` and basename for the multipart filename. Omit `path` for a root-level file. Keep receipt and Location verification against the full relative name, checksum, existing validation and the public `Promise<void>` signature. Do not introduce a second upload helper or change generic API layering.

Literal mock acceptance: starting with an empty directory set, a loopback mock rejects a filename containing `/` when its parent is absent, but creates `jobs` when it receives `path=jobs`. Upload `jobs/part.gcode` with bytes `G28\n`; assert one request with `path=jobs`, filename `part.gcode`, root `gcodes`, matching SHA-256 checksum, no `print` field, and a 201 receipt for `jobs/part.gcode`, size 4 and matching Location. The helper resolves once. Assert a root-level `part.gcode` omits `path`. Preserve the existing malformed receipt, failure and no-retry assertions. This mock models the documented directory rule; it is not proof of every Moonraker version or fork.

## Outcome boundary

The helper's `MoonrakerUploadError` reasons conflate cases: invalid path and a dropped response after the server receives bytes can both be `offline`; an abort can occur before sending or while awaiting a receipt. `packages/connector/src/runtime/file-upload.ts` forwards these reasons in an `ok: false` result, whose type has no delivery-certainty field. The post-body-drop test proves that the mock held bytes before the helper reported `offline`; it does not prove the file was stored on a real printer. A failure result therefore must not be interpreted as proof of non-delivery, and uncertain uploads must not be retried automatically. End-to-end status integration remains a separate #995 caller/status unit, subject to its owner and protocol decisions. It is not the printer-command outcome investigation in [#1133](https://github.com/bloodf/Open3DFarmManager/issues/1133).

Keep browser commands WebRTC-only, degraded mode read-only, and API-originated commands subject to issuer authorization and Connector enforcement. This proposed file-transfer unit sends no print command and does not change those boundaries.
