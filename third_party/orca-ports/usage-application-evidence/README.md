# Spooler usage application evidence port

Source: bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030, `plugin/spooler/rfid.py` (`maybe_applied`, `_spoolman_error`). GPL-3.0-only. LICENSE and NOTICE.md preserve the upstream license and notice, including the previous MIT notice.

The API classifies caller-provided outcomes and exposes error presentation branches. It does not make or retry requests or reconcile usage. A successful outcome is supplied by the caller; failures use the existing `maybeApplied` port.
