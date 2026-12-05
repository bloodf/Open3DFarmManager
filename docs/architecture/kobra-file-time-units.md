# Kobra local file timestamp units

Status: verified against the pinned upstream source and the printer reply it captured. Documentation only — no runtime, protocol or contract change.

## Question and answer

**What unit does the printer use for the Kobra X `file/listLocal` file timestamp, and is the local leaf contract for it correct?**

The printer reports the `file/report` `listLocal` record timestamp in **Unix epoch milliseconds**. `KobraXFile.modifiedAtMs` in `packages/connector/src/kobra-x/files.ts` is therefore correct as written: it carries the printer value unchanged into a field whose unit is milliseconds, with no scaling and no loss. The generic `PrinterFile.modified` stays in **Unix seconds**, and the single conversion belongs at that generic boundary (`modifiedAtMs / 1000`).

The unit is established, and so is the epoch base. Nothing in this record depends on the numeric magnitude of a placeholder fixture.

## Authoritative source

Approved upstream pin: `bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570` (GPL-3.0-only), recorded in [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md) and [orca-source-ports.md](orca-source-ports.md). This is the same pin the Kobra X port header and [kobra-file-picker-integration.md](kobra-file-picker-integration.md) cite.

Upstream symbols that carry the unit:

| Upstream path                     | Symbol                                                                 | Role                                                                                 |
| --------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `tests/kobra_captures.py`         | `FILE_LISTLOCAL`                                                       | captured printer reply — the raw producer evidence                                   |
| `docs/protocol.md`                | "Files on the printer", "Reports"                                      | protocol notes — fact source S1 of [kobra-x-lan.md](../compatibility/kobra-x-lan.md) |
| `src/kobracontrol/kobra.py`       | `Printer.LIST_DATA`, `Printer.list_files`, `_file_records`, `_seconds` | producer request and consumer normalisation                                          |
| `src/kobracontrol/files.py`       | `rows`                                                                 | list rows handed to the UI                                                           |
| `ui/src/components/FilesView.vue` | `seconds`                                                              | UI-side normalisation                                                                |
| `ui/src/core/format.ts`           | `makeFmt` (`dateTime`, `when`, `time`)                                 | date rendering                                                                       |

Identity was checked, not assumed: the upstream blobs were retrieved read-only from that commit, and their git blob SHA-1 values match the commit's tree entries — `e9d835f5e3ed5360a0352c9f7b34866f1be79e76` (`kobra.py`), `053195a9e6ef0e808677874eeeb8a0911fc8d1b9` (`files.py`), `bcf05de978ee9b353f45653159822ae6bbaaf24b` (`kobra_captures.py`), `d10fa9dbc170a3982e068b6363e2f0a5f14d9010` (`protocol.md`), `732c4716857bcb1aafd0d2be0040a5487cf12697` (`format.ts`), `70f76d1946e9162f5bb3cb1955451a071478a509` (`FilesView.vue`). The cited symbols are the pinned content, not a later revision.

No upstream source text is copied here. Only units, thresholds and observed values are recorded.

## The producer unit

The captured reply in `tests/kobra_captures.py` (`FILE_LISTLOCAL`, read on firmware 2.0.2.8) carries two file records with these raw timestamps:

| Record                         | Raw `timestamp` |
| ------------------------------ | --------------- |
| `test_model` (a folder record) | `1794528161705` |
| `plate_A_PLA_0.16.gcode`       | `1794613802793` |

Both are 13-digit values. Read as Unix epoch milliseconds they decode to `2026-11-13T00:02:41.705Z` and `2026-11-13T23:50:02.793Z`. Read as Unix seconds the same numbers decode to the year 58,839, which cannot be a file modification time. The millisecond reading places the capture on 2026-11-13, in the same week as the upstream protocol notes that date the same firmware observation (2026-11-15) and as this repository's own Kobra X hardware report (2026-11-21), so the epoch base is a reading of the capture rather than an assumption about the field label.

The upstream source states the same unit independently in three places, and contrasts it with the neighbouring list that uses the other unit:

