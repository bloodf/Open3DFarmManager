# U1 G-code process policies

Ported from `src/u1control/gcode.py` (`process` and its transforms) the purifier and softening functions in `src/u1control/u1.py`, and `material_base` in `src/u1control/filmatch.py`, from [bloodf/u1control at 9a3e3e0f612c34488e9dee7792e705d7a7335bee](https://github.com/bloodf/u1control/tree/9a3e3e0f612c34488e9dee7792e705d7a7335bee), licensed under GPL-3.0-only; the exact upstream LICENSE is included here. This is an in-memory file transformation, not a command transport.

Callers choose policies explicitly, including whether to request the upstream automatic purifier mode. The caller supplies the upstream configuration; file configuration is not inferred. The shared G-code metadata parser extracts metadata; it does not implement file transforms. The Connector U1 tools module reads telemetry rather than editing G-code. Neither is a compatible replacement for these transforms.
