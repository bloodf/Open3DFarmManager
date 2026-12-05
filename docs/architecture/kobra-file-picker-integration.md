# Kobra local file picker integration contract

Status: design only. Implement after the in-flight Moonraker metadata change has landed; rebase and preserve its changes to both `file-list.ts` and `api-query.ts`. This is one read-only list/select slice. Starting a file remains the existing explicit signed action. Browser and hardware verification are deferred.

## Source and current boundaries

The primary local list/details contract remains `bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570`, `src/kobracontrol/kobra.py`, as recorded in [the runtime slice](../roadmap/next-kobra-runtime-slice.md). Do not replace this evidence with the separate KobraLink library API.

Current implementation anchors:

- [`kobra-x/files.ts`](../../packages/connector/src/kobra-x/files.ts): `list()` sends `file/listLocal` with `{page_num: 1, page_size: 200, path: '/'}`. `details(filename)` sends `file/fileDetails` with `{root: 'local', filename}` and accepts only `report.data.filename === filename`. The parser maps `estimated_time_s` to `printTimeSeconds`, `layer_count` to `layers`, and list timestamps to `modifiedAtMs` (milliseconds).
- [`kobra-x/control.ts`](../../packages/connector/src/kobra-x/control.ts) exposes `files`; [`kobra-x/index.ts`](../../packages/connector/src/kobra-x/index.ts) returns `control`, `identity` and `close()`. [`context.ts`](../../packages/connector/src/kobra-x/context.ts) permits list/details without a command guard, but accepts a guarded, abortable call. Connector entry points must supply that call.
- [`runtime/file-list.ts`](../../packages/connector/src/runtime/file-list.ts) has no `kobra-x` `FileListTarget`. `createFileList` already checks the admitted handle before and after work, bounds replies to 256 KiB, and has a 30-second deadline. A plain list requires the existing `start_print` action; it is not an anonymous read permission. Preserve that requirement.
- [`runtime/file-targets.ts`](../../packages/connector/src/runtime/file-targets.ts) resolves one controlled assignment, snapshots targets, and accepts only its `printerKey` through `targetFor`. Its current `Targets.upload` is mandatory; adding a list-only target must not invent upload support.
- [`runtime/api-query.ts`](../../packages/connector/src/runtime/api-query.ts) also calls `readPrinterFiles`, with `previews: false`, and maps `estimatedTime` to `estimatedSeconds` and `modified * 1000` to `modifiedAt`. Keep its existing signed query authorization and `files:read` scope. No new API route or scope is needed.
- Browser path: `useFarmControls().connectFiles` → [`farm-pause-control.ts`](../../apps/farm/app/utils/webrtc/farm-pause-control.ts) → [`pause-signalling-client.ts`](../../apps/farm/app/utils/webrtc/pause-signalling-client.ts) → [`pause-control-peer.ts`](../../apps/farm/app/utils/webrtc/pause-control-peer.ts). `listFiles(printerKey, directory?, download?, config?)` correlates request ID and printer key and requires an admitted, certificate-matched, ready RTC channel. Preserve its one-operation channel lifecycle.
- [`impressoras/[printerKey].vue`](../../apps/farm/app/pages/impressoras/%5BprinterKey%5D.vue): `printFile` is a trimmed textbox. `canStartStoredFile` applies `printableFile` and the Kobra `.3mf`/`.gcode` extension check. `startStoredFile` additionally requires `selectedKobraMapping` and submits `{file: printFile, ams_mapping}` through `control('start_print', event, args)`. None of those predicates may be replaced by list membership or metadata.

## One implementation and its interfaces

Use the existing `files.list` request/result, not a second details protocol. Selection is local browser state. Return optional details on list rows; do not issue a printer request on selection. This deliberately permits an unhydrated selected row to show unknown metadata.

