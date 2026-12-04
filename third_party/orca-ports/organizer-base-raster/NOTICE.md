# Organizer base raster provenance

The TypeScript implementation in `packages/shared/src/orca-organizer/organizer-base-raster.ts` ports `_base_raster`, `_slop_polygon`, `_slop` and `_sweeps` from `shape_arrange.py` at commit `c22d4d34cf408bccfe095c7208592604d95680ac`. Copyright (C) 2026 Heitor Ramon. GPL-3.0-or-later applies to the port. [Source at the pinned commit](https://github.com/bloodf/orca_organizer/blob/c22d4d34cf408bccfe095c7208592604d95680ac/shape_arrange.py#L586-L640)

The L-mode scan conversion adapts the filled, unmasked polygon path from Pillow 12.1.1. Its copyright and MIT-CMU terms are in `PILLOW-LICENSE`. [Pillow scan conversion source](https://github.com/python-pillow/Pillow/blob/12.1.1/src/libImaging/Draw.c)

| Source                         | SHA-256                                                            |
| ------------------------------ | ------------------------------------------------------------------ |
| `shape_arrange.py`             | `cbe5b79742bc03a9c846d574bc263681c597a5dfdab47b3dfe66d09af9cc7117` |
| Upstream `LICENSE`             | `e57f1c320b8cf8798a7d2ff83a6f9e06a33a03585f6e065fea97f1d86db84052` |
| Pillow `src/libImaging/Draw.c` | `c2cc6eb90daaef18767ac2b56c0190bf5fb9ecc92448b981993d0954fa179a89` |
| Pillow `LICENSE`               | `17f240ae101143707e5e7303a5d800450d9ccc7475b463cedb555cefdb3c6ece` |

## Supported geometry

Pass nonempty, nondegenerate XY triangles relative to the part center, with two finite coordinates per vertex. Supply holes as gaps in a triangulated footprint. Edge sweep padding can shrink or close small holes, as in the source. Raw rings, vertices with Z, empty inputs, and degenerate triangles return `unsupported-geometry`. The caller supplies triangulation and the center. The absolute coordinate limit is 1,000,000.

Supply a finite positive fine step in model units per fine pixel and an optional positive integer pooling alignment. The default `rotation` mode uses upstream `_slop()`. The `drawn` mode uses `_slop(drawn=True)`. Caller-defined slop arrays are outside this port's contract.

On success, `half` locates the part center in pixel-corner coordinates on both axes. The square image has side length `2 * half`. Its row-major bytes use 0 for empty and 255 for occupied. Columns follow increasing relative X and rows follow increasing relative Y. The port retains the source's four-pixel padding beyond the radial and sweep reach, followed by alignment of `half` to the pooling factor. The image stays at the supplied fine step.

Allocation and drawing have explicit limits. The port accepts at most 4,096 triangles, pooling alignment up to 1,024, side length up to 2,048, up to 1,048,576 image cells, and up to 67,108,864 triangle-count times image-cell work units. These checks run before allocating pixels.

## Verification and integration

The unit fixtures come from the pinned Python routine with NumPy 2.3.5 and Pillow 12.1.1. The TypeScript port has no new runtime dependencies. Application and UI integration, including triangulation, pooling, and using this mask in the organizer, remain pending.
