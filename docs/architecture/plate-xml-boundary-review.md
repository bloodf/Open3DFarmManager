# Strict 3MF XML and resource boundary review

Reviewed source SHA: `fe2d8a352ba09764389dcd07f4f33e2038cc9261`.

Scope: `packages/shared/src/print-file/xml-strict.ts`, `3mf-plate-model.ts` and the actual `zip.ts` read path, against the final `plate-model-v1` profile in `docs/roadmap/organizer-application-design.md:140`. Product files were read-only. This review does not establish that untrusted uploads are ready to enable.

## Findings

### P1: Component expansion allocates before enforcing the vertex budget

Source evidence, not a large executed attack: `3mf-plate-model.ts:1178` maps every component to a mesh/matrix pair. At line 1204, `items.map(expand)` materializes every build item's expansion. Only afterwards does line 1208 compare transformed vertices with `maxVertices`. Neither map has a cancellation checkpoint or a component-instance budget.

A bounded construction is one root mesh with three vertices and one triangle, one root components object containing 100,000 copies of `<component objectid="1"/>`, and 1,000 build items referencing the components object. The components use under 3 MiB of XML, two objects and three parsed vertices. All are within the default ZIP, object, build-item, depth and attribute caps. Expansion nevertheless constructs 100 million mesh pairs and composed matrices before the 300 million transformed vertices are refused. This can exhaust process memory or block the event loop before the intended refusal. No memory or timing measurement was attempted.

Narrow fix acceptance: account for each referenced mesh's vertex count before allocating its instance, stop at the configured transformed-vertex budget, and yield/check cancellation while traversing components and items. Avoid materializing rejected expansions. A lowered-limit fixture with repeated components must return `limit-exceeded` before expanding all items; cancellation must interrupt expansion. Keep one-level component enforcement.

### P2: Large exclusion lists escape the typed refusal boundary

Executed evidence on Node v24.22.2: a stored ZIP containing valid root relationships, a model placeholder and project settings with `printable_area` equal to `["0x0","200x0","200x200","0x200"]`, `print_sequence` equal to `"by layer"`, and `bed_exclude_area` equal to `Array(150000).fill("0x0")` rejects the `readPlateModel` promise with `RangeError: Maximum call stack size exceeded`. The project JSON is about 900 KB, below the part cap. With three exclusion points, the same model placeholder reaches the expected typed `unsupported-extension` refusal.

`3mf-plate-model.ts:1060` maps the entire list, then `bounds` at line 1015 creates coordinate arrays and spreads them into `Math.min`/`Math.max`. The engine's argument limit is smaller than the allowed input. The public catch handles only Stop, XmlStrictError and ZipError, so this upload bypasses the promised result union. This demonstrates an input-triggered exception, not a measured process crash.

Narrow fix acceptance: calculate extrema without argument spreading, bound exclusion work explicitly and check cancellation during large lists. The literal construction above must resolve with a documented success/refusal result, never an engine exception. Preserve validation of every supplied coordinate.

### P2: Unused component resources bypass reference validation

Executed evidence: a root model with a valid mesh object `1`, an unused object `2` containing `<components><component objectid="999"/></components>`, and a build containing only `<item objectid="1"/>` returns `ok: true`. The mesh has vertices `(1,1,0)`, `(2,1,0)`, `(1,2,0)` and triangle indices `0,1,2`; the project uses the 200 mm rectangle and by-layer sequence above.

`finishObject` at `3mf-plate-model.ts:883` only checks that a components object is nonempty. `meshOf` and the mesh-target check at lines 1167 and 1193 run only for build-reachable components. Thus unused dangling references, component-to-component references and cycles can survive despite the profile's requirement for resolvable references and mesh-only component targets. This matters when a successful strict read is trusted as validation of the retained package. It does not cause geometry expansion for the unused object.

Narrow fix acceptance: after all parts are parsed, validate every component edge against the complete part/object maps, including unused objects, without recursively expanding geometry. The fixture above must return `missing-reference`; an unused component targeting another components object must return `unsupported-component`. Keep cross-part forward references to real meshes valid.

### P2: References can cross the attribute byte limit

Executed directly against StrictXmlReader: with `maxAttributeValueBytes: 4`, `<r a="&amp;"/>` is accepted although its raw value has five bytes. The control `<r a="12345"/>` returns `limit-exceeded`.

