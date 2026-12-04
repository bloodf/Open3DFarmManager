# Provenance

Ported from `src/u1control/projectsync.py` (`generic_preset` and `plan`) and
`src/u1control/filmatch.py` (`generic_family` and `norm_colour`) in
bloodf/u1control at commit `9a3e3e0f612c34488e9dee7792e705d7a7335bee`:
https://github.com/bloodf/u1control/tree/9a3e3e0f612c34488e9dee7792e705d7a7335bee/src/u1control

The upstream project is licensed under GPL-3.0; its exact license is included.
This pure subset adds bounded inputs and explicit refusals, accepting strings or
null for text fields and booleans for loaded. Unlike Python it refuses malformed
values instead of coercing them. It does not apply changes or call the host.
UI and runtime integration remain pending.
