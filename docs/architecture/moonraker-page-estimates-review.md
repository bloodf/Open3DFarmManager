# Moonraker page estimates review

## Reviewed revision and scope

Reviewed implementation at `751b19346e5d58b11dbc4ecf2bd7116d9d40cd03`, including the behavior introduced by `e15944622134266dd15ba4a1cd0d91af25bae183`.

This is an independent bounded review of `packages/connector/src/moonraker/files.ts`, `packages/connector/src/runtime/file-list.ts`, and `packages/connector/src/runtime/api-query.ts`. The production query adapter and protocol schemas were read to verify the call boundary and serialization constraints. Product files were read-only. This report is neither publication authorization nor full-project acceptance.

Compared with e1594462, `moonraker/files.ts` and `runtime/api-query.ts` are unchanged. In `runtime/file-list.ts`, Kobra X adds imports, a `FileListTarget` variant, and a branch in `readPrinterFiles`. Its Moonraker branch is unchanged. The production query adapter described below is also unchanged from e1594462.

## Finding

**P2: Production API queries cannot obtain Moonraker estimates.** In `packages/connector/src/runtime/api-query-moonraker.ts:25-36`, `moonrakerQueryClient.request` maps list, dispatch, object-list and directory methods but has no mapping for `server.files.metadata`. `createApiQueryReader` supplies that client to the Moonraker target. Every selected metadata call therefore throws `Unsupported Moonraker query` before fetch. `listMoonrakerFiles` catches the refusal and preserves the file, so callers receive a successful page with no estimates even when the printer has valid metadata. A permissive fake client proves the page algorithm but does not prove production estimate delivery. The adapter boundary needs an authorized implementation decision and focused verification before this feature can be called complete. No adapter or backend policy change was made in this review.

A local literal probe called the actual adapter's metadata method with fetch replaced by a throwing sentinel. It observed the stated rejection and zero fetch calls. No network request occurred.

## Verified page behavior

- `answerApiQuery` supplies `previews: false` and an estimate selector. `readPrinterFiles` forwards it only to the Moonraker estimate path. The ordinary preview path still permits metadata for the listed set; the page-bound guarantee applies to API queries.
- The listing is capped at 200 and sorted by descending modification time before selection. `apiFiles` validates entries and retains their original indexes. The selector slices the validated API page and maps back to those indexes. Rejected API entries therefore do not shift requests onto unrelated listed files. The estimate path deduplicates valid indexes and excludes directories.
- `pageEnd` chooses the end before metadata, measuring UTF-8 bytes of the JSON result including its cursor and reserving 44 bytes per selected item. The reserve covers the estimate property and a finite nonnegative number's JSON representation. The 5,500-byte bound is for `wire`, not the outer reply envelope.
- Final serialization uses the chosen end as a cap. Missing estimates do not widen the page. Estimates do not change names, sizes, modification times, or order. A page unable to fit even one entry fails instead of returning a cursor that makes no progress.
- `nextOffset` is the exclusive end in the validated list, or null at its end. Iterating a stable listing preserves contiguous order. Offset pagination does not provide a snapshot across changing printer listings; inserts, removals, or reordered equal-time entries between requests can affect continuity. No stronger guarantee was established.
- Zero is preserved by the explicit undefined check. Negative, nonfinite, malformed or absent estimates are omitted. Metadata refusal leaves the file intact. Invalid base entries remain subject to the existing protocol filters.
- The request signal reaches the target client. Pre-aborted API queries make no listing or metadata calls. An abort during selected metadata causes a final `connector-unavailable` result. `Promise.all` can launch multiple selected requests before cancellation is observed; this is not a guarantee of serial cancellation or zero further invocations. No metadata outside the selected page is scheduled, and this path adds no retry.

## Executed evidence

A disposable local probe imported the actual TypeScript modules with Node v24.22.2 and reused existing dependencies without installing anything. It used only an in-memory Moonraker client and literal adapter rejection. No existing test file was executed.

| Probe                                                       | Observed result                                                                                               |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| 200 listed files, offset 20, limit 10                       | Exactly 10 metadata calls matching the returned names; next offset 30                                         |
| Zero, negative, NaN, infinity, missing and refused metadata | All six files retained; only zero attached as an estimate                                                     |
| Long multibyte names, maximum finite estimates, limit 100   | 200 files across 13 pages; every wire at most 5,500 bytes; calls match each returned page; contiguous cursors |
| Missing versus present estimates                            | Same selected first window of 16 files; no widening                                                           |
| Abort before read                                           | Zero metadata calls; unavailable result                                                                       |
| Abort during metadata                                       | One metadata call observed; unavailable result; no out-of-page call                                           |
| Actual production adapter metadata method                   | Unsupported-method rejection; zero fetch calls                                                                |

Source comparison used `git diff e1594462 HEAD --` with the three owned review subjects. Bounded Gortex navigation failed because the checkout has no bound worktree view; bounded text reads were used instead. No indexing, reconciliation or daemon changes were attempted.

The owned document was formatted with the existing Prettier installation. Required evidence is `git diff --check && test -s docs/architecture/moonraker-page-estimates-review.md`. Lint, typecheck and build belong to the gate and were not run here. Unchanged unit suites and integration, database, security, hardware and browser acceptance checks were not run; final acceptance remains deferred under repository policy.
