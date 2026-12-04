# U1 read-only adapter ports

Source: bloodf/u1control, commit `9a3e3e0f612c34488e9dee7792e705d7a7335bee`.
Author metadata: bloodf. The pinned `pyproject.toml` declares `GPL-3.0-only`
and no Python dependencies. The source LICENSE is reproduced verbatim here.
Existing project notices remain applicable to the surrounding implementation.

Adapted source functions:

- `src/u1control/u1.py`: `describe_toolheads`, `multi_colours`, `_hex_rgb`,
  `_none`, `rfid_tags`, `feed_states`, `summarize`, `norm_nozzle`, `_pa_value`,
  and `detect_firmware`.
- `src/u1control/filmatch.py`: `norm_colour`. Its source description says
  "Filament matching shared by the Orca plugins (Spooler, U1 Control, Kobra Control)."
  The source identifies its origin as `@orca-plugins/ui-foundation`.
- `src/u1control/extended.py`: `probe` and read-only settings normalization.
- `src/u1control/trays.py`: `preset_filament`, `_first`, `_from_file`.

`src/u1control/moonraker.py` was inspected for transport boundaries; no transport
or command code was copied. There are no new dependencies or assets.

Adaptations: use the existing four-tool mapper, preserve absent generic fields,
reject malformed numeric RFID metadata, and resolve preset parents only through
the caller's trusted index rather than constructing paths from external data.
Preset reads have a six-document limit and no filesystem cache. Firmware helpers
consume supplied responses only. Settings expose display metadata, without
mutation confirmations, command qualification or print-safety allowlists.
Unknown active tools remain unknown. Pressure advance is rounded to four decimal
places using JavaScript rounding. No hardware qualification is implied.

Tests use synthetic source-derived values, not hardware captures.

Subscription compatibility: declared U1 printers request `state`,
`nozzle_volume_type`, and `pressure_advance` for each of the four extruder
objects, in addition to the existing `temperature` and `target` fields.
These explicit fields are required for the read-only toolhead projection;
an assertion that requires the old two-field list must account for this
extension. Generic Moonraker printers do not opt into these U1 objects.
The extra fields do not authorize uploads, commands, or firmware changes.
