# Provenance

Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee, `src/u1control/settings.py` (`serialize_strings`, `parse_strings`, `with_pipeline`).
Source: https://github.com/bloodf/u1control/blob/9a3e3e0f612c34488e9dee7792e705d7a7335bee/src/u1control/settings.py
License: GPL-3.0, see LICENSE. This is a modified TypeScript port.

Inputs are limited to one million UTF-16 code units and 20,000 entries; serialized output has the same character limit. Unlike Python's general `str` coercion, only strings, string arrays, and missing values are supported. Unterminated quotes and quoted trailing escapes are refused with diagnostics rather than silently accepted. UI and runtime integration remain pending; this module performs no I/O or automatic pipeline policy.