At `xml-strict.ts:479`, a closing quote exits before the length check. At line 490, `reference` jumps over the remaining reference bytes without checking the resulting raw span. The default boundary can likewise be crossed with `"a".repeat(65535) + "&amp;"`, producing 65,540 raw bytes under a 65,536-byte cap. Numeric references containing arbitrarily many leading zeroes magnify the overrun up to the enclosing part cap because the numeric loop does not cap digit count. The default-sized and long-zero variants were source-inspected, not executed.

Narrow fix acceptance: enforce the raw byte ceiling through reference scanning and at the closing quote. Test exact-limit and one-over-limit values ending in named and numeric references, including leading zeroes. Preserve entity and XML-character validation.

## Inspected boundaries and limitations

Namespace inspection: scopes inherit bindings; default namespaces apply to elements only; `xml` has its reserved URI; reserved namespace rebinding, empty prefixed bindings, raw duplicate attributes and duplicate expanded attribute names are refused. End tags match the original qualified name. Model elements require the core URI, attributes use per-element plain/production/XML allow-lists, and required extensions must resolve to production declarations on the model. Relationships require the package URI and known attributes. Settings accept only an unnamespaced `config` root and intentionally ignore other declared namespaces. Only undeclared `slic3rpe:text` and `slic3rpe:shape` roots receive the skipped-subtree exception; visitors ignore their start events. Lexical validation still runs within skipped subtrees. No namespace confusion exploit was established by this inspection.

Executed lexical probes refused DOCTYPE, CDATA and a non-leading processing instruction as `unsupported-xml`, and an unknown entity as `malformed-xml`. Source inspection shows all non-comment `<!` constructs are refused, predefined entities and valid numeric XML characters are the only expansions, UTF-8/XML characters are checked over the full byte input, and a leading declaration is capped at 256 bytes. Non-ASCII names are deliberately unsupported. These probes do not cover every malformed XML spelling.

Budget inspection: defaults are 64 MiB per read part, 64 model parts including the root, 10,000 globally parsed objects, 1,000 build items, 64 selected items, 2,000,000 parsed vertices and separately 2,000,000 transformed vertices, depth 32, 32 attributes including namespace declarations, and 64 KiB raw attribute values. Overrides only lower positive safe-integer defaults. Depth and attribute-count checks run after scanning the start tag; part and plate counts are checked after accumulating their records. Triangles and components have no separate count cap, though part bytes bound their encoded input. The component expansion finding defeats the intended transformed-work bound.

Actual ZIP limits remain 1,024 entries, 255-byte names, a 4 MiB central directory, 1 GiB per declared/scanned entry, 2 GiB total declared and charged inflation, and ratio 200 above 1 MiB. Plate reads cap both compressed and uncompressed bytes at 64 MiB. Inflate has a declared-output ceiling followed by length and CRC checks. ZIP open inspects unread entries' directory records, not their contents. ZIP limits do not independently prevent the expansion or JSON findings. ZIP errors generally collapse to `unreadable-archive`; a read-time `entry-too-large` maps to `limit-exceeded`.

Abort inspection: source reads check before and after awaiting; checks cannot interrupt a source promise that never settles. UTF-8 validation yields between 1 MiB chunks, XML visitation and transformed vertices yield every 65,536 events/vertices. Single text/comment/reference scans, synchronous ZIP inflation/CRC, JSON parsing, settings list processing and pre-budget expansion have no internal yield. There is no universal elapsed-time cancellation guarantee or final check immediately before success. No abort timing or hostile-source hang experiment was run.

## Evidence and handoff

Executed only a bounded, task-local Node probe against the actual source modules. Its ZIP builder was copied from the existing synthetic test helper, not a replacement reader. The probe results above are observations from execution; expansion size and other boundary descriptions are source deductions. No unchanged test suite was replayed. `git diff --check` passed. The owned-document Prettier command could not run because the formatter executable was absent from this checkout and the primary checkout; no dependency install was attempted. Lint, typecheck and build belong to the gate owner. Integration, database, security integration and e2e acceptance remain pending the owner completion condition.

Gortex navigation was attempted with a bounded symbol query but the worktree view was not bound. Bounded text reads and searches supplied the source evidence; no reconciliation, indexing or daemon change was performed.

Resource baseline and probe diagnostics were recorded outside the repository. No services, containers, hardware, databases, simulators, worktrees or build outputs were created. The bounded evidence directory is retained for unresolved findings. No pre-existing resources were removed. This is a local review commit with no publication or GitHub changes.
