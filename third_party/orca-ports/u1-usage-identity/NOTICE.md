# U1 usage identity

Ported from `src/u1control/usage.py` and the `normalize_host` behavior in `src/u1control/moonraker.py` in bloodf/u1control at commit `9a3e3e0f612c34488e9dee7792e705d7a7335bee`. The upstream project is licensed under GPL-3.0-only; the exact upstream license is included here. `u1.TOOLHEADS` is 4 at that revision.

This shared slice handles identity and persisted job data only. It does not send or retry commands or book material usage.
