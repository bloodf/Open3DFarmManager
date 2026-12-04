# Provenance

Ported and modified from `src/u1control/gcode.py` (`real_total_layers` and
`_print_facts`) in bloodf/u1control at commit
`9a3e3e0f612c34488e9dee7792e705d7a7335bee`:
https://github.com/bloodf/u1control/blob/9a3e3e0f612c34488e9dee7792e705d7a7335bee/src/u1control/gcode.py

The upstream project is licensed under GPL-3.0; its exact LICENSE at that
commit is reproduced alongside this notice. This port adds bounded inputs and
explicit refusal outcomes. Unlike the upstream greedy match, it excludes trailing
G-code comments from the target field to preserve unrelated data. It does not
dispatch commands.
