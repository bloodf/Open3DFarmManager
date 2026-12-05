# Next generic Klipper read API slice

Scope: read-only Integration API v1 behavior for Klipper/Moonraker job history and file listing, compared with the pinned Moonraker documentation. Upload (#995), commands, live telemetry, WebRTC and status are excluded. This document is an exploration record and one implementation contract. It is not product, API or schema evidence, and it changes no behavior.

## Pinned revisions

| Item                     | Revision                                                                                                                           |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| OpenFarm base            | `51fcc4fbf7136f8c4ca8911aad5a7a17bc600cfa`                                                                                         |
| Moonraker documentation  | `Arksine/moonraker@73e8d797660c157ba5740820bef4238c5537e731` (`docs/external_api/file_manager.md`, `docs/external_api/history.md`) |
| Integration API contract | `docs/api/openapi-v1.yaml` at the base revision                                                                                    |

## Open claims and ownership

- No open GitHub PR matched the scope terms (`klipper`, `moonraker`, `read-api`, `files`, `history`) at exploration time.
- No existing roadmap file owned this scope. Adjacent owners: `docs/roadmap/job-history-integration.md` (job lifecycle identity, #1136) and `docs/roadmap/u1-plugin-support.md`. Neither covers the file-listing read path.

## Surfaces inspected

| Surface                     | Code                                                                                                                                                                                                                                                          | Pinned Moonraker behavior                                                                                                                       | Result                                                                                                      |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `GET /printers/{id}/files`  | `apps/farm/server/api/integrations/v1/printers/[id]/files.get.ts` → `apps/farm/server/utils/integration-api-query.ts` → `packages/connector/src/runtime/api-query.ts` (`answerApiQuery`) → `packages/connector/src/moonraker/files.ts` (`listMoonrakerFiles`) | `server/files/list` (flat, all gcode files, `path` relative to `gcodes`); `server/files/metadata?filename=` returns `estimated_time` in seconds | Name, size and modified time match. `estimatedSeconds` is never populated (see gap).                        |
| `GET /printers/{id}/macros` | `api-query.ts` macros branch                                                                                                                                                                                                                                  | `printer.objects.list`                                                                                                                          | Matches the spec; not in scope.                                                                             |
| `GET /jobs`                 | `apps/farm/server/utils/integration-read.ts`, `job-history-core.ts`, `packages/connector/src/moonraker/history.ts`                                                                                                                                            | `server/history/list` (`since`, `limit`, `order`)                                                                                               | Maps `filename`, durations and filament usage. Import is bounded (4 pages of 50). No generic gap confirmed. |

Schema reference: `PrinterFile` in `docs/api/openapi-v1.yaml` declares `estimatedSeconds` as an optional, non-negative number. The protocol schema `ApiQueryFile` (`packages/farm-protocol/src/api-query.ts`) and the mapping in `api-query.ts` already accept it.

## The one candidate gap

**`estimatedSeconds` is never returned for Moonraker printers through the Integration API.**

Evidence chain:

1. `answerApiQuery` calls `readPrinterFiles(source.files, { previews: false, ... })`.
2. `readPrinterFiles` passes `metadata: input.previews` (`packages/connector/src/runtime/file-list.ts`, Moonraker case) — so `metadata` is `false`.
3. `listMoonrakerFiles` returns early when `metadata` is false (`packages/connector/src/moonraker/files.ts`, the `if (!metadata)` branch), dropping `estimatedTime`.
4. `api-query.ts` only sets `estimatedSeconds` when `estimatedTime` exists, so the field is always absent.

Moonraker supplies the value via `server/files/metadata?filename=<path>` (`estimated_time`, seconds, pinned in `file_manager.md`).

**Why this is a candidate and not a contract violation:** the schema marks `estimatedSeconds` optional, so an absent value is compliant. The gap is a missing optional read-only field that the documented surface and the protocol schema already anticipate.

**Why it is not yet a safe slice:** the reason metadata is off is cost. With `metadata: true`, `listMoonrakerFiles` issues one `server/files/metadata` request per file (up to 200) for the whole listing, and `answerApiQuery` recomputes that listing for every page request. Turning the flag on naively multiplies Moonraker requests by up to 200 per page. The page slice is applied only after `pageWire` (`api-query.ts`), so metadata cannot be scoped to the returned page today.

## Prerequisite before any implementation

Metadata must be requested only for the page being returned. Required prerequisite:

- `listMoonrakerFiles` (or the caller in `readPrinterFiles`) must accept a page window (`offset`, `limit`) and fetch metadata only for those entries, with the existing 200-file cap and `MAX_API_QUERY_RESULT_BYTES` budget unchanged.
- `pageWire` must keep its byte-budget shrink behavior with metadata-bearing entries.

Until that prerequisite exists, enabling `metadata` in the Integration path would regress request volume. This is a prerequisite, not a finished slice.

## Next implementation contract (draft, not started)

Goal: make Moonraker `estimatedSeconds` available on `GET /printers/{id}/files` pages with bounded Moonraker requests.

- Owner modules: `packages/connector/src/moonraker/files.ts` (page-scoped metadata) and `packages/connector/src/runtime/api-query.ts` (wire up the page window). No change to `packages/farm-protocol`, `docs/api/openapi-v1.yaml` or the OpenFarm route handlers.
- Mock acceptance: the existing simulator literal `estimated_time: file.estimatedTime` (`packages/sim-tools/src/mocks/moonraker-mock.ts`, metadata handler) must still be accepted unchanged, and the test fixtures using `estimated_time: 42` (`tests/node/moonraker-files.test.ts`, `tests/node/files-list-channel.test.ts`) must keep passing without edits to their assertions.
- Required behavior: for a page of N entries, Moonraker receives at most N metadata requests and zero for entries outside the page; `estimatedSeconds` is present only when Moonraker returns a finite non-negative `estimated_time`; absent or malformed metadata keeps the entry without the field.
- Authorization: unchanged `files:read` scope through `readIntegrationApiQuery`. No printer-specific fields; Creality, Anycubic and Kobralink keep their current behavior.
- Verification to run in that task: exact changed test files only (per `AGENTS.md`), owned formatter, `git diff --check`. Lint, typecheck and build stay separate gates.

## Limitations

- Gortex navigation was unavailable for this linked worktree; symbol and path claims were verified with bounded `rg` searches and direct file reads.
- Moonraker documentation was checked at the pinned revision only; no live Moonraker or hardware was used.
- No tests were run because no code changed.
- Upload (#995), commands, live telemetry, WebRTC, deployment and acceptance suites were not inspected by design.
