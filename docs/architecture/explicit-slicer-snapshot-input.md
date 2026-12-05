# Explicit operator-supplied slicer snapshot

Status: **data contract proposed; successful preset generation remains blocked.**
No supported OrcaSlicer application version or complete successful fixture is
established by the approved evidence. The supported-version set is empty.
This document authorizes no implementation, upload, plugin bridge, filesystem
access, profile application, or printer command.

This resolves the input boundary in
[the prior qualification](filament-preset-product-export.md), unchanged from
commit `19a9da3498baca471761cbe8860bb9a67c06e00d`. An operator may select data
explicitly. That selection cannot establish that the data came from an installed
slicer, is complete, or is compatible with physical equipment.

## Primary evidence and the remaining source rule

The approved source is
[Spooler at 084e3da36b57d3cbe24fe173d6a4cb448cba7030](https://github.com/bloodf/spooler/tree/084e3da36b57d3cbe24fe173d6a4cb448cba7030).
The source authorization and retained notices remain in
[Orca source ports](orca-source-ports.md). No upstream code is copied here.

In
[`filament_profiles.py`](https://github.com/bloodf/spooler/blob/084e3da36b57d3cbe24fe173d6a4cb448cba7030/plugin/spooler/filament_profiles.py):

- `parent_candidates`, lines 114–127, selects system, non-default filament
  parents and skips condition-only compatibility it cannot evaluate.
- `profile_preset`, lines 199–245, creates an overlay. Its `version: "1.0.0"`
  describes the preset, not a supported application release.
- `preset_problem`, lines 627–641, checks some shapes and numeric text. When
  inheritance is empty, it accepts string-valued parent settings without a
  version-specific key or value check. It is not an Orca schema validator.
- `flat_preset`, lines 662–674, needs the parent's serialized settings. It
  preserves those settings, expands scalar overlays for nozzle variants, and
  clears inheritance. An overlay alone cannot replace that input.
- `parent_configs`, starting at line 677, reads settings through the running
  slicer's preset API. `_root_printer`, lines 971–978, traverses installed printer
  inheritance. Neither defines a portable, complete snapshot format.

[`filmatch.py`](https://github.com/bloodf/spooler/blob/084e3da36b57d3cbe24fe173d6a4cb448cba7030/plugin/spooler/filmatch.py),
`parent_reasons` and `best_parent`, ranks candidates. A score, a material match,
operator confirmation, or target-name substring matching is not compatibility
authority. U1's separately approved pin supplies identity lookup, not the missing
serialized configuration or application schema.

The smallest unresolved source rule is a primary, immutable Orca application
revision for one declared release/build that defines **the complete effective
filament setting set and its JSON serialization after inheritance resolution**.
It must specify required metadata, key types, vector lengths, default completion,
and printer compatibility semantics for that same revision. An explicit list
of required primary source files and their revision must bind those rules to the
release. No such version-specific contract is pinned in the qualification or the
approved plugin sources inspected here. This is an evidence gap, not a claim
that Orca has no such source code. Do not invent a release, treat a plugin's
comments as that contract, or drop unknown parent fields to make validation pass.

## Proposed minimum data envelope

This is an exact transport proposal, not an accepted Orca profile schema.
Version support must be added through the source proof above before any request
can succeed. All objects are closed except the version-defined `config` map.
No optional fields or implicit defaults exist in this envelope.

```text
Snapshot = {
  format: "openfarm-orca-reference/1",
  application: { name: "OrcaSlicer", version: Text, build: Text,
                 sourceRevision: Hex40, rulesId: Text },
  selection: { printer: Ref, printerRoot: Ref, filamentParent: Ref },
  profiles: Profile[]
}
Ref = { kind: "printer" | "filament", name: Text }
Profile = {
  ref: Ref,
  origin: "system" | "user",
  isDefault: boolean,
  inherits: Ref | null,
  config: { [versionDefinedKey: string]: versionDefinedJsonValue }
}
```

`Text` is nonempty UTF-8 text, at most 256 bytes, without control characters.
`Hex40` is exactly 40 lowercase hexadecimal characters. References match both
kind and name exactly, including case. `rulesId` selects a checked-in rule set
whose trusted manifest pins `sourceRevision`, application version/build, setting
keys, shapes, serialization, and completeness. The request cannot supply that
manifest or extend the supported-version set. `build` is an opaque release
identifier, never a path, URL, executable name, or instruction to discover data.
An OS field is unnecessary. No platform support claim follows from this data.

`profiles` contains exactly the union of the selected printer's ancestor chain
and the selected filament parent's ancestor chain. Each chain includes its
selected node and every ancestor through a root whose `inherits` is `null`.
There are no candidate inventories or unrelated profiles. All references resolve
once. Reject cycles, duplicate identities, cross-kind inheritance, missing
ancestors, and extra nodes. `selection.printerRoot` must equal the terminal
printer node. Its origin must be `system`. The selected filament parent must be
system, non-default, and satisfy the pinned candidate exclusions.

`config` contains the complete declared profile data required by the pinned
rules, including material/vendor, compatibility list and condition, nozzle
variant evidence, and every setting necessary to resolve the effective filament
configuration. Absent and empty values remain distinct. Compatibility fields
must be present even when empty. The rule set defines their actual Orca field
names and shapes; the transport must not guess those shapes. Do not accept a
second caller-supplied flattened config as an alternative source of truth.
Resolve ancestors using the pinned rules, then verify completeness against that
rule set. A root marker or caller assertion of completeness is insufficient.
Printer nodes contain only schema-required identity, inheritance, and compatibility
evidence. This does not authorize exporting or changing machine settings.

For the first possible implementation, require a nonempty explicit compatible
printer list containing the exact selected system root, with an empty condition.
Refuse condition-bearing parents, empty lists, and compatibility established
only by a user alias. If the pinned Orca rules do not justify this restricted
case, keep the feature blocked. Do not implement a condition interpreter.

The operator supplies the correlation among build, target, parent, and profile
bytes. Hashing those bytes can detect changes within a request, but cannot prove
origin. Only checked-in primary rules and the authenticated farm reread are
trusted authority. No claimed signature, timestamp, system flag, or file name
from the operator certifies installed-slicer or physical qualification.

## Hard limits and transient lifecycle

These are proposed product limits, not upstream Orca limits. Refuse larger valid
profiles rather than truncate them or silently omit required configuration.

| Limit                                           | Maximum                      |
| ----------------------------------------------- | ---------------------------- |
| Complete UTF-8 request, before JSON parsing     | 1,048,576 bytes              |
| JSON container nesting, root at depth 1         | 16                           |
| Profiles across both chains                     | 32                           |
| Ancestors per chain, selected node included     | 16                           |
| Keys in one config / all config keys            | 1,024 / 8,192                |
| Elements in any config array                    | 64                           |
| One config string / all config strings          | 16,384 / 524,288 UTF-8 bytes |
| Generated UTF-8 JSON including trailing newline | 1,048,576 bytes              |

Reject invalid UTF-8, duplicate JSON keys, non-finite numbers, unexpected fields,
prototype-related keys, and values outside the pinned schema before resolution.
Bound parser work before constructing the object graph. Refuse paths, host
addresses, credentials, tokens, private account metadata, and schema fields that
carry procedural G-code, scripts, commands, or external includes. Never execute
or fetch a value. If a required field carries forbidden content, refuse the
profile instead of stripping that field and calling the result complete.

Keep snapshot and result only in request memory and the initiating view's
volatile state. Release references on completion, refusal, cancellation,
navigation, logout, or authorization failure. No database, object store, local
storage, session storage, service worker cache, retry queue, request-body logs,
telemetry payloads, or diagnostic snapshot copies. Proposed responses use
`Cache-Control: no-store`. No automatic resubmission. A future operator-triggered
file download is the sole intended durable output and needs a separate UI/route
unit. Memory release does not promise forensic erasure from browser or OS memory.

## Operator flow and refusal behavior

This is a proposed flow, not an existing control or an instruction to install a
plugin. No automatic acquisition mechanism is authorized.

1. In the authenticated farm filament view, the operator selects one filament
   and explicitly supplies the bounded reference data as text. The eventual
   input UI is a separate unit, not an upload endpoint or local file picker.
2. The view shows the declared build, selected printer, system root, and parent.
   The operator confirms these exact selections. No host scan, guessed target,
   automatic parent ranking, or hidden fallback supplies missing data.
3. The read boundary rereads the selected filament with the existing session and
   farm-scoped `spoolLibraryResource` guards. Browser rows, spool IDs, nested
   spool filament snapshots, and legacy API credentials do not authorize reads.
   Bind the request to that farm and positive filament ID. Cancel if selection
   changes. Expired access or a changed/deleted filament requires a fresh action.
4. Only a supported, complete, compatible request could produce a read-only
   preview and an explicit download action, “Baixar perfil de filamento”. The
   explanation states “Dados de referência fornecidos por você. Este arquivo
   não foi validado na impressora.” No output applies a profile or commands a
   printer. No command scope, Connector permission, or retry behavior is added.

Refuse unsupported or mismatched versions, incomplete ancestry/configuration,
invalid shapes, bounds violations, forbidden content, ambiguous compatibility,
stale selection, and failed farm reads. Return a bounded reason without echoing
private values. Accessible examples are “Versão do OrcaSlicer não suportada”,
“Dados do perfil incompletos”, and “Não foi possível confirmar a compatibilidade”.
An unsupported version fails before any preset generation. No refusal-only
product route is authorized to simulate completion.

## Literal fixture audit

The complete original creation body in
[`aux-cases.json`](../../tests/fixtures/spoolman/parity/aux-cases.json),
`setup-filament-pla`, is:

```json
{
  "name": "PLA Red",
  "vendor_id": 1,
  "material": "PLA",
  "density": 1.24,
  "diameter": 1.75,
  "weight": 1000,
  "spool_weight": 150,
  "color_hex": "FF0000",
  "article_number": "ART-1",
  "external_id": "f1",
  "settings_extruder_temp": 210,
  "settings_bed_temp": 60
}
```

This is a literal original fixture, not a complete authenticated farm GET row.
The prior qualification's excerpt omitted three fields; the body above does
not. There is no captured farm response, explicit selected printer, complete
reference-shaped ancestor graph, or pinned Orca application schema attached to
that row. No actual reference snapshot or exact expected generated JSON can be
validated from it. Accordingly there are **zero proven successful fixtures**.
This document deliberately supplies no fabricated success bytes.

The row supports density 1.24, diameter 1.75, and nozzle temperature 210 as input
facts. It supplies no price or currency. Bed mapping depends on the parent's
plate settings. Do not infer a target, parent, missing density, price, currency,
nozzle variants, or machine settings from its material or name. Missing optional
price must omit a cost overlay, not refuse an otherwise valid future fixture or
invent a spool-cost fallback.

## Readiness and verification

No implementation unit is ready. The next bounded evidence unit is to pin the
primary rule above for one release and supply one complete original farm read
row plus one actual explicit reference snapshot. It must prove the complete
literal generated JSON, including inherited settings, nozzle variants, metadata,
compatibility, and exact UTF-8 bytes. If required data conflicts with the privacy
or procedural-content restrictions, report that conflict instead of weakening
the schema. Only after that proof may a separate decision define one pure planner
unit. UI, transport, bridge, and machine support remain separate and unauthorized.

This document changes no tests or product code. Check only its formatting and
`git diff --check`. Native gates own lint, typecheck, and build before publication.
No unit tests are changed or replayed. Browser, database, integration, hardware,
security integration, and final acceptance suites remain deferred. Existing
source notes, GPL notices, and the retained MIT notice remain unchanged.
