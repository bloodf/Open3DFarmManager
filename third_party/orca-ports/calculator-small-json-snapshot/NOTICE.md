SPDX-License-Identifier: MIT
Ported from bloodf/orca_print_calculator@6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc
Source: src/orca_print_calculator/core.py, `_read_small_json`.

The caller supplies complete bytes or an explicit missing, unreadable, or truncated observation; this module performs no file or settings access. The source returns `None` for read, size, decoding, JSON, and root-shape failures. This API distinguishes those outcomes. It additionally refuses integer-index object keys, floats, negative zero, and integers outside JavaScript's safe range to avoid silently changing Python ordering or numeric identity. These refusals also apply to values overwritten by duplicate keys. Python's non-standard NaN and Infinity literals are not supported. A UTF-8 BOM is rejected as in `json.loads` on text. The byte cap is enforced on supplied bytes rather than a preceding file stat. This is a bounded decoder, not a completed runtime integration.
