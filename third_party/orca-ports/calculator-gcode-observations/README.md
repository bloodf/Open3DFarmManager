# Calculator G-code observations port

Source: bloodf/orca_print_calculator@6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc,
`src/orca_print_calculator/core.py` (`parse_duration`, `_first`, `_floats`,
`_split_strings`, `_config`, `_slots`, `_times`, `consumption_state`,
`parse_gcode`). MIT, Copyright (c) 2026 bloodf. [LICENSE](LICENSE) keeps the
upstream license text. `fixtures/synthetic_bbl_*.txt` are copied unchanged from
the source `tests/fixtures/` (synthetic, not a real Bambu capture).

Port: `packages/shared/src/orca-calculator/calculator-gcode-observations.ts`.

## Deviations

- No file I/O. The source `read_gcode_parts` / `_read_head` open a path and
  pick the head/tail windows; the port takes a caller-supplied `{ head, tail }`
  snapshot and refuses text longer than the source caps (head 512 KiB, tail
  192 KiB, counted in UTF-16 code units). Non-text input is refused.
- Output keys are camelCase (`model_seconds` -> `modelSeconds`, and so on).
- Durations accept ASCII digits only (Python `\d` also matches other Unicode
  decimal digits); a total above `Number.MAX_SAFE_INTEGER` is `null`.
- Number trimming uses JS `trim()`, which differs from Python `str.strip()` on
  U+FEFF and U+001C..U+001F.
- `sum()` follows CPython 3.12+ compensated summation (the source requires
  Python >= 3.12); `round(x, 2)` keeps half-to-even on exact binary ties.

## Not claimed

No generic G-code parser is reused: `print-file/gcode-meta.ts` accepts
fractional durations, latin1 decoding and normalized keys, so it is not exact.
No UI, runtime wiring, 3MF/slice-info, Spoolman or whole-archive support is
part of this port. Parity is shown only for the inputs in
`tests/unit/orca-ports/calculator-gcode-observations.test.ts`.
