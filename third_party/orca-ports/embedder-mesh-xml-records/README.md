# Embedder mesh XML records provenance

The mesh-object, part and component-transform records port comes from
`src/embedder/threemf.py` at commit `cd06ce1b4120f8e991b632108892edbef760eaee`:

https://github.com/bloodf/embedder/blob/cd06ce1b4120f8e991b632108892edbef760eaee/src/embedder/threemf.py

Only `src/embedder/threemf.py`, `src/embedder/geometry.py` and the repository's
`LICENSE` at the same commit were retrieved. The port covers `_mesh_object`,
`_part_xml` and `_component_matrix`, plus the `geometry` helpers those three
call. The copied license is in this directory.

`plate_origin` is not re-implemented: the port reuses
`packages/shared/src/orca-embedder/embedder-variable-layers.ts`.

## Deviations from the source

- **No randomness.** `_mesh_object` calls `uuid.uuid4()`. The port takes the
  UUID text as an input, so it has no clock and no randomness.
- **No archive access.** The source reads `Package` (`item`, `plate_origin`,
  `bed`, `plate_count`) from a parsed zip. The port takes those facts as a
  snapshot and returns prepared text and records only.
- **Typed refusals.** `ThreeMFError` and `ValueError('singular matrix')` become
  a `{ ok: false, code, detail, reason }` result. Nothing throws.
- **Added validation.** The source writes ids and the production prefix
  unescaped, formats indices with `%d` (which truncates) and trusts callers for
  finite numbers. The port refuses malformed ids, prefixes and UUIDs,
  non-integer or out-of-range indices, non-finite coordinates, transforms and
  bed bounds, and a plate or plate count that is not a non-negative integer.
- **Quote escaping.** `quoteattr` is ported as CPython 3.14.4 defines it, which
  escapes newline, carriage return and tab as numeric character references.
- **Summation.** `mul` and `det` port CPython's `sum()`, which uses Neumaier
  compensated summation for floats since 3.12. The fixtures were derived on
  CPython 3.14.4; naive addition differs from the source in the last bits.

## Fixtures

Every expected string and matrix in
`tests/unit/orca-ports/embedder-mesh-xml-records.test.ts` is literal output of
the source functions above, run on CPython 3.14.4 with `uuid.uuid4` pinned to
`3f2504e0-4f89-41d3-9a0c-0305e82c3301`. No expected value is produced by the
port itself.
