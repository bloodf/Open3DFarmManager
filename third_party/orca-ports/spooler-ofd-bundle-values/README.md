# Spooler OFD bundle values port

Source: bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030, `plugin/spooler/filmatch.py` (`safe_preset_name`, `ofd_values`, `own_filament_id`, `flatten_ofd`). GPL-3.0-only. LICENSE and NOTICE.md are the upstream files at that commit, including the previous MIT notice and the Open Filament Database (MIT) attribution.

`prepareOfdBundle` turns caller-supplied OFD preset snapshots and parent system preset settings into standalone filament preset records for an offline export: upstream's safe preset name (also the file name), a stable `filament_id` (three-letter prefix plus 10 SHA-256 hex digits of the entry key), the parent's settings with OFD's supported values over them, and provenance (upstream commit, OFD licence, key, OFD name, parent and ignored keys). Records only: it reads no cache, fetches nothing, writes no files and installs nothing. `install_bundle` and `user_folders` are not ported.

Boundary rules beyond upstream: at most 256 entries, 128 OFD fields, 1024 parent fields, 128 values per list, 4096 characters per OFD value and 64 KiB per parent value; field names must be identifiers; keys and names must be well-formed Unicode; the OFD preset needs a text `name` and non-empty `inherits`, and `version` must be text when present. Duplicate file names (case-insensitive) and duplicate filament ids are refused. Full OFD preset validation (`ofd_problem`: expected name and parent, unknown settings, numeric values) is the caller's step, before this one. Refusal messages are pt-BR.

Test expectations come from running the upstream Python at that commit. No UI or OrcaSlicer runtime integration is claimed.
