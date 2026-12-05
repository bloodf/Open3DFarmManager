# Live file picker context and explicit command boundary review

## Reviewed objects and result

Reviewed the integrated selector at `bae54d3073a2e6060fd2c530f3c75181d5662f7f` and the gated Moonraker extension at `16447be1585304bd732783f148a67a0e71e2a9d3` separately through Git objects. Neither branch names nor the current checkout were used as implementation evidence.

Both heads contain identical blobs for the page, picker controller, picker component and binding helper. The page blob is `031f3b02ad0fbf5f63757a7780a1ed30d449d752`; the controller blob is `b00576991a3cb661569fb921f40ec961da62afcb`. The reviewed control-session, command-client, Connector file-list, capability and dispatcher paths also have no differences between these heads. Their unrelated differences do not establish a separate picker behavior.

Two findings affect both heads. No write-authority expansion was found in the traced code. This is a source and mocked-controller review, not final safety acceptance.

## Findings

### P2: losing start availability does not invalidate an active list

In `apps/farm/app/pages/impressoras/[printerKey].vue:713-755`, the context excludes `kobraListAvailability`. That availability disables refresh, but its loss does not abort an existing refresh or clear the selected filename. If the live frame still advertises `files` and the assignment remains authenticated, a pending list can publish rows and restore selected metadata after start availability becomes false.

The actual page declarations and Vue watchers were executed with a mocked RTC list session. After selecting `part.gcode`, refreshing and changing availability to false, resolving the pending list produced `ready` with the previous selection and metadata. This reproduces the page behavior when action eligibility changes without changing its identity tuple. It does not reproduce a Connector accepting a revoked capability.

Invalidate the list when its admission becomes unavailable, or include an explicit admission generation in the context. Keep the independent signed start checks. The current command boundary still refuses unavailable starts, so this finding concerns stale display and selection, not a demonstrated unauthorized write.

### P3: the empty option leaves the start filename filled

In `kobra-file-picker.ts:244-251`, selecting the empty option clears `selectedName`. In the page at lines 757-760, `if (selected)` copies only nonempty names into `printFile`. Selecting "Selecione um arquivo" therefore removes the metadata preview but leaves `part.gcode` in the manual textbox. An explicit subsequent submit still targets that file.

The actual page handler reproduced this at both heads. Decide whether the empty option should also clear a picker-derived manual filename. If retaining manual text is intentional, distinguish that behavior in accessible copy. There is no automatic start.

## Context generation and selection

`kobra-file-picker.ts:37-58,175-196` keys context by farm, assignment, agent, printer and selected browser key. A changed key aborts the active controller, increments generation and removes rows, selection and preview. Identity changes across farm, assignment, agent or printer additionally tell the page to clear its manual filename and filament mapping. A browser-key change clears the list but deliberately retains manual text.

A null context invalidates rows and pending replies while retaining the last nonnull identity for comparison. Returning to a different identity clears manual inputs. Returning to the same identity retains manual text but requires another explicit refresh.

The tuple contains no account, view epoch, backend binding or service incarnation. A synthetic same-tuple `viewEpoch` change in the actual page declarations preserved selection and metadata. No independent file-service selector exists in the reviewed page. `SystemServicesPanel` dispatches the separate explicit `service` action; its selection is not a picker-context field.

This is a context-contract limit, not proof of a reachable service-switch defect. Real `selectKey` marks rows unavailable and clears observations; farm selection also publishes loading or unavailable state. Those transitions normally null the page context. A future service or backend selector must invalidate the context explicitly rather than assuming the existing tuple covers it.

## Filenames, metadata and supported bindings

The component `KobraFilePicker.vue` renders exact row names as Vue text and uses an empty initial option. It shows filename, estimated duration and layer count only for a selected row in `ready`. Missing or invalid metadata becomes "Não informado". Metadata does not determine command eligibility.

`pickerRows` preserves source order, drops directories, unsupported entries and every duplicate name, and copies only finite nonnegative duration and safe nonnegative integer layers. No row is selected automatically. Manual edits clear the picker selection unless they exactly equal its name. A successful refresh that removes the previously selected file clears the matching picker-derived manual name.

Kobra X uses the detail frame's `vendor === 'kobra-x'`. This helper branch alone does not require a matching printer key or live frame. The surrounding page section requires live vendor detail, and the refresh availability rejects Kobra X as read-only. Connector Kobra listing uses an exact provisioned binding, local file list/details, matching detail filenames and optional duration/layers. It does not confer upload or command support.

