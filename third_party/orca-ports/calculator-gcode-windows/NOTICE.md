# Calculator G-code head/tail windows port

Ported from bloodf/orca_print_calculator@6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc

Source: `src/orca_print_calculator/core.py` (`_decode`, `_read_head`,
`read_gcode_parts`). Upstream author: bloodf. License: MIT; the unmodified
upstream LICENSE is retained in this directory. No dependencies were added.

Port: `packages/shared/src/orca-calculator/calculator-gcode-windows.ts`.
Tests: `tests/unit/orca-ports/calculator-gcode-windows.test.ts`. Expected
values were printed by the source functions at the pinned commit for
synthetic fixtures; they are not hardware or slicer captures.

Kept from the source: HEAD_BYTES (4 KiB), 64 KiB head extensions, HEAD_CAP
(512 KiB), TAIL_BYTES (192 KiB), the CONFIG_BLOCK_END / EXECUTABLE_BLOCK_START
/ HEADER_BLOCK_END stop rules, the cut after the CONFIG_BLOCK_END line, UTF-8
decoding with U+FFFD replacement, and a kept leading BOM.

Deviations:

- No filesystem access. The source opened a path, called `fstat` and read the
  file; callers now supply an explicit snapshot (`sizeBytes`, head bytes from
  offset 0, tail bytes ending at EOF) or a read failure as data. A helper
  builds the bounded snapshot from complete content the caller already holds.
- Read failures map to the source `CoreError` codes `denied`, `missing` and
  `io`, but the source exception detail (which can contain a path) is not
  carried. Refusals return accessible pt-BR copy.
- Snapshot validation is local: malformed, oversized, short or inconsistent
  head/tail windows are refused instead of read. `head-incomplete` reports how
  many head bytes the source loop would need. The source had no such cases.
- The result adds `headBytesRead`, which the source did not return.

Not done: this unit is not wired into uploads, the print calculator UI or any
runtime reader. It makes no parity claim for the rest of `core.py`.
