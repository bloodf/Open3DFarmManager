# Inactive exact unknown inspection

The owner-approved mapping uses fresh verified original-principal owner/admin
`clear_hold` authority to inspect one exact original browser library-print
attempt. `inspectReplayRecovery` is an inactive adapter for the existing recovery
protocol. No RTC, transport, runtime, UI or production mount calls it.

`recordReplayInspection` accepts only a guarded journal. Its sole SQLite
transaction checks the exact original provenance accessor, raw signed wire
digest, original principal and browser/origin, farm, agent, assignment, printer,
command, current transport and fresh trusted authority. The original writer must
have recorded a real finished `outcome-unknown` row with write-start evidence.
Pending, applied, not-sent, legacy/API and previous-writer rows cannot qualify
for a new release. An already recorded exact receipt remains readable after
reopen under fresh matching authority.
The signed library arguments establish no library item/version ownership.

The original guarded owner registers the command before claim or preparation
with `registerCommandAttempt`, retains every descendant, and calls
`completeAttempt` only through its actual cancellation and driver-close hooks.
That existing lifetime/registry creates an opaque proof after successful close
and retained-work drain. The journal consumes it against its private storage
identity, writer epoch, exact command and printer. A fabricated or foreign proof,
wrong attempt, active synchronous handoff, retained work, poison, failed close,
closed owner or reused proof cannot authorize a release. The proof does not come
from a wire field, row, timeout, PID, status, absence or a second registry.

The additive schema stores the exact inspection receipt, original writer epoch
and actual finish time together. This is the durable completion and inspection
record. Its presence releases only that command's exclusion; the original row,
unknown outcome and other holds remain unchanged. Receipt representability under
the protocol byte limit is checked before insertion. No legacy `clear_hold`
command, driver, retry or send is invoked or authorized.

A proof is single-use even when later authorization fails. A failed transaction
returns unavailable and preserves the hold. An exact committed receipt can be
read back under fresh matching authority, including after a guarded reopen,
without repeating release or reconstructing a claim. A different inspection ID
or foreign/conflicting context is unavailable. A lost commit acknowledgement
never reports success; the caller must retain its own unresolved hold until an
exact durable receipt is read back. The original evidence reader can return that
receipt under its existing fresh exact read authority.

Activation remains unavailable. The missing producer is a trusted runtime path
that joins the real current session/capability verifier, original guarded attempt
registration, all upload/send/observation/child work and actual driver-close
barriers. The existing runtime has not adopted this guarded journal contract.
The explicit owner APIs used by temporary SQLite tests do not manufacture that
production authority or certify adapter participation. The supported runtime,
local storage, descriptor discipline and error/close exclusions remain those in
[SQLite exclusive lifetime contract](sqlite-exclusive-lifetime-contract.md).

The exact Node inspection test uses temporary task-owned SQLite and simulated
handoffs only. Poison and transaction-failure owners run in child processes;
their database files are inspected and removed only after those processes exit.
Integration, database, security and e2e acceptance remain deferred until the
owner declares the entire project complete.
