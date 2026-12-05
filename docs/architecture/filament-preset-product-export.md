# Filament preset download qualification

Status: **blocked on exact slicer data; no product export implemented.**

The next candidate is one operator-triggered download for one selected filament
and one explicitly selected OrcaSlicer printer preset. The entry point would be
`apps/farm/app/pages/bobinas/filamentos.vue`, with the accessible action label
“Baixar perfil de filamento”. This qualification does not authorize that action
or a route that always refuses. Inventory JSON export already exists; it does
not establish that an OrcaSlicer preset can be generated.

## Evidence and source boundary

The approved primary source is
[Spooler at 084e3da36b57d3cbe24fe173d6a4cb448cba7030](https://github.com/bloodf/spooler/tree/084e3da36b57d3cbe24fe173d6a4cb448cba7030),
not another fork or its current branch. In
[`plugin/spooler/filament_profiles.py`](https://github.com/bloodf/spooler/blob/084e3da36b57d3cbe24fe173d6a4cb448cba7030/plugin/spooler/filament_profiles.py):

- `parent_candidates` (lines 114–127) enumerates installed system filament
  presets, excludes default/template/base presets, reads material/vendor and
  `compatible_printers`, and skips condition-only parents it cannot evaluate.
- `profile_preset` (199–245) constructs fields from a filament and a selected
  parent/target. Its `version: "1.0.0"` is preset metadata, not a supported
  OrcaSlicer application version declaration.
- `preset_problem` (627–641) checks field types and finite numeric text.
- `flat_preset` (662–674) copies the parent's serialized configuration, overlays
  filament fields, repeats scalar values for parent nozzle variants, clears
  inheritance and assigns an identity. The source explains that AMS sync needs
  a base preset (644–648). Exporting only `profile_preset` would omit this step.
- `profile_user_folder` and `_root_printer` (957–978) depend on local installed
  presets. The source's bundle writes/hot reload are outside this consumer.

[`plugin/spooler/filmatch.py`](https://github.com/bloodf/spooler/blob/084e3da36b57d3cbe24fe173d6a4cb448cba7030/plugin/spooler/filmatch.py)
contains `parent_reasons`, `rank_parents`, `best_parent` and confidence handling.
Target selection is not proof of parent compatibility.

The integrated shared APIs are exported by `packages/shared/src/index.ts`:

| File under `packages/shared/src/`                 | Current API and meaning                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `orca-spooler/filament-settings-normalization.ts` | `orcaSettingsData(filament: { extra?: unknown }): Record<string, unknown> \| null`; parses absent, JSON and double-encoded `extra.orca_settings`. `orcaSettings(filament: { extra?: unknown }, target: string): Record<string, string[]>`; combines wildcard and substring-matching sections, filters keys/values and formats numeric values. Neither creates a complete preset. |
| `orca-spooler/filament-profile-targets.ts`        | `loadedTargets(printers, sliceMap, configured, live): Map<string, Set<string>>`, `useWith(spool, printers): string[] \| null`, `spoolTargets(spool, printers, loaded): string[]`, `stockedFilaments(spools): Filament[]`. These select inventory/targets; their fallbacks do not certify compatibility.                                                                          |
| `orca-u1/u1-filament-presets.ts`                  | `resolveU1FilamentPreset(name: string, snapshot: U1PresetSnapshot): U1FilamentPresetResult`; resolves identity/type from a caller-supplied index/files snapshot, bounded to six files. It supplies neither a parent configuration nor a download.                                                                                                                                |

U1's approved pin is `bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee`,
`src/u1control/trays.py`, as recorded in its helper header and
[the source authorization](orca-source-ports.md). Embedder's hardware insert
presets are a different domain and are not filament export inputs. No helper
port is proposed here. Existing GPL notices and the retained MIT notice remain
in `third_party/orca-ports/`; this document copies no upstream implementation.

## Inventory provenance and existing product routes

The checked-in [Spoolman compatibility pin](../compatibility/spoolman-matrix.json)
is v0.27.1, revision `ff8efd517b76a4b2783f29c89e9b9fbcd8cd167b`.
The accompanying `spoolman-openapi-v0.27.1.json` defines:

- `GET /api/v1/filament/{filament_id}`: filament identity, nested vendor,
  material, density, diameter, optional price/weight, temperatures, colors and
  string-valued `extra`. `extra.orca_settings` is application data, not an
  OpenAPI guarantee that tuning or a parent exists.
- `GET /api/v1/spool/{spool_id}`: spool identity and nested `filament`, optional
  spool price/weights, archived state and its own `extra`. Spool IDs, filament
  IDs and the two `extra` objects are not interchangeable.

Farm's authenticated
`GET /api/farms/:farmId/spool-library/filaments/:id` already delegates to
`spoolLibraryResource(event, { farmId, resource: 'filaments', id })` in
`apps/farm/server/services/spool-library-http.ts`. It returns an item envelope
with access metadata; `FilamentItem` and `SpoolItem` in
`apps/farm/app/utils/spool-library-types.ts` mirror the relevant shapes. Reads
must retain session authentication and repository farm scope. The candidate
must reread the selected filament under that scope, rather than trust a browser
row, a cross-farm ID or stale nested spool data. It must not create a new token
or reuse the legacy API credential as browser authority.

`apps/farm/server/utils/spool-library/legacy-api/export.ts` serves
`GET /api/v1/export/{vendors,filaments,spools}?fmt=json|csv` through the existing
farm-scoped legacy API. It emits inventory rows with attachment names such as
`filaments.json` or `filaments.csv`; CSV has `text/csv; charset=utf-8`.
These are inventory exports, not slicer profiles. The filament page has CRUD
operations; `SpoolImportPanel.vue` imports inventory bundles. Neither proves a
preset download. Printer file/timelapse download controls concern Connector
files and must not be reused to write slicer profiles or issue printer commands.

## Literal data and the missing result

This is an original projection of the actual checked-in input at
`tests/fixtures/spoolman/parity/aux-cases.json`, case `setup-filament-pla`:

```json
{
  "name": "PLA Red",
  "vendor_id": 1,
  "material": "PLA",
  "density": 1.24,
  "diameter": 1.75,
  "weight": 1000,
  "color_hex": "FF0000",
  "settings_extruder_temp": 210,
  "settings_bed_temp": 60
}
```

It is a literal API creation input, **not a captured production GET response**;
no generated ID, vendor name, `registered`, target or parent is invented here.
For this input, `orcaSettingsData` yields `{}` and `orcaSettings(input, target)`
yields `{}` for every target because there is no `extra.orca_settings`.
The source's native field mapping can supply density `"1.24"`, diameter
`"1.75"` and nozzle temperature `"210"`, but the bed mapping depends on the
parent plate settings. Price and currency are absent. There is no provable
complete data-to-preset output for this row: the required target and serialized
parent are absent. No attachment bytes or successful import are claimed.

The exact missing inputs are:

1. A provenance-bearing snapshot from the operator's chosen OrcaSlicer build:
   application version/build, OS, system printer preset name and root identity,
   and installed system filament candidates with name, system/default flags,
   vendor/type, compatibility list/condition and full serialized configuration.
2. An explicit parent decision compatible with that exact target. A candidate
   whose compatibility depends only on an unevaluated condition is insufficient.
   A target substring matched by `orcaSettings` is not a compatibility test.
3. A source-backed contract for supplying that snapshot to Farm without local
   filesystem access, including snapshot size limits and binding to the selected
   build/target. No such product route or input is established by the current
   inventory APIs. Do not add a file upload or plugin bridge by inference.
4. A complete literal successful API-row + snapshot + resulting JSON example,
   checked against the selected slicer's version-specific preset schema. Current
   unit fixtures and the Spoolman schema cannot supply this evidence.

There is no qualified Windows, macOS or Linux version matrix for this download.
The source's Windows-safe naming rules do not prove cross-platform preset
compatibility. U1/Kobra live identities and Spoolman v0.27.1 support do not imply
an OrcaSlicer version. Other slicers, OFD fetches and machine settings are out
of scope. This qualification therefore stops before implementation.

## One bounded unit after the missing contract is established

The proposed unit is a pure single-profile download planner, **not an admitted
implementation task**. Limit changes to
`apps/farm/server/utils/filament-preset-download.ts` and
`tests/unit/filament-preset-download.test.ts`. Its proposed boundary is:

```text
planFilamentPresetDownload(input: unknown):
  | { kind: 'download'; mime: 'application/json; charset=utf-8';
      filename: string; body: string }
  | { kind: 'refused'; reason: string }
```

The accepted input schema must be derived from the missing snapshot contract,
plus a farm-authorized filament reread and explicit target/parent selection.
Do not freeze an invented `VerifiedParent` shape now. The success contract would
serialize one complete preset as UTF-8 JSON, with a trailing newline and MIME
`application/json; charset=utf-8`. Use an ASCII attachment filename
`filament-<filamentId>-orca.json`, with a validated positive integer ID; for ID
42 the literal filename is `filament-42-orca.json`. Neither that example ID nor
the extension is evidence of an existing successful export. A UI/route task
must follow separately after this unit has an actual successful fixture.
Preserve generic inventory services and exports.

Exact future test command:
`npx vitest run tests/unit/filament-preset-download.test.ts`.
The file must assert literal successful bytes from the complete provenance
example, exact filename/MIME, preserved parent nozzle variants, wildcard/target
settings precedence and no mutation of inputs. It must also assert refusal for:

- Missing/mismatched build, target, parent or provenance; condition-only or
  incompatible parent; unknown preset key or invalid field shape.
- Malformed `extra.orca_settings`, non-finite numeric strings (the normalizer
  alone accepts some), empty normalized settings presented as a whole preset,
  invalid IDs and excessive snapshot sizes under the established limits.
- Attempts to infer density, diameter, price, currency, bed behavior or defaults
  from a material label; spool/filament identity mismatch or stale selection.

Missing optional price must omit cost; it must not refuse an otherwise valid
profile merely because price is absent. Never derive currency or spool-cost
fallbacks in this unit. Farm authorization remains at the authenticated read
boundary and needs exact route tests if a later route is added. No filesystem
writes, import automation, hot reload, printer commands or retry behavior belong
in this planner. Do not implement a refusal-only placeholder to satisfy tests.

## Verification scope

This change adds only this qualification document. No changed test file exists,
so no unit suite is run and unchanged helper/contract tests are not replayed.
The owned Markdown formatting check and `git diff --check` verify this artifact.
Native gates own lint, typecheck and build. Browser, integration, database,
security, hardware and final acceptance suites remain deferred under project
policy. No product support or successful export follows from this document.
