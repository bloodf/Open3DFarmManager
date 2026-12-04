# Organizer lattice and pattern raster port

Ported from bloodf/orca_organizer@c22d4d34cf408bccfe095c7208592604d95680ac,
`shape_arrange.py`. SPDX-License-Identifier: GPL-3.0-or-later.
Copyright (C) 2026 Heitor Ramon. The upstream GPL license is retained in LICENSE;
this addition does not replace the repository's retained MIT notices.

The module exports three pure, synchronous APIs. Coordinates and dimensions are
integer raster cells. Center coordinates are finite and at most one billion in magnitude. Each shape represents an entirely filled `width × height`
raw rectangle and an entirely filled kernel enlarged by `pad` on all sides.
`angle` is the source candidate's relative angle; `currentAngle` is its original
world rotation. `center` is retained without translation, as in source placements.
`footprint` must be the caller's canonical source `_footprint_key` identity
(object ID and transform linear component rounded to four decimals); all entries
with that identity must share object ID, current angle and ordered variants.
Rotation variants must have unique angles modulo 360 degrees.
Entries stay in prepared order. Object IDs select round-robin copy sources.
No existing reusable raster placement helper or public raster type was present
in this checkout, so the module defines its own bounded raster types.

- `organizerLatticeLayout` implements the coarse rectangular `_lattice_layout`
  path, including largest identical-group selection by count times raw area,
  stable group ties, rotation filtering at multiples of at least 15 degrees,
  rectangular half-turn twin symmetry, coarse `_bases`, Lagrange reduction,
  collision clearance, shifted lattice counting, stable pattern ties,
  `_pattern_layout`, greedy originals and round-robin copies. Four kernel areas
  must fit in the bed, matching the source's large-part early refusal.
- `organizerPatternLayout` implements the `_pattern_layout` boundary with one
  explicit already-generated pattern. `shapeIndex` indexes the lead group's
  ordered variants. `group` contains original indexes in source group order.
  All spots must be in bounds and preserve raw/kernel collision spacing.
  Existing obstacles can invalidate spots; remaining originals are placed greedily.
- `organizerSelectPatternLayout` consumes one to four already-generated source
  patterns, in source order. It trials each on the group alone, maximizes placed
  originals then copies, keeps the first tie, and runs the winner with other
  objects. This exposes the ranking used when upstream provides fine and coarse
  alternatives without pretending to generate fine silhouettes here.

Success returns placed originals, failed original indexes, added copies, and the
bounding box of originals (the upstream `_fill` changes only its local bbox).
Placements refer to original indexes and retain centers and selected angles.
`unavailable` is the upstream coarse lattice `None` result. `refused` carries a
reason and returns no partial plan. Inputs are never mutated.

The grid is rectangular boolean data, at most 32 cells on either side; prepared
items are 1–32; variants per item are 1–8; raw dimensions are 1–8; pad is 0–2;
object IDs have at most 256 characters and footprint keys at most 2048;
copies are 0–128; supplied patterns have at most 128 spots each. Rotation values
are finite and at most 3600 degrees in magnitude. Step is zero or 0.000001–360.
Both public paths enforce a fixed four-million-visit scalar search budget.
These limits are fixed by the module, not caller-selected. Invalid/missing values,
callbacks, extra geometry fields and unsupported half-turn twins are refused.

Fine silhouette generation (`_fine_lattice`, `_base_raster`, `_phase`), asymmetric
pair motifs, arbitrary raster masks, enclosed holes, shape preparation from mesh
vertices and progress callbacks are outside this API. Fine pattern generation
requires the original triangulated silhouette and dilation/pooling infrastructure;
this port accepts only already-generated patterns representable by its rectangular
variants. The coarse entry point never generates a fine candidate. This is a
bounded raster port, not full mesh-arranger parity or product/UI integration.

`source-excerpts.py` retains the relevant source functions verbatim for auditing.
`oracle.py <path-to-pinned-shape_arrange.py>` imports the pinned upstream file and
uses NumPy to generate the checked-in literal fixture results. NumPy is only an
external fixture-generation tool; implementation and unit tests have no Python or
network dependency. Eight coarse fixtures cover placement, failure, copies,
rotation/symmetric twins, spacing, obstacle handling, group ties and originals
before copies. Three explicit-pattern fixtures cover meaningful group-alone
ranking (2 versus 7 copies), stable ranking ties and a blocked pattern spot.
No source geometry is replaced or monkey-patched in the oracle: prepared source
`Shape` objects have filled raw/kernel rasters and `fine=None`.

UI/runtime integration, browser/e2e, hardware and final integration acceptance
remain pending under the repository's project-completion gate.
