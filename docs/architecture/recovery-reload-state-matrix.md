# Replay recovery composition qualification: reload and restart state matrix

## What was qualified

The composition of the browser durable handoff store, the Connector's exact read and
inspection APIs, fresh capability issuance and the guarded owner proof, across a browser
reload and a Connector process restart. Sources were read directly: the durable store and
gate under `apps/farm/app/utils/`, the journal, reader, inspection and writer registry
under `packages/connector/src/control/`, the advertised controls in
`packages/connector/src/runtime/pause-control.ts`, the collection hold in
`packages/connector/src/control/queue-collection-hold.ts`, and the capability policy in
`apps/farm/server/utils/pause-authority/role-policy.ts`.

Behaviour was established with bounded controlled probes that call the real exported
helpers: the store over a controlled IndexedDB transaction boundary, and the Connector
over a private temporary journal directory. No acceptance, integration or end-to-end
suite was run; no browser, hardware, service or deployment was touched; no implementation
or test file was modified.

**The composition is not mounted.** `createReplayRecoveryController`,
`readReplayRecovery` and `inspectReplayRecovery` have no production caller, the browser
controller refuses when the recovery transport is not negotiated, and no production code
produces a `ReplayInspectionAuthority`. Activation needs mounting, not another gate.

## The four layers

1. **Local durable store** (`replay-attempt-store.ts`). One row per attempt:
   `prepared.originalOutcome` is immutable, `originalTransportResult` is written once by
   the creating flow against the one-time handoff handle, `evidence` is a later read-only
   projection, `receipt` is an inspection certificate.
2. **Local admission.** `prepareReplayHandoff` refuses with `ReplayAttemptBlockedError`
   when any row of the same partition and printer is unresolved (`resolvedAt === null`,
   `replay-attempt-store.ts:274-281`). Only resolved rows are evicted
   (`replay-attempt-store.ts:283-293`), so an unresolved row is never removed.
3. **Connector read.** `readReplayRecovery` needs fresh authority carrying
   `start_library_print` and a matching transport id
   (`packages/connector/src/control/replay-recovery-reader.ts:56-64`).
4. **Connector inspection.** `recordReplayInspection` needs a drained writer proof, a
   fresh owner or admin authority carrying `clear_hold`, and a journal row that is an
   unknown finished row (`packages/connector/src/control/command-journal.ts:1849-1899`).

## Matrix

Executed results. `H/B` means the local row stays unresolved and a new library-print
handoff for that printer is refused.

| Local row                                                         | Journal absent                | Provisional unknown                    | Terminal unknown                                                                                                     | Applied                                | Not sent                                |
| ----------------------------------------------------------------- | ----------------------------- | -------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | --------------------------------------- |
| Pending committed before handoff, no recorded first result        | H/B, read returns no evidence | H/B, evidence unknown but not terminal | H/B, evidence unknown terminal; receipt accepted by the store, issued by the Connector only in the same writer epoch | H/B, evidence applied; receipt refused | H/B, evidence not sent; receipt refused |
| Same, browser crashed after the handoff before result persistence | H/B, read returns no evidence | H/B, evidence unknown but not terminal | H/B, evidence unknown terminal; receipt accepted by the store, issued by the Connector only in the same writer epoch | H/B, evidence applied; receipt refused | H/B, evidence not sent; receipt refused |
| Immutable original unknown (recorded locally)                     | H/B                           | H/B                                    | H/B until an exact receipt is committed                                                                              | H/B                                    | H/B                                     |

Authority and proof availability for the same cells:

| Requirement                    | Availability                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fresh `start_library_print`    | Any of owner, admin, operator may hold it; the action list comes from the Connector's advertised controls for that printer.                                                                                                                                                                                                                                                                  |
| Fresh owner/admin `clear_hold` | The Connector advertises `clear_hold` only while `hasUncertainHold` is true, which selects raw `status='outcome-unknown'` rows that are not yet inspected (`command-journal.ts:1495-1505`, `pause-control.ts:526-532`).                                                                                                                                                                      |
| Drained writer proof           | Bound to the journal identity, the current writer epoch, the original attempt id and the printer. A browser reload changes nothing: the local row survives and the Connector keeps its epoch, so the proof stays valid. A Connector restart re-keys the epoch, so no pre-restart row can be certified afterwards; only a receipt committed before the restart survives, by durable readback. |

## Real unresolved cells

