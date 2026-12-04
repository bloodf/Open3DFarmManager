# Spooler printer profile compatibility

Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030 (GPL-3.0-only).
Implementation: `packages/shared/src/orca-spooler/spooler-printer-profile-compatibility.ts`.

Continues issue #1155 with `_root_printer`, `target_printers` and `user_filament_compat`.
It does not port cost, bed temperature or preset generation, nor `loaded_targets` /
`spool_targets` stock selection.

## Boundary

The source reads OrcaSlicer's live preset bundle (`orca.host.preset_bundle()`). The port
takes an explicit snapshot of the same observations instead:

- `rootPrinter({ printers, presetName })`
- `targetPrinters({ printers, selectedPreset })` (`null`: no selected printer supplied)
- `userFilamentCompat({ filaments })`

Printer snapshots carry `name`, `isSystem`, `isUser`, `isVisible` and the serialized
config values `inherits`, `print_host`, `printer_model`, `nozzle_diameter`. Filament
snapshots carry `name`, `isUser`, optional `isCompatible` (absent means true, as the
source's `getattr` default) and `compatible_printers`, `compatible_printers_condition`.
Results are `{ kind: 'ok', value }` or `{ kind: 'refused', reason, preset }`.

No host discovery, disk reads, network access, printer commands, writes, retries or
booking happen. `moon_base` is ported as syntax only; a host result proves neither
reachability nor authorization. Compatibility conditions are returned as trimmed text
and never evaluated.

## Kept from the source

- Roots are found by exact name, following trimmed `inherits` to a system preset.
- Visible presets with a usable host are visited in input order, then the selected
  preset. Targets are keyed by root name, so model, nozzle or label collisions never
  merge two roots. Hosts dedupe per root; the first user preset name per host wins
  (control characters replaced, whitespace trimmed).
- `model` is the root's trimmed `printer_model`; `nozzle` the first comma/semicolon
  item of its `nozzle_diameter`. When several targets share a model (empty included)
  and the target has a nozzle, the label adds the nozzle. Labels use `_safe_name`
  (NFC, path characters, 60 code points, Windows reserved names, split
  secret/cert/conf words). The `Printer` fallback is kept verbatim: the source reuses
  labels inside generated preset names, so it is an identity token, not UI copy.
- `split_list` quoting, Python whitespace (`str.strip`, `re \s`) and Unicode digits in
  `moon_base` ports match Python semantics rather than JavaScript `trim()` / `\s`.
- User filament presets named `_local/...` are skipped; compatible printer lists keep
  order and duplicates, dropping empty items.

## Deliberate differences

- The source skips a printer whose root cannot be found (or loops) and returns `{}`
  when the filament collection cannot be read. The port refuses the whole request
  (`unknown-preset`, `missing-root`, `inheritance-cycle`, `inheritance-too-deep`,
  `invalid-snapshot`) so absent evidence never implies compatibility.
- Duplicate preset names refuse with `duplicate-name` instead of depending on Orca's
  lookup or dict overwrite order.
- Limits: 4096 presets per collection, 256 UTF-16 units per name, 4096 per config
  value, 64 visited presets per inheritance walk (`input-too-large`,
  `inheritance-too-deep`). Hidden hostless presets that are never visited are not
  resolved, as in the source.
- Orca's `find_preset` alias handling is not modelled; lookups are by exact name.

Expected test values come from running the source functions on the same fixtures.
UI, runtime integration, live discovery and hardware acceptance remain unproven here.
