# Spooler extra numeric settings

Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030, `plugin/spooler/filament_profiles.py`, `extra_number` and `CALIBRATION_FIELDS`. GPL-3.0-only; see LICENSE and NOTICE.md.

The pure adapter accepts a supplied extra-field snapshot and exposes the three source field/key/unit mappings. It decodes each field once, reports malformed values separately from absent values, and imposes finite magnitude, input-size and field-count bounds. It does not construct presets, apply calibration policies, access Spoolman, or write files. Source dictionary lookup is exact; there is no first/last matching in `extra_number`. The caller supplies a decoded snapshot, so duplicate-key handling belongs to the caller's decoder.
