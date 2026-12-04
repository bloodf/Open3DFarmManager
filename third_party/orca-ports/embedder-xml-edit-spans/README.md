# embedder XML edit spans

Port of `_object_span`, `_insert_before`, `_remove` and `_max_id` from
`bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee`, `src/embedder/threemf.py`,
into `packages/shared/src/orca-embedder/embedder-xml-edit-spans.ts`.

## Scope

- Pure text helpers over caller-supplied in-memory XML snapshots. No ZIP reads or writes, no
  filesystem, network, host, Orca or printer access, and no XML entity resolution.
- Not yet wired into any project-edit runtime (`_add_part` / `_remove_part` / writer are not
  ported here). No end-to-end 3MF edit parity is claimed.

## Deviations from the source

- Typed `{ ok, value } | { ok: false, refusal }` results instead of `ThreeMFError`; refusals carry
  pt-BR product copy, an English detail, and `sourceCode: 'xml_layout'` where the source raises.
- Duplicate matches are refused as `ambiguous`; the source takes the first match.
- Comments and CDATA sections are opaque for span selection, removal and insertion anchors; the
  source regexes also match inside them. `maxId` keeps source behaviour (ids in comments count).
- Unterminated comments/CDATA/start tags, missing closing tags inside the span and nested
  same-name start tags are refused as `malformed`; documents with `<!DOCTYPE` are refused as
  `unsupported_dtd`.
- `_remove` accepts any regex in the source; the port only accepts the three patterns the source
  uses: `component` by `objectid` (self-closing), `object` by `id`, `part` by `id`.
- Ids must be canonical decimal integers within `Number.MAX_SAFE_INTEGER`; non-ASCII decimal
  digits (which Python `\d`/`int()` accept) are refused as `invalid_id`.
- Inputs are bounded: `MAX_XML_CHARS` per text/result, `MAX_TAG_CHARS` per matched start tag,
  `MAX_ID_TEXTS` snapshots per id scan. Scanning is linear `indexOf`-based; regexes have no
  nested quantifiers.
- Python `\s`/`\w` are approximated with JavaScript `\s` and `[\p{L}\p{N}_]`.
- `nextId` exposes the source's `_max_id(...) + 1` allocation.

## Tests

`tests/unit/orca-ports/embedder-xml-edit-spans.test.ts`. Parity expectations are literal outputs
of the source functions run on the same literal documents; deviation cases are hand-written.