**U1 — A known original outcome leaves the printer permanently blocked locally.** With a
pending row and no recorded first result, `resolvedAt` returns
`result?.recordedAt ?? null` for a version 2 row and never consults terminal evidence
(`replay-attempt-store.ts:129-140`), so the row stays unresolved for every journal state.
The receipt path is closed twice over: the store refuses a receipt unless the row's
evidence is a terminal unknown (`replay-attempt-store.ts:86-95`), and the Connector
refuses any row whose raw status is not `outcome-unknown`
(`command-journal.ts:1849`). The first result can never be recorded, because
`recordOriginalTransportResult` requires the one-time handoff handle
(`replay-attempt-store.ts:311-327`), which existed only in the crashed heap. The row is
never evicted, so the printer stays blocked for the life of the store.

**U2 — The terminal unknown the Connector itself reports cannot be certified.** A library
print that was sent and acknowledged but not confirmed is journalled as raw
`status='applied'` with reason `state-unconfirmed`, because a library print is
deliberately excluded from the set of actions whose unknown outcome holds the printer
(`command-journal.ts:97-111`, `command-journal.ts:1412-1418`). `readCommandOutcome`
normalises that row to `outcome-unknown`, so the browser records a terminal unknown
(`command-journal.ts:1575-1604`), but `recordReplayInspection` requires the raw status
`outcome-unknown` and returns nothing. `hasUncertainHold` is likewise false for that row,
so `clear_hold` is never advertised and no owner/admin capability carrying it can be
issued. The local hold is therefore permanent even though the browser sees a terminal
unknown.

**U3 — A Connector restart retires every unfinished certification.** The writer epoch is
a fresh random UUID per journal open (`command-journal.ts:716`). Inspection requires
`row.writer_id === state.writerId` and consumes the proof against the current epoch
(`command-journal.ts:1890`, `command-journal.ts:1898`). The stated purpose of that test
is to keep startup-synthesized unknown rows from qualifying: at startup, a previous
writer's unfinished rows are converted to `status='outcome-unknown'`,
`reason='outcome-unknown'` (`command-journal.ts:987`). That conversion is the only writer
of that reason value, so it identifies those rows exactly. The epoch test nevertheless
also rejects genuine rows finished by a previous epoch, and the probe confirms that a
pre-restart row cannot be certified even when the restarted Connector registers and
drains a writer for the original attempt.

## Smallest technical correction within the approved mappings

Two localized Connector changes, no new authority and no change to the accepted browser
rules:

1. Narrow the inspection test to the property it exists to enforce: exclude the
   startup-synthesized rows by their `reason='outcome-unknown'` signature instead of
   excluding every row not finished by the current epoch. The drained proof, the
   same-attempt identity, the fresh owner/admin `clear_hold` authority and the exact wire
   and provenance binding all stay as they are.
2. Let inspection eligibility and the `clear_hold` advertisement use one shared notion of
   an unknown outcome, the one `readCommandOutcome` already applies, so a row the
   Connector reports as unknown can also be certified. The printer's own single-active-row
   exclusion stays exactly as approved: a library print never held the printer.

With both in place, the terminal-unknown class becomes certifiable in the same epoch and
after a restart, and U2 and U3 close. Nothing here authorises a send, a retry or a read
that discloses foreign existence, and no writer exclusion is relaxed.

## The one decision that remains

**May a fresh exact read of the Connector's authoritative journal establish the original
outcome of a row whose first transport result was never recorded locally?** The
supported case: the browser committed the pending row and crashed before persisting the
result, and the journal holds that exact command's terminal row, `applied` or `not-sent`.
Today that printer is blocked permanently in the browser, although the Connector does not
hold it and would itself refuse a new start while the previous run is uncertain
(`queue-collection-hold.ts:63-81`, `queue-collection-hold.ts:155-165`).

If yes, the browser may resolve that row from that exact journal row. What stays safely
unavailable: the unknown class remains held and still requires the exact inspection
receipt; no send or retry is authorised by a read; the Connector's collection hold and
its idle-only rule keep refusing a new start until the operator confirms collection; a
row is never retargeted or evicted, and no foreign existence is disclosed. If no, that
local hold persists for the life of the store and only the unknown class is served.

## Cleanup

The probes wrote only into a private temporary directory outside this repository and
removed every temporary journal they opened. No container, image, volume, simulator,
service or worktree was created. The temporary dependency link used to resolve the
workspace packages was removed. The repository holds only this document.
