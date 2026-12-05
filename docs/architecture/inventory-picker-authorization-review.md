# Inventory picker parent composition review

Scope: the newly integrated parent composition of the expanded spool picker
(commit `fba170e7`, merged in `ca681515`, reviewed at `ce6cdec9`). Only these
questions are in scope:

- how the page, `useFarmView`, the concrete feed and `useExpandedSpoolPicker`
  bind a read adapter to a live authenticated transport;
- fresh role and current selection binding of the read tuple;
- expiry, revoke and reset of held rows and the picker draft;
- that a chosen row produces only a local draft (the manual identifier field),
  with no automatic command, save or write.

Out of scope and not re-certified here: attestation decoding and signature
trust (see `expanded-inventory-attestation-review.md`), the Connector read
handler, issuer and dispatcher families, the read client protocol itself
(`browser-inventory-client-family-review.md`), the legacy spool confirmation
and storage path (`confirmed-spool-storage-review.md`), and every other farm
surface.

## Verdict

**Safe but not functional.** No path found in which the composition widens
authority, sends a read without a current-role grant, or dispatches a command,
save or binding. Every gap below fails closed.

However, the enabled composition is **not working as integrated**. The read
adapter is never bound to a live channel (F1), so the picker stays permanently
ineligible in production. Three more defects (F2 to F4) are latent behind F1 and
would surface once it is fixed. The commit message's claim that the picker is
"mounted on the real authenticated carrier" is not met by the concrete callers.

| ID  | Severity                          | State              | Summary                                                                                                                                                              |
| --- | --------------------------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1  | Medium (functional, fails closed) | Enabled defect     | Inventory channel is attached synchronously before the signalling client exists, so it is always `null`.                                                             |
| F2  | Low (functional)                  | Latent (behind F1) | Every parent re-render hands the picker a new `page` object, which clears the selected row and search draft. Current-row review cannot be reached after a selection. |
| F3  | Low (functional, fails closed)    | Latent (behind F1) | Transport rotation (at most 30 s) re-attaches without re-sending the selected intent, so an open picker silently becomes ineligible.                                 |
| F4  | Low (local draft only)            | Latent (behind F1) | The manual field pre-fill ignores the result of `select()`.                                                                                                          |

## Composition traced

1. `apps/farm/app/pages/farm.vue:74` creates `useExpandedSpoolPicker` with
   `resolve = expandedTargetFor` and `viewGeneration = scope.viewEpoch`, then
   passes `adapterFor` and `attach` into `useFarmView`.
2. `farm.vue:148` `expandedTargetFor` returns a target only when the row exists,
   the confirmation context is `live` and the service is `kind: 'current'`.
   Otherwise it returns `null`, and `controllerFor` (`useExpandedSpoolPicker.ts:202`)
   returns `null`, so `ActiveSpoolAssign` renders no expanded block
   (`ActiveSpoolAssign.vue:567`). The legacy view is unchanged.
3. `farm.vue:729` passes `controllerFor(inspectedRow.assignmentId)` only for
   the inspected printer, through `FarmPrinterCard` into `ActiveSpoolAssign`.
4. `apps/farm/app/composables/useFarmView.ts:68-71` calls `feed.open(input)` and
   immediately `attachInventory(agentId, handle.inventory())`. The close wrapper
   (`:74`) attaches `null` before closing.
5. `apps/farm/app/utils/webrtc/farm-status-feed.ts:165-169` `handle().inventory()`
   returns `client?.inventoryChannel?.() ?? null`. `client` is assigned only at
   `:535` inside the async IIFE, after key resolution and several `await`s.
6. `browser-inventory-read.ts:141-189` `currentContext()` builds the tuple only
   from the live `inventoryGrant()` (`authenticated-signalling-client.ts:369-383`,
   which revokes on binding change, wall-clock expiry or monotonic deadline). It
   requires an admitted role (`operator|admin|owner`), a `connector-assertion`
   provenance, and exact equality of assignment, printer and service between the
   grant claims, the relayed statement and the page selection. A mismatch
   returns `null`, so the read client refuses before it sends
   (`spool-inventory-read-client.ts:380-388`).

## Authorization properties confirmed