1. Add `FileListTarget` variant `{backend: 'kobra-x'; binding: PrinterBinding}`. In `file-targets.ts`, make `Targets.upload` optional, add a list-only branch resolved by `readKobraXPrinterBinding(handle)`, and require its `printerKey` to equal the controlled assignment key. Do not select by a browser-provided endpoint, collection version guess, or vendor label. Both `targetFor` functions retain exact key matching; upload returns `undefined` for this target. Revalidate the binding when reading, since the target snapshot can outlive revocation.
2. Add Connector-private `kobra-x/file-list.ts` exporting `listKobraXFiles({binding, signal, authorized, previews}): Promise<PrinterFile[]>`. `readPrinterFiles` delegates its new variant there. Directory, download, config and timelapse remain unsupported for Kobra; reject them before connecting. A plain request uses no directory argument, including no empty-string directory.
3. That helper reads the active binding and client certificate with `readKobraXPrinterBinding` and `readKobraClientCertMaterial`, then opens a task-owned `connectKobraX` adapter using the binding's pin, identity and certificate material, `reconnectMs: 0`, and the caller's abort signal. Follow the identity/certificate setup in [`control-driver.ts`](../../packages/connector/src/kobra-x/control-driver.ts); do not reuse its command attempt, the collector adapter, or another session's lifetime. Pass `{beforeSend: authorized, signal}` to every `control.files.list/details` call. Check authorization and abort before connection, each read and returning data. Close the adapter in `finally`, including identity mismatch, refusal, abort and timeout. Use only confirmed outcomes; transport receipt alone is not a list or details result. No reconnect/retry loop.
4. Keep at most 200 unique, unchanged valid local filenames (`validKobraXFilename` plus `PrinterFile` validation), preserving source order. The current `kobra-x/files.ts` parser slices names to 255 characters: change it to reject overlong raw names before this boundary, so an invalid name cannot become another file identity. Drop invalid names without truncating them; omit ambiguous duplicate names entirely. Do not create `printRef`, paths, URLs, directory entries, or command eligibility flags. Map `sizeBytes ?? 0` to `size` and `(modifiedAtMs ?? 0) / 1000` to `modified`. Zero is the existing required wire placeholder, not evidence that missing source metadata is known.
5. When `previews` is true, enrich those rows sequentially with `details(row.name)`, once per name, within a single five-second enrichment budget starting after the list completes. Use a linked abort signal and the remaining budget on each call; never wait out 200 individual timeouts. Stop enrichment on budget expiry, disconnect or a non-confirmed result; keep the successful listing and already correlated metadata if the parent signal and authorization remain valid. Parent abort/revocation fails the operation, not a successful partial response. Require returned `details.filename === row.name` as well as the adapter's report filter. Map only finite nonnegative `printTimeSeconds` to `estimatedTime` and safe nonnegative integer `layers` to `layers`; otherwise omit. No metadata failure discards a valid file list. The five-second budget is a proposed application limit, not a firmware guarantee. `previews: false` does only the list, so API reads do not fan out into details calls.
6. In [`farm-protocol/file-list.ts`](../../packages/farm-protocol/src/file-list.ts), add only optional `PrinterFile.layers: z.number().int().nonnegative().safe().optional()`. Reuse the existing optional `estimatedTime` in seconds. Keep all strict schemas, file limits, request fields, response correlation, coarse error reasons and wire size limits. This is an additive row field on the existing protocol, not a new request kind. Older rows remain valid; deploy the parsing change with its consumer because old strict parsers reject new fields. Do not add a layer field to `ApiQueryFile` for this browser slice. Preserve the Moonraker metadata projection in both protocol/runtime `api-query.ts` files; do not overwrite it or expose raw Kobra details there.

## Page state and manual fallback

Use the page's existing `connectFiles(row, signal)` pattern, as used by `withConfigSession`, with a separate read operation and unconditional `close()`/`dispose()` in `finally`. Do not borrow configuration permissions. Call `session.listFiles(key)` once for an operator-requested listing. No automatic command, refresh loop, or retry on a failed request. Refresh is a new explicit read using a fresh session.

Keep local state `{context, generation, rows, selectedName, loading, error}`. Context includes farm ID and assignment/printer identity, not just the visible printer name. Store metadata by exact filename within that context and generation. Capture them before awaiting; apply results only if all still match. Abort the prior operation and increment generation on farm/assignment/printer changes, disconnection, replacement read, or unmount. Clear rows, selection and metadata on context changes; clear `printFile` and Kobra mapping inputs when changing printer/farm so a previous printer's manual name cannot start another printer's file. Late replies must never restore cleared state.

An accessible native select next to the existing labeled textbox uses exact filenames as values and text (escaped by Vue). Selecting a row copies its exact filename into `printFile`; it never submits the form. A textbox edit clears `selectedName` and preview immediately unless its current exact value still equals that row. Clearing selection clears preview; a same-context list refresh immediately clears the old preview, then preserves selection only if the exact name is still present and replaces its metadata from the new response. If it disappeared, clear picker-derived `printFile`; keep an independently edited manual value. A same-name replacement after refresh must not retain old metadata. No first-row autoselection.

Show `estimatedTime` as duration and `layers` as layer count only for the current selected row. Missing, invalid or unhydrated values show `Não informado`; zero is a valid numeric value. The literal 3723 seconds renders `1 h 2 min 3 s`; 218 layers renders `218 camadas`. Never infer filament count, slot mapping, command support or readiness from either value. Keep the existing manually chosen filament count and mapping checks.

