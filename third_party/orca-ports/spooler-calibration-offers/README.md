# Spooler calibration offers port

Source: bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030.
License: GPL-3.0-only. `LICENSE.txt` and `NOTICE.txt` are the upstream `LICENSE` and `NOTICE.md` at that revision, unchanged, including the previous MIT notice. The ported module stays GPL-3.0-only and is combined with the AGPL-3.0-or-later OpenFarm work under section 13 of both licences. No upstream source is bundled here; `source-sha256.json` records the hashes of the files read.

Ported from plugin/spooler/spoolman_sync.py: parse_calibration_mode, calibration_mode, _asks, _save_asks, calibration_asks, _calib_mark, offer_calibration, answer_calibration and its done callback, with the ORCA_SETTINGS_KEYS, BED_TEMP_KEYS and CALIBRATION_FIELDS tables of plugin/spooler/filament_profiles.py. Module: `packages/shared/src/orca-spooler/spooler-calibration-offers.ts`.

Modifications, 2026-12-04: the plugin globals (settings store, lock, page messages, notices, translations and start_send) are replaced by an explicit settings snapshot and typed results: a settings patch to apply atomically against that snapshot, and notice, page-message and send intents. The done callback is exported as `answer_calibration_done`. Nothing writes settings, sends to Spoolman or retries by itself. Where upstream raises on a corrupt `calibration_skipped` value, the port raises `CalibrationSettingsError`, carrying any patch upstream had already written before raising.

Known gaps: preset names that look like integers are ordered first by JavaScript object semantics, so "oldest first" holds only for other names; JSON integers beyond 2^53 print in Python float form; string repr of nested values escapes only C0/C1 controls. The notice template is the untranslated upstream text; translation belongs to the UI.

Tests use synthetic values whose expected results came from running the pinned upstream functions with stubbed settings and effects. Hardware and integration qualification remain pending.