- **Role.** A viewer or unknown role yields no tuple
  (`browser-inventory-read.ts:92-96,153`). The read client re-checks `ROLES`
  and expiry at capture (`spool-inventory-read-client.ts:179-188`). The
  signalling client re-checks scope against the grant before any send
  (`authenticated-signalling-client.ts:419-434`). The Connector remains
  authoritative.
- **Freshness.** `authority.handle` is the grant object, and tuples compare by
  identity (`spool-inventory-read-client.ts:210`). A new observation, a new
  admission (`peer: grant.binding`) or a new transport (`transportGeneration`)
  invalidates the tuple.
- **Selection binding.** The selection is re-read on every capture
  (`browser-inventory-read.ts:145`). `requestInventory` is accepted only for an
  assignment present in the genuine status refs
  (`authenticated-signalling-client.ts:335-339`). The relayed service id is
  compared and never adopted.
- **Expiry and revoke.** The grant timer and the 5 s read timeout call
  `revokeInventory` (`authenticated-signalling-client.ts:441-444,476-490`),
  which fires inventory listeners. The adapter then runs `sync()`, which calls
  `client.invalidate()`, bumps `generation` and notifies
  (`browser-inventory-read.ts:209-221,252-256`). The picker resets its draft on a
  generation change (`ExpandedSpoolPicker.vue:37-44`). A late reply is dropped
  because no request is pending (`spool-inventory-read-client.ts:317-321`).
  Picker close, farm change and inspector close all call `closePicker`
  (`farm.vue:118,389`), which clears the selection and therefore the rows.
- **Local draft only.** `prefillFromExpanded`
  (`ActiveSpoolAssign.vue:357-369`) writes only `manual[slot]` and a notice. It
  never calls `setDraft`, `confirm`, storage or any emit. Saving still requires
  "Selecionar" (`draftManual`) and then `confirm`, which re-reads the context
  under the pre-existing grants (`ActiveSpoolAssign.vue:270-300`). The picker's
  own `select` is review evidence only (`spool-inventory-read-client.ts:273-284`).
  No command path is reachable from the composition.

## Findings

### F1. The inventory channel is always attached as `null` (enabled defect, medium)

**Where.** `useFarmView.ts:68-71` reads `handle.inventory()` synchronously after
`feed.open`. `farm-status-feed.ts:167-168` resolves it from `client`, which is
assigned only at `farm-status-feed.ts:535` after asynchronous key resolution and
signing. No later caller re-attaches: `attachInventory` has only these two call
sites (`useFarmView.ts:71,74`).

**Reproduction (source trace).**

1. Open the farm page with any Connector and inspect a printer that has a live
   current service.
2. `feed.open` returns `handle()` at `farm-status-feed.ts:550` before the IIFE
   has resolved the key, so `client` is `undefined` and `handle.inventory()`
   returns `null`.
3. `useExpandedSpoolPicker.attach(agentId, null)` stores no channel
   (`browser-inventory-read.ts:242-249`).
4. Press "Consultar inventário ampliado". `read.open()` returns `false` because
   `channel` is `null` (`browser-inventory-read.ts:302-305`). `eligible()` is
   `false`, and the picker shows "Consulta de bobinas indisponível para este
   contexto." indefinitely.

**Why tests miss it.** `tests/node/browser-inventory-feed.test.ts:118-119` polls
until the client exists before it calls `handle.inventory()` (`:141,158`). No
test covers `useFarmView` with `attachInventory`, or `useExpandedSpoolPicker`.

**Impact.** The feature does not work. It fails closed: no read is sent and no
rows are shown. Authority is not affected.

**Smallest responsible fix.** Attach when the client exists instead of when the
handle is returned. For example, add an `onInventoryChannel(agentId, channel)`
option to `createAuthenticatedFarmStatusFeed`. Call it right after
`client = made` (`farm-status-feed.ts:535`) with `made.inventoryChannel?.() ?? null`,
and call it with `null` inside the feed's own `close()`. Then wire it to
`expandedPicker.attach` in `useFarmView` in place of the synchronous call. Add
one Node test that calls the option without polling for the client first.

### F2. Parent re-renders clear the picker's selection and search draft (latent, low)

**Where.** `useExpandedSpoolPicker.ts:152-163` builds a new `page` object, with
a new `rows` array, on every `view` access. `ActiveSpoolAssign.vue:592` reads
`expandedPicker.view.page` on every render. `ExpandedSpoolPicker.vue:37-44`
watches `props.page` with `flush: 'sync'` and resets `selected` and `search`.