Moonraker requires a live frame for the exact printer, no vendor field and an explicit `files` capability. Its start form additionally requires advertised `start_print`. Connector listing uses the controlled assignment's exact printer key, the `gcodes` root, at most 200 entries and optional metadata. Duration comes from `estimated_time`; this adapter does not populate layers, so the preview shows "Não informado". The common controller does not infer filenames or estimates from a different printer.

The manual textbox remains trimmed, required and limited to 255 characters. `printableFile` validates the existing start arguments. Kobra additionally checks the filename extension and requires an explicit filament mapping. Moonraker uses the existing generic start arguments. Neither path requires list membership, and metadata/list failure grants no permission.

## Refresh, races and closure

Every explicit refresh increments generation, aborts the previous attempt, clears visible rows while loading and opens one fresh session for one `listFiles(printerKey)` call. Selection alone has no transport effect. Successful replies require the current controller, matching generation, nonaborted signal and matching printer key. Error, refusal or mismatched key clears rows and selection.

The controller closes on abort and closes/disposes in `finally`, including late connection resolution and thrown list errors. `connectFiles` separately closes/disposes a session whose admission fails. An abort may close twice; disposal is once in the mocked sessions. If a custom transport never settles after close, refresh completion still depends on that transport; the production peer supplies terminal rejection and a timeout.

Probes at each head verified late old replies after an agent change cannot restore rows, selection or metadata. They also covered every tuple field, missing selected files, duplicate/unsupported rows, manual selection, refusal, wrong-printer replies, connection failure, list failure, abort before connection resolves and disposal during an outstanding list. The production RTC peer additionally correlates request ID and printer key and requires a ready certificate-matched channel.

## Explicit signed command boundary

The unchanged flow is explicit form submit, `startStoredFile`, `control('start_print', event, args)`, `openControl`, confirmation dialog, `confirmControl`, then one signed command over WebRTC. Opening and confirming both evaluate current live action availability. Selecting or refreshing cannot call the command method. Kobra mapping remains separate from filename selection.

`pause-command-client.ts:427-480` requires the admitted capability to include the action, checks its time window and signs the exact action/arguments. Its reservation prevents automatic resend. `farm-pause-control.ts:324-341` also refuses an expired session. A capability missing start permission is not broadened locally; any supported re-admission uses a new issuer decision.

Connector `runtime/file-list.ts:103-121,309-313` requires the same current handle and exact printer key, checks the existing `start_print` permission for plain listing, and rechecks authorization before returning data. `auth/pause-capability.ts:236-278,526-540` makes revoked, expired or lifecycle-invalid handles expose no current authority. The command relay dispatches through the capability verifier; `pause-dispatcher.ts:702-709,801` rechecks authority/action and the pre-send guard. Stale UI metadata cannot create a signature or enlarge the capability's actions.

Refusal copy remains explicit. Kobra reports "somente em leitura"; stale observation reports "O estado da impressora está desatualizado."; unsupported actions report "A ação não é suportada por esta impressora." Listing failure reports "Não foi possível listar os arquivos. Informe o nome manualmente." These labels describe refusal or a manual input path, not authorization.

No new broad API authority is proposed. Keep the existing signed query scope and issuer-controlled command scopes. Do not add an anonymous list route, HTTP/TURN command fallback, new write scope or automatic retry to address these UI findings.

## Evidence and limits

Two immutable controller modules passed 78 assertions with mocked RTC list transport and no command methods supplied. Separate actual-page declaration probes used Vue watchers and synthetic selection races at each head. Additional controller probes passed connection/list rejection and abort/disposal cases at both heads. These are new bounded local probes, not replayed repository suites.

Gortex navigation did not provide a usable result for this worktree; a bounded primary-index retry timed out. Navigation used bounded Git-object reads and text searches. No index, hooks or tooling configuration changed.

Only this review document changed. Owned-file formatting and whitespace checks are required before commit. Lint, typecheck and build belong to the native gate and are not reported as unit tests. No unchanged unit suite, browser, physical network, security suite, database, integration or acceptance check ran. Live capability revocation, rendered accessibility and hardware behavior remain unverified. Final integration and safety acceptance remain pending.
