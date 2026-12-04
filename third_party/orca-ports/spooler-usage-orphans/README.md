# Spooler usage orphans port

Source: bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030, `plugin/spooler/rfid.py`.
License: GPL-3.0-only. `LICENSE.txt` and `NOTICE.txt` are the upstream `LICENSE` and `NOTICE.md` at that revision, unmodified, including the previous MIT notice. OpenFarm's own code stays AGPL-3.0-or-later; this module is combined under section 13 of the AGPL and section 13 of the GPL and is not relabelled.

Module: `packages/shared/src/orca-spooler/spooler-usage-orphans.ts`.
Ported: `JOB_KEYS`, `job_ident`, `same_job`, `_ended`, `usage_orphan`, `ORPHAN_TEXT`, `usage_event` and the `drop` closure of `usage_orphan` (as `apply_usage_store_intent`).

Modifications, 2026-12-04:

- Translated to TypeScript with the source function names.
- No plugin globals, file I/O, threads, notices or Spoolman calls. `usage_orphan` takes the saved active run explicitly; `usage_orphan` and `usage_event` return ordered effect intents (store, notice, finish, spawn) that the caller applies. Nothing is written, booked or retried automatically.
- The orphan notice is returned as the untranslated source template and its values.
- Source `KeyError` paths throw `UsageKeyError`. Where the source raises after earlier side effects, the earlier intents are returned followed by an `error` intent.
- `job_ident` stringifies scalars as Python `str` does; integral JSON numbers are treated as ints. Non-empty list or dict values throw `TypeError` instead of using Python `repr`.

Tests: `tests/unit/orca-ports/spooler-usage-orphans.test.ts`, with literal fixtures produced by running the pinned source functions under CPython with stubbed plugin globals. Synthetic values; no hardware, printer or Spoolman integration was exercised.
