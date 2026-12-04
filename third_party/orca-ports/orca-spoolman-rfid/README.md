# Spool identity and assignment port

Source: bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030.
License: GPL-3.0-only; the source LICENSE and NOTICE.md are preserved here verbatim, including the previous MIT notice. No dependencies were added.

Ported from plugin/spooler/netprinters.py: _tag_ids, spool_tags, match_spool and place_spool. Reviewed plugin/spooler/rfid.py, live_updates.py, spoolman_sync.py and tests/test_kobra.py, test_klipper_slots.py, test_live_updates.py, spoolman_rules.py at the same revision.

The Connector resolver now excludes archived inventory. A stale Moonraker identity still returns no active spool rather than guessing a manual assignment. RFID matching accepts only a unique live match and gives explicit live spool IDs precedence. JSON tag nesting is bounded to eight levels. The validated inventory schema has no legacy top-level tags field; extra fields on spools and filaments are supported.

Assignment relocation applies within the selected printer, preserving other printers' operator choices and existing API ownership boundaries. Source place_spool relocates across its printer list. Printer-adapter RFID ingestion is outside this port: the matcher is available in the Spoolman service, while existing active resolution uses its explicit-ID branch. No new printer command or write transport is introduced.

Tests use synthetic source-derived values, not hardware captures. Hardware and integration qualification remain pending.
