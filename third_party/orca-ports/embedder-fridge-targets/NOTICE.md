SPDX-License-Identifier: GPL-3.0

Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee

Source: https://github.com/bloodf/embedder/blob/cd06ce1b4120f8e991b632108892edbef760eaee/src/embedder/pocket.py

The adjacent pocket.py is the exact named upstream source, including its original
notices. LICENSE is the exact upstream LICENSE at that commit (GNU GPL version 3).
No additional upstream files or dependencies were fetched.

The shared TypeScript port implements required_fridge_magnets and fridge_targets,
including their directly required force, prime and grid helpers. Coordinates and
dimensions are millimetres, volume is mm³, area is mm², density is g/cm³ and forces
are Newtons. Triangle metadata unused by upstream is omitted from the typed input;
the three corners and supplied area are retained. Results retain upstream order.
Grade and surface strings remain open, with unknown names defaulting to factor 1.

Boundary differences: nonfinite numbers, nonpositive insert dimensions, negative
triangle areas and empty footprints throw RangeError. The API admits at most
100,000 triangles and 10,000 target capacity/count magnitude to bound work and
allocation; unsafe integer force counts also throw. Numeric counts truncate toward
zero as Python int does. No string-to-number coercion is exposed. Finite negative
volume, cover, clearance, spread and infill otherwise retain upstream arithmetic.

Fixtures were evaluated from the named Python definitions with Python's standard
math module and synthetic rectangles, without importing geometry or using hardware.
Force comparisons allow floating-point library differences. This is a shared API
slice; browser integration and hardware qualification remain pending. The upstream
holding-force estimate is uncalibrated and provides no holding guarantee.