**Reproduction (source trace, after F1 is fixed).** Search and receive a page,
then press "Selecionar … para revisão". `onExpandedSelect` calls
`prefillFromExpanded`, which changes `manual` and `notices`
(`ActiveSpoolAssign.vue:364-368`). `ActiveSpoolAssign` re-renders and passes a
new `page` object, and the watcher clears `selected`. The "Revisar dados atuais
da bobina selecionada" button (`ExpandedSpoolPicker.vue:186`, `v-if="selected"`)
disappears, so current-row review cannot be reached. Any live `materials` or
`busy` update also wipes in-progress search text.

**Impact.** Functional and fail-safe. The reset is over-eager, not under-eager,
so no stale row survives.

**Smallest responsible fix.** Memoize the `page` and `review` objects in
`buildView` per adapter state, for example in a `WeakMap` keyed by `state.page`
and `state.current`, which are frozen per result. This keeps identity stable
until the read client actually changes them.

### F3. Transport rotation drops the selected intent (latent, low, fails closed)

**Where.** Every admitted session deadline is at most `lifetimeDeadline`, which
is 30 s (`farm-status-feed.ts:138,196,444-454`), so transports rotate. On
rotation, `attach(newChannel)` (`useExpandedSpoolPicker.ts:244-248`) re-binds
but never calls `read.open()`. `open()` is sent only from `openPicker`
(`useExpandedSpoolPicker.ts:192`). The new signalling client therefore never
receives `requestInventory`, holds no grant, and the open picker turns
ineligible until the user closes and reopens it. The signalling client also
allows only one intent per transport, and any revoke closes inventory for that
transport (`authenticated-signalling-client.ts:329,351,480`).

**Smallest responsible fix.** In `attach`, after binding a non-null channel,
call `read.open()` when `open.value` resolves to a target on that `agentId`.

### F4. The pre-fill ignores the `select()` outcome (latent, low, local draft only)

**Where.** `ActiveSpoolAssign.vue:371-374` calls `expandedPicker.select(intent)`
and then always calls `prefillFromExpanded`. The only gate is
`intent.generation === picker.view.generation` (`:362`). `client.select` can
refuse, and even reset rows, when the tuple no longer matches
(`spool-inventory-read-client.ts:276-279`), for example after a `viewEpoch`
change that has not yet produced an inventory event. That path does not notify
or bump the adapter `generation`, so the generation check still passes.

**Impact.** At most, an identifier from a no-longer-current context is written
into the manual text field. Nothing is drafted, saved or sent, and "Selecionar"
plus `confirm` still validate against the current context. This is an
inconsistency with the commit's "draft is cleared on reset" statement, not an
authority defect.

**Smallest responsible fix.** Make the controller's `select` return the boolean
from `read.select`, and pre-fill only when it returns `true`. Optionally, have
`farm.vue` call `expandedPicker` refresh when `viewEpoch` or the resolved target
changes.

## Inactive or unqualified behavior (not defects)

- Only one expanded intent per transport. Opening a second assignment on the
  same Connector stays ineligible until reconnect, by the signalling client's
  design. It fails closed.
- `hasPrevious` is always `false`, and `previous` is a no-op
  (`useExpandedSpoolPicker.ts:224-225`). This is intentional.
- Whether the live Connector emits `browser.inventory-role-observation` for this
  intent is not qualified here. No live RTC path was exercised.

## Verification performed and limitations

- Source review only, by bounded `git show`, `grep` and `sed` over the files
  named above. Gortex navigation was not used, and no LSP call graph was
  produced. Caller completeness for `attachInventory`, `inventoryChannel` and
  `useExpandedSpoolPicker` comes from a literal `grep` over `apps`, `packages`
  and `tests`.
- No tests were run. This worktree has no `node_modules`, so
  `./node_modules/.bin/vitest` is absent, and the host load average was about 28.
  The existing exact files `tests/unit/browser-inventory-read.test.ts` and
  `tests/node/browser-inventory-feed.test.ts` were read, not executed. F1 to F4
  are established by source trace, not by an executed reproduction.
- Lint, typecheck and build were not run. No browser, E2E, hardware, Postgres,
  Go or RTSP checks were run, per the owner's prohibition.
- No product or test files were changed.
