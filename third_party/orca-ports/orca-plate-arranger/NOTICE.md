# Shape-aware arrangement port

Source: bloodf/orca_organizer, commit c22d4d34cf408bccfe095c7208592604d95680ac.

Copyright (C) 2026 Heitor Ramon. Source file shape_arrange.py declares
SPDX-License-Identifier: GPL-3.0-or-later. The upstream LICENSE is retained here.

The TypeScript utility adapts the greedy raster placement core from
shape_arrange.py: _gap_offsets, _dilate_se, _best_position, _try_place,
_stamp and _place. Boolean overlap replaces FFT correlation. Inputs are explicit
raster masks, with quarter-turn rotations, integer plate cells and bounded work.
Concavities and holes remain free cells. The optional enclosed-hole tie-break,
identical-copy lookahead, lattice/fill optimization, centering, mesh rasterization
and fine-grid refinement are not included. This is a bounded subset of the source,
not a complete OrcaSlicer replacement.

Synthetic parity fixtures derive from tests/test_packing.py (L and washer shapes)
and tests/test_shape_arrange.py (rotation disabled and excessive spacing cases).
They are not hardware captures. No upstream Python dependency is introduced;
numpy and Pillow are not copied or bundled. No dependency or package files change.
The repository's existing MIT notice remains unchanged.
