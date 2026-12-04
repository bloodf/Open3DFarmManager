# Kobra ACE filament topology and tray aggregation

Source: bloodf/kobracontrol, commit 94c76fd64d3600c7a43801a0540c799c0d6f9570.
Author: bloodf. License: GPL-3.0-only. The exact LICENSE from the pinned commit
is retained here. Existing project copyright and MIT notices are retained in
their original locations.

Adapted from `src/kobracontrol/ace.py`: `detect_filament_mode`,
`aggregate_slots`, and their slot, box, and numeric normalization helpers.
The source credits Kobralink and KX-Bridge, both GPL-3.0 projects, for the slot
model. The TypeScript port preserves tray numbering, report order within each
box, and the source's loaded tray precedence.

The input boundary refuses malformed or duplicate box IDs, malformed box or
slot lists, and lists above 64 entries. Aggregation refuses unrecognized slot
fields without copying their values into the result. Loaded indices must be
nonnegative safe integers. Metadata strings are bounded to 256 characters,
and values with no scalar representation at the report boundary use the
applicable default. Missing local indices use list positions only when the
whole box omits explicit indices.

The Connector's existing Kobra X facts provide print-command indices, infer
missing identities from report positions, and omit several slot metadata fields.
This port operates on the native report and returns tray identities for shared
consumers. Its synthetic fixtures do not qualify hardware or integrate the port
into the Connector or UI.
