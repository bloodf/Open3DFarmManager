# Next Kobra source-to-runtime slice

## Evidence boundary

This contract uses OpenFarm source at `51fcc4fbf7136f8c4ca8911aad5a7a17bc600cfa` and `bloodf/kobracontrol` at `94c76fd64d3600c7a43801a0540c799c0d6f9570`. The upstream `src/kobracontrol/kobra.py` defines local file listing with `page_num: 1`, `page_size: 200`, and `path: "/"`; records contain `filename`, `size`, and `timestamp`, with newest files first. Its `request_file_details` asks for one local filename. `file_details` returns that file's planning metadata, including `estimated_time_s` and `layer_count`. These are source contracts, not claims about printer accuracy.

The existing [Kobra capability map](kobra-plugin-support.md) records earlier evidence at `6dc95ebae4f842c77e5ebb9b7a7403fae5aea5dc`. This slice rechecked the live callers at the OpenFarm revision above.

## One missing behavior

The Connector already implements read-only `list()` and filename-correlated `details()` in [`kobra-x/files.ts`](../../packages/connector/src/kobra-x/files.ts), and [`kobra-x/control.ts`](../../packages/connector/src/kobra-x/control.ts) exposes that adapter. The live printer page still stores a free-form `printFile` string and submits it through `startStoredFile()` in [`[printerKey].vue`](../../apps/farm/app/pages/impressoras/%5BprinterKey%5D.vue). The generic Connector file-list target in [`runtime/file-list.ts`](../../packages/connector/src/runtime/file-list.ts) has no `kobra-x` backend. No current browser caller lists Kobra X local files or shows a selected file's layer count and estimated duration.

Implement one read-only Kobra X file-picker path for the live print form. It lists local `.gcode` and `.3mf` files, loads details for the selected filename, and shows reported layer count and estimated duration before the operator starts a print. Preserve missing or invalid metadata as unknown. Do not fold upload, delete, thumbnails, timelapse, spool assignment, or slot-candidate presentation into this slice.

### Bounded implementation surface

- Connector transport and routing: [`kobra-x/files.ts`](../../packages/connector/src/kobra-x/files.ts), [`kobra-x/control.ts`](../../packages/connector/src/kobra-x/control.ts), [`runtime/file-list.ts`](../../packages/connector/src/runtime/file-list.ts), [`runtime/file-targets.ts`](../../packages/connector/src/runtime/file-targets.ts), and [`runtime/api-query.ts`](../../packages/connector/src/runtime/api-query.ts). Add the reported layer count to [`api-query.ts`](../../packages/farm-protocol/src/api-query.ts) only if the existing query result carries the preview.
- Browser selection and display: [`[printerKey].vue`](../../apps/farm/app/pages/impressoras/%5BprinterKey%5D.vue), with a small focused view component only if the existing page cannot keep the file state isolated.
- Literal mock coverage: add focused tests for the Connector-to-page file query and for displayed metadata. Do not rely on the helper-only [`kobra-file-plans.test.ts`](../../tests/unit/orca-ports/kobra-file-plans.test.ts) as runtime evidence.

## Acceptance contract

Use a mock Connector transport. A `file/listLocal` reply with records `sample.3mf` (size `1234`, timestamp `1700000000`) and `sample.gcode` (size `500`, timestamp `1700000001`) makes both filenames selectable on the live Kobra X print form. Selecting `sample.3mf` sends one `file/fileDetails` request with `{ root: "local", filename: "sample.3mf" }`. Only a reply whose `data.filename` is `sample.3mf` may update the preview. With `file_details: { estimated_time_s: 3723, layer_count: 218 }`, the page shows `1 h 2 min 3 s` and `218 camadas`. Missing or malformed values show `Não informado`; a mismatched reply does not replace the preview.

Listing or selecting a file sends no print command. Starting requires the operator's existing explicit start action and sends the selected filename through the existing signed, Connector-enforced `start_print` path. Reads remain Connector-owned and authorized; the browser never contacts printer LAN HTTP or MQTT. Keep one-send behavior and do not retry an uncertain print command. Exercise only mocks. No physical printer, camera, RTSP, or final acceptance claim belongs to this slice.

## Excluded neighboring work

This slice does not reopen command-outcome reconciliation, RFID/spool identity, discovery, passive MQTT helpers, or the completed Kobra slot-candidate display. Those boundaries remain in the existing #1133 investigation, #1135 design, #1070/#1072 helper work, and current slot-display work. The camera and onboarding roadmaps (#1130 and #1132) do not change this file-selection contract.
