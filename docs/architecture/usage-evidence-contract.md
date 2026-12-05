# Usage application evidence contract

Review of commit `37ff0d83`, which exports the usage evidence port from the shared package root. Upstream is `bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030`. This is a source review with a pure-function probe. It is not a test result, a typecheck or ship acceptance.

Both functions are passive. They classify what the caller says it observed. They send nothing, retry nothing, reconcile nothing and read no response.

## Public names

Exported from `packages/shared/src/index.ts`: the functions `classifyUsageApplication` and `describeSpoolmanError`, and the types `UsageResponseEvidence`, `UsageApplication`, `SpoolmanErrorEvidence`, `SpoolmanErrorDescription` and `WriteFailure`.

`maybeApplied`, `parseSlice`, `SliceXmlDocument`, `SliceXmlPlate` and `SliceXmlElement` are **not** root exports.

## `classifyUsageApplication(evidence): UsageApplication`

| Input evidence                                                  | Result      | Upstream case (`rfid.py` `maybe_applied`)  |
| --------------------------------------------------------------- | ----------- | ------------------------------------------ |
| `{ kind: 'success' }`                                           | `applied`   | Not in `maybe_applied`: the call returned. |
| failure `not-sent`                                              | `refused`   | `NotSent`, including `OriginChanged`       |
| failure `http`, `status < 500`                                  | `refused`   | `HTTPError` below 500                      |
| failure `http`, `status >= 500`                                 | `uncertain` | `HTTPError` 500 or above                   |
| failure `url`, reason `connection-refused` or `name-resolution` | `refused`   | `URLError` with that reason                |
| failure `url`, reason `other`                                   | `uncertain` | Any other `URLError`                       |
| failure `other`                                                 | `uncertain` | Every other exception                      |

- `applied`: the caller asserted success. The function has no status, body or request identity to check that claim.
- `refused`: the write is taken as certainly not applied.
- `uncertain`: the write may have been applied. It must not be retried automatically.

No result grants retry authority. `refused` says nothing was applied, not that sending again is allowed. Upstream `_send_row` (`editor.py`) saves a `sending` intent before the request. It marks a possibly applied row `unknown` and never retries it by itself. A refused row returns to its earlier state with the error. A caller needs that same persisted intent; this port does not provide it.

## `describeSpoolmanError(error): SpoolmanErrorDescription`

| Input                          | Output                         | Upstream `_spoolman_error` branch, in order            |
| ------------------------------ | ------------------------------ | ------------------------------------------------------ |
| `{ kind: 'http', status }`     | `{ kind: 'http', status }`     | `HTTPError`                                            |
| `{ kind: 'os' }`               | `{ kind: 'unreachable' }`      | Other `OSError`: URL error, timeout, dropped link      |
| `{ kind: 'runtime', message }` | `{ kind: 'refusal', message }` | `RuntimeError`; message returned unchanged, even empty |
| `{ kind: 'other' }`            | `{ kind: 'unexpected' }`       | Anything else                                          |

This chooses wording only. **Never derive application state from it.** `unreachable` covers timeouts after sending, `http` covers 5xx, and `unexpected` covers a malformed answer: all can be `uncertain`. The port also drops the detail inside upstream `unreachable` (bad address, refused, timeout, unknown host, other), so a caller cannot recover it from the result.

## Caller obligations

- Build `success` only after a 2xx response was fully received and parsed. Upstream accepts an empty body or any valid JSON, through `_spoolman_open` (`sources.py`). `fetch` resolves for 4xx and 5xx, so a resolved promise is not success.
- A missing response, timeout, reset, abort, or an unreadable or malformed 2xx body is failure `other` (or `url` with reason `other`).
- Use `connection-refused` or `name-resolution` only when the client proves that cause. A generic network error does not.
- Use `http` only for a status really received from the server.
- Check source identity before sending. Upstream pins the Spoolman origin, raises `OriginChanged` before a request if settings moved, and `usage_book` refuses an entry recorded against another origin. The evidence types carry **no** origin, spool, row or request identity, so the classifier cannot reject a stale or foreign response. The caller must bind each outcome to the request and origin that produced it.

## XML parser boundary

The runtime JavaScript of `spooler-waste.ts` is the same before and after `37ff0d83`, after type stripping and whitespace normalization. Only types changed.

