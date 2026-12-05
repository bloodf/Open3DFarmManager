# Provenance

Ported and modified from `timelapse_videos`, `cmd_timelapse_cover` and
`_safe_path` in `src/u1control/files.py` in bloodf/u1control at commit
`9a3e3e0f612c34488e9dee7792e705d7a7335bee`:
https://github.com/bloodf/u1control/blob/9a3e3e0f612c34488e9dee7792e705d7a7335bee/src/u1control/files.py

The upstream project is licensed under GPL-3.0; its exact LICENSE at that
commit is reproduced alongside this notice. The port accepts a supplied reader
and also checks its returned byte length. It does not dispatch commands.