- `docs/protocol.md` (Reports): the `file/report` `listLocal` timestamps are milliseconds.
- `docs/protocol.md` (Files on the printer): `listVideo` carries `createTime` in Unix seconds, "where `listLocal` has milliseconds".
- `src/kobracontrol/kobra.py`, the printer-state docstring: the normalised file timestamps are in seconds because "the printer reports milliseconds".

This repository already records the millisecond unit in [kobra-x-lan.md](../compatibility/kobra-x-lan.md) as observed on hardware, sourced from the same upstream protocol notes that are its S1 fact source.

## The upstream consumer chain

The upstream converts to seconds and then renders seconds. That is what fixes the unit at the producer and shows which side of the boundary carries which unit.

| Stage         | Upstream symbol                                 | Transformation                                                  | Resulting unit       |
| ------------- | ----------------------------------------------- | --------------------------------------------------------------- | -------------------- |
| printer reply | `file/report` `listLocal` `records[].timestamp` | raw value                                                       | milliseconds         |
| normalisation | `kobra.py` `_seconds`                           | divide by 1000 when the value exceeds `1e11`, otherwise keep it | seconds              |
| record build  | `kobra.py` `_file_records`                      | emits `filename`, `size`, `timestamp`                           | seconds              |
| public method | `kobra.py` `Printer.list_files`                 | documented as returning `timestamp` in seconds                  | seconds              |
| list rows     | `files.py` `rows`                               | numeric coercion only, value unchanged                          | seconds              |
| UI            | `FilesView.vue` `seconds`                       | divide by 1000 when the value exceeds `1e12`, otherwise keep it | seconds              |
| rendering     | `format.ts` `dateTime` / `when` / `time`        | multiplies the value by 1000 before handing it to `Date`        | renders Unix seconds |

Two things follow from that table. The rendering is the decisive proof of the consumer unit: the value that reaches the date formatter is multiplied by 1000 to become a `Date` argument, so it is Unix **seconds** at that point. And the `_seconds` guard is a defensive fallback, not the source of the unit — a magnitude threshold cannot tell milliseconds from seconds on its own, because the two are only distinguishable over a limited range of dates.

Upstream applies the same normalisation to `listVideo`, whose `createTime` is already in seconds, and the guard leaves those values alone.

## The local leaf contract

- `packages/connector/src/kobra-x/files.ts:20` — `KobraXFile`, with `modifiedAtMs` declared at line 24 and documented as milliseconds since the epoch.
- `packages/connector/src/kobra-x/files.ts:77` — `parseFiles` reads the record's `timestamp` through the existing `bounded` helper and places it in `modifiedAtMs` at line 82, unchanged.

**The leaf contract is correct.** The producer unit and the field unit agree, so the leaf must not rescale the value. Its comment — that `listLocal` reports milliseconds — is accurate, and the value reaches the generic layer in the same unit the generic layer declares.

The leaf's unit test, `tests/unit/orca-ports/kobra-direct.test.ts:62`, feeds a raw `timestamp` of `1700000000000` and expects `modifiedAtMs` of `1700000000000` at line 67: a unit-preserving pass-through, on a millisecond value (2023-11-14T22:13:20Z). That fixture is consistent with the established unit and is left untouched.

## The generic boundary

| Local symbol                                                                                        | Unit                                                            |
| --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `packages/farm-protocol/src/file-list.ts:72` — `PrinterFile.modified`                               | Unix seconds                                                    |
| `packages/farm-protocol/src/printer-detail-stream.ts:186` — `modifiedAtMs`                          | milliseconds (the typed millisecond field)                      |
| `packages/connector/src/runtime/printer-detail-session.ts:321` — `ms(seconds)`                      | seconds to milliseconds, by 1000                                |
| `packages/connector/src/runtime/printer-detail-session.ts:340` — `modifiedAtMs: ms(file.modified)`  | milliseconds                                                    |
| `packages/connector/src/runtime/file-list.ts:477` — `modified: Date.parse(modifiedAt) / 1000`       | seconds                                                         |
| `packages/connector/src/bambu/printer-detail.ts:357,364` — `stamp` then `modifiedAtMs: stamp(file)` | milliseconds                                                    |
| `packages/connector/src/anycubic/files.ts:252` — Anycubic 20024 `modified`                          | seconds, via the same `1e11` guard shape as upstream `_seconds` |