`SliceXmlDocument` lists what `parseSlice` uses: `querySelector(selector)` (only its truthiness, for `parsererror`), `getElementsByTagName(name)` yielding plates, each plate's iterable `children`, and each child's `tagName` and `getAttribute(name)`.

By reading the types, a parser returning a DOM `Document` remains assignable where DOM iterable types are present, and no ambient DOM type is needed by the module. No compiler was run for this review. A Node parser result lacking `querySelector` or `children` needs an adapter. No test passes a plain structural result without a `Document` cast.

No in-tree product code calls `parseSlice`, `maybeApplied`, `classifyUsageApplication` or `describeSpoolmanError` outside these two leaf modules, so no browser caller changes.

## Findings

No finding shows a typed, correctly built input being classified differently from upstream.

1. **Malformed evidence can read as `refused`** (medium, latent). `packages/shared/src/orca-spooler/spooler-waste.ts:209-218` has no runtime check and no default. An unknown failure `kind`, an unknown or missing `url` reason, and a missing or `NaN` status all give `refused`. Upstream sends unrecognized exceptions to "may have applied". The types block the unknown and missing cases in checked code, but not for casts or decoded JSON; `NaN` type-checks as a number. Related: `{ kind: 'failure' }` without `failure` throws `TypeError`, and an unknown description `kind` returns `undefined`. Validate at the boundary, or default to `uncertain`, before the first consumer.
2. **Status `0` or below is `refused`** (medium, latent). `spooler-waste.ts:214`. Some HTTP clients report `0` when no response arrived, which is possibly applied. `tests/unit/orca-ports/usage-application-evidence.test.ts:17` expects `refused` for `-1` and `0`, so changing this is a deliberate contract change.
3. **`refusal` is not an application outcome** (low). `usage-application-evidence.ts:22,28,39-40`. A `runtime` error that is not `NotSent` is failure `other`, which is `uncertain`, although it is described as `refusal`.
4. **Parser port has no package route** (low). `docs/architecture/plugin-public-api.md:15` says callers can supply parser results. `packages/shared/src/index.ts:494` exports only `WriteFailure` from `spooler-waste.ts`, and the package exports only `.`, so `parseSlice` is reachable by relative source path only.

None of these blocks the root export itself. Findings 1 and 2 should be settled before a consumer books or re-books usage from these results.

## Proof

Run from the repository root with Node 24. It imports the real package root, so it also shows which names are exported. The hook only adds `.ts` to extensionless relative imports. It makes no network or printer calls.

```sh
node --experimental-transform-types --no-warnings --input-type=module <<'EOF'
import { registerHooks } from 'node:module'
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context)
    } catch (error) {
      if (!specifier.startsWith('.')) throw error
      return next(`${specifier}.ts`, context)
    }
  },
})
const m = await import(`${process.cwd()}/packages/shared/src/index.ts`)
const f = (failure) => m.classifyUsageApplication({ kind: 'failure', failure })
console.log(typeof m.classifyUsageApplication, typeof m.describeSpoolmanError, typeof m.parseSlice, typeof m.maybeApplied)
console.log(m.classifyUsageApplication({ kind: 'success' }), f({ kind: 'other' }))
console.log(f({ kind: 'http', status: 0 }), f({ kind: 'http', status: NaN }), f({ kind: 'http' }))
console.log(f({ kind: 'timeout' }), f({ kind: 'url', reason: 'timeout' }), f({ kind: 'url' }))
console.log(m.describeSpoolmanError({ kind: 'nope' }))
EOF
```

Expected output at the reviewed commit:

```text
function function undefined undefined
applied uncertain
refused refused refused
refused refused refused
undefined
```

Runtime body comparison:

```sh
node --no-warnings --input-type=module <<'EOF'
import { execFileSync } from 'node:child_process'
import { stripTypeScriptTypes } from 'node:module'
const file = 'packages/shared/src/orca-spooler/spooler-waste.ts'
const js = (rev) =>
  stripTypeScriptTypes(execFileSync('git', ['show', `${rev}:${file}`], { encoding: 'utf8' })).replace(/\s+/g, ' ')
console.log(js('37ff0d83^') === js('37ff0d83'))
EOF
```

Expected output: `true`.

The exact-file tests that cover these names are `tests/unit/orca-ports/shared-plugin-public-api.test.ts` (root imports) and `tests/unit/orca-ports/usage-application-evidence.test.ts` (leaf imports). They were not run for this review.
