# Spooler profile parent inheritance port

Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030, `plugin/spooler/filament_profiles.py` (`flat_preset`, `parent_configs`, `spooler_filament_id`, `FLAT_SKIP`, `PRESET_TEXT`). SPDX-License-Identifier: GPL-3.0-only. LICENSE and NOTICE.md are the upstream files at that commit, including the earlier MIT notice.

Port: `packages/shared/src/orca-spooler/spooler-profile-parent-inheritance.ts`.

## Explicit-snapshot adapter

Upstream `parent_configs` reads parent presets from the running OrcaSlicer, which has already resolved each preset's `inherits` chain. This port does no host, OrcaSlicer, network or filesystem lookup: callers pass the cache, the saved selected preset and the other presets as named configs. When a supplied config names another supplied config in `inherits`, the adapter resolves that chain (descendant non-null values over ancestors), bounded by `PARENT_INHERITANCE_LIMITS.depth`, and leaves the candidate out with a typed `missing-parent`, `cycle` or `depth` refusal. That chain resolution stands in for OrcaSlicer's own; it is not Spooler code.

Ported unchanged in behavior: candidate printer filtering, cache precedence and ordering, the saved selected preset winning over the edited copy, null values dropped, the flat copy's skip list, per-nozzle repetition, `inherits` emptied, the `SPL` filament id and the upstream description text.

Input is validated (names, keys, values, counts) and refused with typed reasons and pt-BR messages. Inputs are never mutated.

Not covered: UI, profile bundle writing, OrcaSlicer runtime integration, `build_preset`/`profile_files`, and hardware behavior. Fixtures are synthetic and expected values come from running the upstream Python functions.