The planned Kobra X mapping in [kobra-file-picker-integration.md](kobra-file-picker-integration.md) — `modifiedAtMs` divided by 1000 into `modified` — is the correct and only conversion point for this leaf, and it preserves the generic field contract. The generic backend that consumes the typed millisecond field is separate work and is not modified by this record.

## Worked example

Using the captured value for `plate_A_PLA_0.16.gcode`:

| Step                           | Value                                                          | Unit         |
| ------------------------------ | -------------------------------------------------------------- | ------------ |
| raw printer reply              | `1794613802793`                                                | milliseconds |
| leaf `KobraXFile.modifiedAtMs` | `1794613802793` (unchanged)                                    | milliseconds |
| generic `PrinterFile.modified` | `1794613802793 / 1000 = 1794613802.793`                        | Unix seconds |
| rendered date                  | `new Date(1794613802.793 * 1000)` → `2026-11-13T23:50:02.793Z` | —            |

The same shape on the leaf's test fixture: raw `1700000000000` → `modifiedAtMs` `1700000000000` → `modified` `1700000000` seconds → `2023-11-14T22:13:20.000Z`.

## What the numbers do and do not prove

- The `1700000000` literal in the mock acceptance contract of [next-kobra-runtime-slice.md](../roadmap/next-kobra-runtime-slice.md) and in the mock list report of [kobra-file-picker-integration.md](kobra-file-picker-integration.md) is a placeholder. Read as seconds it looks like a 2023 date; read as milliseconds it is 1970-01-20. Its magnitude proves nothing about the unit. The unit comes from the captured reply above.
- The sibling document already holds the right rule — that the timestamp fixture is read as milliseconds by `KobraXFile.modifiedAtMs` and must not be silently reinterpreted as epoch seconds because its magnitude suggests another unit. This record is what backs that rule with a pinned primary source instead of leaving it as a convention.
- The leaf's own fixture `1700000000000` is a millisecond value and stays as it is. It must not be rescaled to make an argument about units.
- A magnitude threshold is not a unit. The `1e11` guard upstream and the `1e11` guard in `anycubic/files.ts` distinguish seconds from milliseconds only for dates after 1973. They are fallbacks for a firmware that might report the other unit; they are not evidence, and this record does not treat them as evidence.

## Limits of this record

- One firmware was captured: 2.0.2.8 on the Kobra X. The Anycubic 20024 path in `anycubic/files.ts:23-24` cites a different upstream pin (`c414db4f…`) and is covered here only by that source's report; this repository's own 20024 evidence is simulator-based, not a capture, so no 20024 capture underlies this record.
- This repository's own hardware run received no `listLocal` reply ([REVIEW.md](../fullfarmmanager/REVIEW.md)), so the local statement is sourced from the approved upstream capture rather than from a local capture.
- No live printer and no product network were used. The only network use was read-only retrieval of the pinned upstream files for the citations above.
- The `1e11` guards remain magnitude-based. A firmware that reported seconds would be silently mis-scaled by them; nothing in the evidence shows such a firmware, and no guard change is proposed here.
- No conversion bug was found in the leaf, so no leaf follow-up is raised.

## Reproducing the evidence

```bash
REF=94c76fd64d3600c7a43801a0540c799c0d6f9570
BASE="https://raw.githubusercontent.com/bloodf/kobracontrol/$REF"

# raw producer capture
curl -sS "$BASE/tests/kobra_captures.py" | grep -A14 '^FILE_LISTLOCAL'

# upstream normalisation symbol
curl -sS "$BASE/src/kobracontrol/kobra.py" | grep -n -A3 '_seconds'

# upstream rendering, which consumes Unix seconds
curl -sS "$BASE/ui/src/core/format.ts" | grep -n -A2 'dateTime'

# local leaf
grep -n 'modifiedAtMs' packages/connector/src/kobra-x/files.ts
grep -n 'modifiedAtMs' tests/unit/orca-ports/kobra-direct.test.ts
```
