# Embedder kept pause selection provenance

The port in `packages/shared/src/orca-embedder/embedder-kept-pause-selection.ts` comes from
`src/embedder/session.py` at commit `cd06ce1b4120f8e991b632108892edbef760eaee`:

https://github.com/bloodf/embedder/blob/cd06ce1b4120f8e991b632108892edbef760eaee/src/embedder/session.py

## What is ported

`Session._user_layers` and `Session._kept_pauses`, with the `Session._grid` layer-height chain, the
`_float` reading of a setting and `Job.copies` they depend on.

- `_user_layers` keeps the `top_z` of every layer on the job's plate that is not an Embedder insertion
  pause, in source order.
- `_kept_pauses` keeps one pause per embedded Embedder negative part of a first instance that the plan
  does not remove: the pause is the layer after the cavity top, read back from the part's highest vertex
  with `READ_SLACK` (1e-4 mm) so a float32 height does not snap to the next layer.

`pocket.pauses`, `pocket.pause_items`, the archive write and every G-code step stay upstream and are not
part of this port.

## Boundary: explicit snapshots

Upstream reads the loaded job. This port takes the same facts as explicit snapshots and returns the
retained records only:

- `plate`, and the two project settings the grid is built from;
- `layers`: plate, `top_z` and the `extra` attribute of each entry of `custom_gcode_per_layer.xml`;
- `entries`: per build item, the object id, the instance number, the object's own `layer_height` and its
  parts (id, name, subtype and plate-frame vertices as x y z triples);
- `removedPartIds`: the Embedder part ids this apply removes.

The inserted pockets of an apply take no part in this selection; only the removal list changes it. The
port reads no archive, calls no host, runs no G-code, mutates nothing and returns no plan of its own.
`positions` must already be the float32 values the project stores; the port does not re-round them.

## Ownership and unknown metadata

A layer whose `extra` starts with `Embedder:` is an owned insertion pause and is not retained. Any other
text is someone else's custom G-code and is retained as `foreign`. A layer whose `extra` the snapshot does
not carry (`null`) is retained as `unknown`: an Embedder pause is never added over a height that may
already carry G-code, so keeping it is the safe reading.

Part metadata is different: a part whose id, name or subtype is not text is refused, because guessing
could drop a pause the print still needs. Positions are read only for parts that pass every other filter,
so a part that is not a retained candidate never blocks the selection.

## Differences from upstream

- The result is a typed success or refusal (`{ ok: true, ... }` or `{ ok: false, code, detail }`) instead
  of a raised `SessionError`. `bad_request` is upstream's code; `too_large` is this port's own bound.
- Refusal details are pt-BR, as the repository's user-facing copy requires; upstream's details are English.
- Bounds: 100,000 layers, 10,000 entries, 1,000 parts per entry, 100,000 parts, 3,000,000 coordinates per
  part, 6,000,000 coordinates read in one pass and 100,000 removal ids.
- A layer `top_z` or plate that is not finite or not a whole number is refused; upstream would carry a NaN
  height into the pause comparison.
- Vertex coordinates that are not finite, and position lists that are not whole triples, are refused for a
  retained candidate.
- A setting is read with a strict decimal grammar. Python's `float()` also accepts digit groups such as
  `1_000`; this port reads those as unreadable and falls back to the project value.
- `round6` is repeated here because it is private to the sibling grid port.

## Fixtures

Expected heights in `tests/unit/orca-ports/embedder-kept-pause-selection.test.ts` were evaluated from the
named Python definitions (`pocket.Grid.snap_up`, `session.READ_SLACK` and `round()`) with Python's standard
math and `array('f')` float32 positions, without importing this port or any hardware. Force, timing and
print outcomes are not modelled.

This is a shared API slice; browser and runtime integration remain pending.