Use existing page components/styles. Labels: `Arquivos na impressora`, `Selecione um arquivo`, `Atualizar lista`. Loading is announced as `Carregando arquivos…` with `role="status"`; an empty result says `Nenhum arquivo encontrado.`; read failure says `Não foi possível listar os arquivos. Informe o nome manualmente.` Keep the labeled textbox available during empty/error/unsupported states and retain its validation. A read error does not erase a manually entered name or disable an otherwise authorized explicit start. Long filenames must remain readable and keyboard selectable. The existing start button, event confirmation, signed envelope, current control capability and Connector safety checks remain authoritative. Degraded/offline state never gains command permission from a cached row.

## Literal mock contract

These payloads follow the pinned source contract and local parsers; they are mock inputs, not hardware observations. The full adapter report also retains its matching action, request identity and success status.

```json
{
  "type": "file",
  "action": "listLocal",
  "data": { "page_num": 1, "page_size": 200, "path": "/" }
}
```

Mock list report data and the correlated details exchange:

```json
{
  "records": [
    { "filename": "sample.3mf", "size": 1234, "timestamp": 1700000000 },
    { "filename": "sample.gcode", "size": 500, "timestamp": 1700000001 }
  ]
}
```

```json
{
  "type": "file",
  "action": "fileDetails",
  "data": { "root": "local", "filename": "sample.3mf" }
}
```

```json
{
  "filename": "sample.3mf",
  "file_details": { "estimated_time_s": 3723, "layer_count": 218 }
}
```

A report with `filename: "sample.gcode"` cannot settle the pending `sample.3mf` details read. The timestamp fixture is interpreted as milliseconds by current `KobraXFile.modifiedAtMs`; do not silently reinterpret it as epoch seconds because its magnitude looks like another unit.

Stable generic request and result (second row has no details):

```json
{ "type": "files.list", "request_id": "request_1", "printer_key": "printer_1" }
```

```json
{
  "type": "files.list.result",
  "request_id": "request_1",
  "printer_key": "printer_1",
  "ok": true,
  "files": [
    {
      "name": "sample.3mf",
      "size": 1234,
      "modified": 1700000,
      "estimatedTime": 3723,
      "layers": 218
    },
    { "name": "sample.gcode", "size": 500, "modified": 1700000.001 }
  ]
}
```

Authorization failure retains the existing shape:

```json
{
  "type": "files.list.result",
  "request_id": "request_1",
  "printer_key": "printer_1",
  "ok": false,
  "reason": "unauthorized"
}
```

Selecting `sample.3mf` changes textbox and preview only. An explicit start still supplies `file: "sample.3mf"` plus the existing validated `ams_mapping` to `startStoredFile`'s control path exactly once. No read mock is evidence that this command would be accepted.

## Ownership and acceptance for the later implementation

One implementation owner must take the shared protocol/runtime files after Moonraker metadata merges. Do not run concurrent authors on those files.

| Owner modules                                                                                                                                    | Exact test files to change for behavior proof                                                                                                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/farm-protocol/src/file-list.ts`                                                                                                        | `tests/unit/printer-file-contract.test.ts`: optional layers, invalid/fractional/unsafe values, unchanged strict rejection and literal response                                                                                                                        |
| `packages/connector/src/kobra-x/file-list.ts` (new), `kobra-x/files.ts` (raw-name validation), `runtime/file-list.ts`, `runtime/file-targets.ts` | `tests/node/kobra-x-file-list.test.ts` (new): fake adapter list/details, millisecond conversion, binding/key mismatch, no upload target, revocation before each send and reply, deadline/abort/close, partial metadata, duplicate names and unsupported modes         |
| `packages/connector/src/runtime/api-query.ts` only if the merged projection needs adjustment; preserve `packages/farm-protocol/src/api-query.ts` | `tests/node/api-query-bounds-boundaries.test.ts` only if changed: preserve authorization, bounds and Moonraker projection; Kobra preview disabled                                                                                                                     |
| `apps/farm/app/pages/impressoras/[printerKey].vue`, `apps/farm/app/utils/kobra-file-picker.ts` (new pure state/format helper if needed)          | `tests/unit/kobra-file-picker.test.ts` (new), `tests/unit/printer-detail-page.test.ts`: literal duration/layers, unknown fields, manual fallback, context/generation races, disappeared/replaced row, selection sends no command and explicit start preserves mapping |
| Existing RTC client files listed above: reuse unchanged unless necessary for the merged contract                                                 | If changed, extend only the affected exact unit file, such as `tests/node/pause-control-peer.test.ts`; preserve certificate/admission/correlation checks                                                                                                              |

Use adapter/session mocks only; no live LAN transport. Unit commands name only changed test files explicitly and must report only those files. Existing broad RTC/simulator integration suites are not authorized by this contract. Gate owner runs lint, typecheck and build separately before publication. Browser, hardware, integration and final acceptance checks remain deferred. This design task runs no implementation tests and changes only this document.
