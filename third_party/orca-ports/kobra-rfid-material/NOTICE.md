# Kobra RFID material port

Source: bloodf/kobracontrol, commit 94c76fd64d3600c7a43801a0540c799c0d6f9570,
`src/kobracontrol/ace.py` (normalize_material, material_family,
parse_combined_rfid_type and rfid_variant_tokens). Author: bloodf.
The exact upstream GPL-3.0 license is retained alongside this notice.
Existing project copyright and MIT notices remain in their original locations.

The TypeScript port accepts bounded strings and vendor lists and explicitly
refuses malformed or oversized input. Upstream coerces other values to strings.
The source-parity fixtures are synthetic and do not qualify hardware.
