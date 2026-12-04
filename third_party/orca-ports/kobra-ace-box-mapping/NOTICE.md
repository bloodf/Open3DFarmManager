# Kobra ACE box mapping

Source: bloodf/kobracontrol, commit 94c76fd64d3600c7a43801a0540c799c0d6f9570,
`src/kobracontrol/ace.py`. Author: bloodf. Licensed GPL-3.0-only; the exact
upstream LICENSE is retained alongside this notice. Existing project copyright
and MIT notices remain in their original locations.

Adapted `box_local_to_global`, `slot_to_print_ams_index`,
`build_assigned_ams_box_mapping`, and `global_to_box_slot` as pure shared
functions. Explicit input bounds and refusal outcomes are local adaptations.
Synthetic fixtures do not establish hardware or runtime integration. No new
dependencies, dispatch, or printer communication were added.
