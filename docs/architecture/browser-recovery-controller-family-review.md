# Browser recovery controller scoped review

## Scope and revisions

Reviewed checkout `f46c8523692021c46480a963da8840bf6eeb0114` by static inspection of `apps/farm/app/utils/replay-recovery-controller.ts` and its own meaningful tests in `tests/unit/replay-recovery-controller.test.ts`. Both files last changed at `5b84f37205b86759d07ac5663d232abd6697f3d0`.

This document covers the inactive controller helper. A bounded caller search under `apps/farm` found no caller outside its definition. Its default transport refuses negotiation. The injected transport in the tests is a fake. This review establishes no working browser recovery transport, authenticated transport boundary, or future handoff design.

Store correction review and future browser handoff design are excluded. This limited review does not replace the pending failed broad periodic review or change author-family evidence.

## Findings

### Medium: overlapping loads can exceed the session request cap

In `run`, the `sent >= MAX_RECOVERY_REQUESTS_PER_SESSION` check occurs before `await findAttempt(cmdId)`. After that await, the controller checks `pending` again but does not check `sent` again.

Starting with seven requests sent, two reads can both pass the cap check and wait for independent store loads. Let the first load resolve and send request eight. Cancel that request before the second load resolves. The second continuation sees no pending request and sends request nine. Cancellation need not reset the counter for this sequence to work. The same gap applies to inspection requests.

Recheck the session count after the asynchronous load, immediately before admission. The existing cap test serializes each load, send, and cancellation, so it does not cover this interleaving. A controlled pair of delayed store loads would make the regression deterministic.

### Medium: cancellation loses authority once receipt persistence begins

`receive` clears `pending` and its timer before calling the asynchronous `commit`. `cancel` calls only `finish`, which does nothing when `pending` is null. Cancellation during a delayed `recordReplayEvidence` or `recordReplayInspection` therefore leaves the epoch unchanged. The commit can subsequently persist a receipt and return `holdReleased: true` despite that cancellation. `outstanding` also reports false during this work, allowing another recovery request while persistence is unfinished.

Keep a cancellable operation identity through persistence, or explicitly define and enforce a point after which cancellation cannot apply. The tests cover cancellation before a reply, disposal before a reply, and invalidation during load. They do not cover cancellation or invalidation while a store write is awaiting commit. An already committed durable receipt cannot be undone by local cancellation; the missing contract concerns unfinished work and the result reflected to the caller.

## Bounded checks

- Principal and context checks compare account, key, browser thumbprint, origin, farm, agent, assignment, and printer against the stored attempt and captured context. Reply handling delegates exact request, transport, sequence, and attempt correlation to `replayRecoveryReplyMatches`. The tests reject changed command IDs and digests. This review did not independently audit the imported protocol matcher or durable store.
- Recovery requests use a newly supplied request ID, current transport ID, and transport sequence while retaining the original attempt. Freshness and uniqueness of those supplied values remain parent transport obligations. Parsed control shape alone grants no permission: the controller also checks time, action, role, current negotiation, transport, and original bindings. The parent must supply verified control facts. The parser does not authenticate them.
- The helper normally permits one pending wire request, enforces a 4096-byte UTF-8 bound, and schedules a 5000 ms reply deadline. The counter intends to permit eight recovery requests total, including inspections, but has the race above. The timer starts after loading and is cleared before persistence, so it does not bound the whole operation. Tests exercise malformed and oversized replies, mismatched correlation, duplicates, late replies, cancellation, disposal, and expiry. They do not exercise a multibyte size boundary or delayed persistence.
- Evidence and inspection writes are awaited before the helper reloads the exact attempt to reflect a released hold. A failed inspection transaction is covered. Original unknown outcomes remain separate from recovered evidence. Unknown evidence alone does not release the hold. Invalidation advances the epoch and suppresses later result reflection, but cannot roll back a write already in progress.
- The helper exposes no command send, retry, resend, or permission to command a printer. Its injected transport sends recovery read and inspection messages only on explicit calls. Default unsupported negotiation touches neither transport nor store. Timeout and cancellation infer no command outcome and initiate no retry.

## Validation and limitations

No implementation or test files were edited. No unit tests were executed for this documentation-only task. Test statements above describe assertions inspected in source, not a passing run. No browser, service, simulator, hardware, broad unit, or integration suites ran. Integration and final acceptance remain deferred under the project completion gate.

Gortex reported a stale primary index. Current-source conclusions use bounded direct reads and a bounded caller search; no indexing or enrichment was started. Findings are static control-flow findings, not runtime reproductions. Validation for this artifact is file existence and `git diff --check`. Lint, typecheck, and build were not run, and this local document commit is not publication approval.
