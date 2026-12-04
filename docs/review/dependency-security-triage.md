# Dependency security triage (issue #576)

Status: static triage complete; Slice A ([terser](#remediation-record-terser-slice-a)) and Slice B ([nested minimatch](#remediation-record-nested-minimatch-slice-b)) are applied. Slices C to E are open. The sections before those records describe the base commit, not the current lockfile.

## Identity and method

- Date: 2026-12-04
- Base commit: `3c36798e`
- Lockfile: `package-lock.json`, lockfileVersion 3, SHA-256 `bd505d13ab06c2cb7e0f56c7c10560059b99e103e6986d1b0231d1e0ff773590`
- Audit command: `npm audit --omit=dev --package-lock-only --json` (npm 11.19.1, the version pinned in `apps/farm/Dockerfile`)
- Audit result: 11 affected lockfile nodes (10 moderate, 1 high, 0 critical). No `npm audit fix` was run.
- Local tooling: Node v24.22.3 (the Dockerfile pins 24.23.0), prettier 3.10.1 from the lockfile.
- Installed tree: `npm ci --ignore-scripts`, matching the Dockerfile's install flags. Installed versions equal the lockfile.

Advisory and registry facts come from the GitHub advisory records, the npm registry metadata, and the maintainers' changelogs and commits. Each cited link below is public.

## Affected lockfile nodes

| Locked node                                                                                      | Version | Findings                                                           | Fix floor (advisory ranges)                                                     |
| ------------------------------------------------------------------------------------------------ | ------- | ------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| `tar`                                                                                            | 7.5.23  | 20 advisories: 19 high, 1 moderate (`GHSA-p96f-8xj2-g85p`)         | 7.5.24 for `GHSA-ph3c-p786-j4rp`; 8.0.0 for 18; 8.0.2 for `GHSA-7c32-79xj-j3jp` |
| `terser`                                                                                         | 5.51.2  | `GHSA-6jpm-p5cq-9q44` (moderate, CVSS 5.3)                         | 5.51.3                                                                          |
| `readdir-glob/node_modules/minimatch`                                                            | 10.2.6  | `GHSA-c859-jr93-m5j4` (moderate); `GHSA-g3hv-75wg-m249` (moderate) | 11.0.8; 11.0.1                                                                  |
| `readdir-glob`                                                                                   | 3.0.0   | Propagation from the nested minimatch                              | Via minimatch fix                                                               |
| `archiver`                                                                                       | 8.0.0   | Propagation from `readdir-glob`                                    | Via minimatch fix                                                               |
| `nitropack`                                                                                      | 2.14.0  | Propagation                                                        | Via dependency fixes                                                            |
| `nuxt`, `@nuxt/nitro-server`, `@nuxt/nitro-v3-server`, `@nuxt/vite-builder`, `@nuxt/vite-server` | 4.7.1   | Propagation                                                        | Via dependency fixes                                                            |

Notes on the audit:

- The root `minimatch@11.0.9` is outside both minimatch ranges and is not a finding.
- The `nuxt@4.6.3` remediation the audit proposes is a major downgrade. It is not authorized and is not recommended. It was not evaluated further.
- The GitHub advisory records return `first_patched_version: null` for most tar entries. The fix floors above are taken from the advisory version ranges, the registry versions, and the maintainers' commits and changelogs, not from that field.

Advisories reviewed (GitHub advisory records):

- tar: [GHSA-25mm-r35j-6hgm](https://github.com/advisories/GHSA-25mm-r35j-6hgm), [GHSA-mhqm-9wj8-w7r4](https://github.com/advisories/GHSA-mhqm-9wj8-w7r4), [GHSA-jmj2-9c5q-vw73](https://github.com/advisories/GHSA-jmj2-9c5q-vw73), [GHSA-hqgx-p3r3-2cfg](https://github.com/advisories/GHSA-hqgx-p3r3-2cfg), [GHSA-gvrf-jx37-rjv5](https://github.com/advisories/GHSA-gvrf-jx37-rjv5), [GHSA-6wwr-g865-f46r](https://github.com/advisories/GHSA-6wwr-g865-f46r), [GHSA-4pf9-5fpx-xmr6](https://github.com/advisories/GHSA-4pf9-5fpx-xmr6), [GHSA-3wwj-8j6r-q339](https://github.com/advisories/GHSA-3wwj-8j6r-q339), [GHSA-98v3-7xjr-fg83](https://github.com/advisories/GHSA-98v3-7xjr-fg83), [GHSA-wpwg-r92p-fjjh](https://github.com/advisories/GHSA-wpwg-r92p-fjjh), [GHSA-rgjp-p5j7-w36x](https://github.com/advisories/GHSA-rgjp-p5j7-w36x), [GHSA-qv2w-fc3h-pm27](https://github.com/advisories/GHSA-qv2w-fc3h-pm27), [GHSA-p96f-8xj2-g85p](https://github.com/advisories/GHSA-p96f-8xj2-g85p), [GHSA-mpg7-vg3p-wc3m](https://github.com/advisories/GHSA-mpg7-vg3p-wc3m), [GHSA-ffhw-4r4q-5cwv](https://github.com/advisories/GHSA-ffhw-4r4q-5cwv), [GHSA-7c32-79xj-j3jp](https://github.com/advisories/GHSA-7c32-79xj-j3jp), [GHSA-72fp-85cc-g945](https://github.com/advisories/GHSA-72fp-85cc-g945), [GHSA-ph3c-p786-j4rp](https://github.com/advisories/GHSA-ph3c-p786-j4rp), [GHSA-xm6h-2993-3ch9](https://github.com/advisories/GHSA-xm6h-2993-3ch9), [GHSA-9hmx-4f52-v64x](https://github.com/advisories/GHSA-9hmx-4f52-v64x)
- terser: [GHSA-6jpm-p5cq-9q44](https://github.com/advisories/GHSA-6jpm-p5cq-9q44); fix commit [terser/terser@a63e814](https://github.com/terser/terser/commit/a63e814e816405e1d9cad106b1aeaa29c5c12bdc)
- minimatch: [GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4), fix commit [isaacs/minimatch@784603e](https://github.com/isaacs/minimatch/commit/784603e09641970d2ba2caf8c73a95d1015cc67d); [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249), fix release [v11.0.1](https://github.com/isaacs/minimatch/releases/tag/v11.0.1)
- tar 8 migration: [node-tar CHANGELOG, 8.0](https://github.com/isaacs/node-tar/blob/main/CHANGELOG.md)
- minimatch 11 changes: [minimatch changelog, 11.0](https://github.com/isaacs/minimatch/blob/main/changelog.md)

## Dependency paths

Every affected node is reached through `apps/farm`, which declares `nuxt` in its `dependencies` (not `devDependencies`). npm therefore classifies the whole Nuxt and Nitro build toolchain as production. The chains:

- `tar`: `apps/farm` → `nuxt` → `@nuxt/nitro-server` → `nitropack` → `@vercel/nft` → `@mapbox/node-pre-gyp` → `tar@^7.4.0`
- `minimatch` (root 11.0.9 is not affected): `nitropack` → `@vercel/nft` → `glob@^14.0.6` → `minimatch@^11.0.5` (hoisted to the root)
- nested `minimatch@10.2.6`: `nitropack` → `archiver@8` → `readdir-glob@3` → `minimatch@^10.2.2`
- `terser`: `nitropack` → `@rollup/plugin-terser@1.0.2` → `terser@^5.49.2` (also a `vite` peer)

The `connector` package's production closure does not reach any of these nodes.

## Exposure classification

### Proven by the evidence gathered

1. **Runtime image.** The farm `Dockerfile` runtime stage copies only `apps/farm/.output`, plus licence files and migrations. It runs `node server/index.mjs`. No `node_modules` is copied into the runtime image.
2. **Built output.** A local `npm run build -w @open3dfarmmanager/farm` (22 s) passed. `apps/farm/.output/server/node_modules` holds 31 packages, and none of the 11 affected names appears at any depth. The traced `server/package.json` lists only application runtime dependencies. A grep of `server/chunks` and `server/index.mjs` found no import of the affected packages.
3. **Shipped source map.** `server/index.mjs.map` contains zero `sources` and zero `sourcesContent`, so the terser input-sourcemap leak (`GHSA-6jpm-p5cq-9q44`) has no content to expose in this build.
4. **Terser step.** Nitro registers its terser plugin only when `nitro.options.minify` is set. The `node-server` preset does not set it, and the build log has no minify step. The terser dependency is therefore build-time and inactive for this preset.
5. **node-pre-gyp call sites.** `tar` is called only in `@mapbox/node-pre-gyp`'s `install.js`, `package.js` and `testpackage.js`. `@vercel/nft` references node-pre-gyp only through its binary locator (`out/analyze.js` registers `pregyp.find` as a trigger, and `out/utils/binary-locators.js` loads the versioning and napi helpers); it does not call the install, package or test functions. The install path is an install-time binary download, and install scripts are disabled by `--ignore-scripts` in both the Dockerfile and the local install.
6. **readdir-glob call sites.** `readdir-glob@3.0.0` calls only `new minimatch.Minimatch(...)` and `.match()`. Neither is removed in minimatch 11.
7. **Project source.** A bounded search of `apps/`, `packages/`, `tools/` and `scripts/` found no archive extraction (`tar`, `unzip`, `gunzip`), no glob or minimatch import, no `inputSourceMap` or `sourcesContent` handling, and no `minimatch.escape` use.
8. **Licences.** `tar` and `minimatch` are BlueOak-1.0.0, `terser` is BSD-2-Clause, `readdir-glob` is Apache-2.0, and `nitropack`, `nuxt` and `archiver` are MIT. None of the affected packages appears in `THIRD_PARTY.md`, and none is shipped in `.output`.

### Not proven (missing evidence)

- Whether any CI workflow, `infra/` image, or test-base image runs `npm install` with scripts enabled, or extracts untrusted archives with these packages. Those files were not reviewed in this unit. They are the remaining place where the tar advisories could matter.
- Whether the node-pre-gyp `install` path is ever invoked in a way that would process attacker-supplied archives. Nothing in the farm build does so, but that was argued statically.
- Runtime behaviour of any candidate version. No candidate was executed, and no tests were run.

Exploitability is not claimed. The advisories describe conditions (malicious archives for tar, attacker-chosen glob patterns for minimatch, source maps with `sourcesContent` for terser) that the farm build and image do not appear to expose. The classification above is about reachability in this repository's build and image, not about the upstream packages in general.

Recorded metadata discrepancy: `apps/farm/.output/nitro.json` reports `versions.nitro` as 2.13.6, while the installed top-level `nitropack` is 2.14.0. The cause was not investigated.

## Lock-only resolution experiments

Each scenario ran `npm` with `--package-lock-only` in a scratch copy of the manifests and lockfile. The repository was not modified. Each was then audited with the same command.

| Scenario | Change                                                                                     | Audit total | Remaining                                         |
| -------- | ------------------------------------------------------------------------------------------ | ----------- | ------------------------------------------------- |
| Baseline | none                                                                                       | 11          | tar (high), terser, nested minimatch, propagation |
| S1       | `npm update terser` (manifest unchanged): terser 5.51.2 → 5.51.4                           | 10          | tar (high), nested minimatch, propagation         |
| S2       | override `readdir-glob.minimatch` → 11.0.10                                                | 2           | tar (high), terser                                |
| S3       | override `tar` → 8.0.2                                                                     | 10          | nested minimatch, terser, propagation             |
| S4       | S1 + S2 + S3 as overrides (`tar` 8.0.2, `terser` 5.51.4, `readdir-glob.minimatch` 11.0.10) | 0           | none                                              |

S4 was also installed in its scratch directory with `npm ci --ignore-scripts`. The installed tar exports `extract`, `create`, `x` and `c`, and is 8.0.2 with `engines.node >=22`. The project's `engines` (`^22.22.3 || >=24.22.2 <25`) and the Dockerfile's Node 24.23.0 both satisfy that.

S4 is a lock-level result only. It has not been built or executed.

## Candidate fixes and compatibility

### terser 5.51.4 (lock-only refresh; recommended first)

- Within `@rollup/plugin-terser@^5.49.2` and the `vite` peer range `^5.16.0`. No manifest change is needed.
- Licence BSD-2-Clause (unchanged), engines `>=10`.
- Clears `GHSA-6jpm-p5cq-9q44`. The build-time impact is limited, as described above.

### readdir-glob minimatch 11.0.10 (override; recommended second)

- `archiver@8` pins `readdir-glob@^3.0.0`, and `readdir-glob@4.0.0` (which requires minimatch `^11.0.1`) cannot be selected without changing archiver or using an override.
- The override is API-compatible on the observed call sites (`Minimatch` constructor and `.match`). minimatch 11 removed `makeRe`, `debug`, `AST`, `matchOne`, `slashSplit`, `levelTwoFileOptimize` and `maxExtglobRecursion`. None of these is used by readdir-glob.
- Licence BlueOak-1.0.0, engines `20 || >=22`. The readdir-glob 3 manifest declares `>=18`, so the override narrows the supported Node range for that subtree. The project is on Node 22+ and 24, so this is acceptable only if the owner accepts it.

### tar 8.0.2 (override; not ready to ship)

- Clears all 20 tar advisories (see the range check).
- Breaking API: tar 8.0 removes callbacks, streams, and the `sync` option. Commands return promises. `extract()` reads the archive from `input` or `file`, and does not return a writable stream.
- The node-pre-gyp `install` path calls `tar.extract({ cwd, strip, onentry })` inside a stream-based pipeline, with no `input` or `file` option (`lib/install.js`, `extract()`). Under tar 8 that call does not match the old contract, so the install and extract path would break. This was verified by reading the code and the tar 8 README, not by execution.
- That path is not reached by the farm build (see the proven facts above). The override is still unsafe to ship on its own, because it breaks a documented node-pre-gyp function. It needs either an upstream release of node-pre-gyp or nft that accepts tar 8, or a tested local replacement.
- Engines `>=22`, licence BlueOak-1.0.0 (unchanged).

### Not recommended

- `npm audit fix` or the audit's `nuxt@4.6.3` suggestion. Both are major changes and the audit does not show they clear the findings.
- Moving `nuxt` to `devDependencies`. This would change the audit scope, not the build-stage exposure. It is an owner decision, not a security fix.

## Bounded implementation slices

Each slice must pass `npm run lint`, `npm run typecheck` and `npm run build`. Lint, typecheck and build are separate gates and are not unit tests. No new Playwright, e2e, Postgres, Go, RTSP or other integration suite is run before project completion. Slice A adds one Node unit test file. If a slice adds or changes a test file, only that exact file is run.

- **Slice A (terser, lock-only).** Change: `package-lock.json` only. Run `npm update terser --package-lock-only --ignore-scripts`. Acceptance: the production audit has no `terser` entry; `npm ci --ignore-scripts` succeeds; the three gates pass; the farm `.output` file names and per-file hashes match the baseline, except `nitro.json` (it carries a build timestamp). See the note below.
- **Slice B (nested minimatch).** Change: `package.json` override `"readdir-glob": { "minimatch": "11.0.10" }` plus the lockfile. Acceptance: no minimatch entry in the audit; the farm build passes; `.output` unchanged; a one-off script outside the repository shows `readdir-glob` match results identical to 10.2.6 on a fixed fixture set. The engine narrowing for that subtree must be recorded in the PR.
- **Slice C (tar, decision first).** Change: only after an owner decision. Options: (a) wait for an upstream nft, nitropack or node-pre-gyp release that accepts tar 8; (b) apply the tar 8 override plus a tested replacement for node-pre-gyp's install/extract path; (c) accept the risk with written justification. Acceptance for any option: no tar entry in the audit; farm `.output` unchanged; a scripted check that `@mapbox/node-pre-gyp` loads and that its install path either works or is documented as unused.
- **Slice D (notices).** Change: `THIRD_PARTY.md` and `THIRD_PARTY_NOTICES.md` only if a slice changes a retained notice. The notices currently name `nitropack@2.13.6`, `@nuxt/nitro-server@4.6.4` and `nuxt@4.6.4`, while the lockfile pins 2.14.0 and 4.7.1. That mismatch predates this triage and should be resolved in the same notice refresh.
- **Slice E (unreviewed surface).** Review `.github/workflows`, `infra/*` Dockerfiles and test-base images for `npm install` with scripts and for archive extraction. This is the remaining evidence gap in section "Not proven".

The `.output` baseline for this review is the local build of `apps/farm` at this commit: 1,806 files totalling 25 MB. Its per-file SHA-256 listing is kept in the session scratch directory, not in the repository. Later slices should compare against a fresh build of their own inputs, not against this listing, because `nitro.json` changes on every build.

## Remediation record: terser (Slice A)

### Change

- `package-lock.json` only, from `npm update terser --package-lock-only --ignore-scripts` (npm 11.19.1): `node_modules/terser` 5.51.2 → 5.51.4 (`version`, `resolved`, `integrity`). No other entry changed and `package.json` is unchanged. New lockfile SHA-256: `8214cf2fce4b4f121ec5ed91ccb2d7c97a7dbc15cc20c63d6da26246ddc78932`.
- 5.51.4 is within `@rollup/plugin-terser`'s `^5.49.2` and `vite`'s `^5.16.0` peer range. Both resolve to the single root copy.
- Licence BSD-2-Clause, `engines.node >=10` and the dependency list are unchanged. The `LICENSE` file is byte-identical in 5.51.2 and 5.51.4. Neither notices file lists terser, so no notice changed.
- The [maintainer changelog](https://github.com/terser/terser/blob/master/CHANGELOG.md) shipped in the package lists the sourcemap fix and two compressor/output fixes in 5.51.3, and in 5.51.4 only "Remove accidentally included source maps".

### Behaviour change

When an input source map is used, the output map now carries original source text only with `includeSources: true`. A caller that relied on the old behaviour must set it. The project source passes no input source map to terser (proven fact 7).

### Reproduction and regression

The disclosure reproduces through the public `minify` and `minify_sync` API with synthetic input. With 5.51.2, an input map holding `sourcesContent` had that text copied into the output map, including the inline data URL, with `includeSources` omitted or `false`. With 5.51.4 it is absent, and `includeSources: true` still embeds it. The mappings strings were identical between the two versions.

`tests/node/terser-sourcemap-boundaries.test.ts` covers both package entry points (ESM and the CommonJS bundle), object and string input maps, the minified code's behaviour and an output-to-input position lookup. Run by explicit path: 14 of 14 pass on 5.51.4. A copy run outside the repository against 5.51.2 failed the 10 opt-out cases and passed the 4 opt-in cases.

### Checks on the new lockfile

- `npm ci` (install scripts disabled by the repository `.npmrc`), `npm run lint`, `npm run typecheck` and `npm run build` passed. These gates are not unit tests.
- Static `npm audit --omit=dev --package-lock-only`: 11 affected nodes before, 10 after (9 moderate, 1 high). Only `terser` left the list.
- Build comparison, farm `.output`: 1,806 files with both lockfiles. Build IDs and some style-chunk names differ between two builds of the same lockfile. After normalising IDs and chunk hashes, 5.51.2 against 5.51.4 differed in the same 12 paths as 5.51.4 against itself. This replaces the byte-for-byte acceptance wording in Slice A, which an unchanged lockfile cannot meet either.
- `packages/connector/dist` file hashes were identical between the two lockfiles.

### Remaining advisories and scope of the proof

- Still reported by the audit: `tar` (high), the nested `readdir-glob` `minimatch`, and the nodes affected through them (`readdir-glob`, `archiver`, `nitropack`, `nuxt` and the `@nuxt/*` builders). Slices B and C are open.
- The reproduction shows the upstream API behaviour. It does not show that this project's build or any deployment disclosed source.
- The artifacts inspected are the local farm `.output` and `packages/connector/dist`. No farm or Connector container image was built or inspected here, and the farm image observations above say nothing about the Connector image.
- No runtime, integration, security, Playwright or e2e suite was run. They remain deferred until project completion.

## Remediation record: nested minimatch (Slice B)

### Change

- `package.json`: one scoped override, `"overrides": { "readdir-glob": { "minimatch": "11.0.10" } }`.
- `package-lock.json`, from `npm install --package-lock-only --ignore-scripts` (npm 11.19.1): only `node_modules/readdir-glob/node_modules/minimatch` changed, 10.2.6 → 11.0.10 (`version`, `resolved`, `integrity`, `dependencies`, `engines`). Its dependencies, `@isaacs/nonrecursive-glob-match@1.1.0` and `brace-expansion@5.1.0`, were already at the root and did not change. The root `minimatch@11.0.9`, `tar`, `nuxt`, `archiver` and `readdir-glob` are unchanged. New lockfile SHA-256: `456a015bac6658fe9f859dcb850a9c10fc2850759c3a770504bc23711a3dfdc7`.
- Registry metadata for 11.0.10: licence BlueOak-1.0.0, `engines.node` `20 || >=22` (10.2.6: `18 || 20 || >=22`), integrity equal to the lockfile's. `LICENSE.md` is byte-identical in 10.2.6 and 11.0.10. The package was not listed in either notices file, so no notice changed.
- The Node floor rises from 18 to 20 for this subtree. The project's `engines` (`^22.22.3 || >=24.22.2 <25`) already excludes both, so the project contract is unchanged. `readdir-glob@3.0.0` still declares `>=18`.

### Compatibility

- `readdir-glob@3.0.0` uses only `new Minimatch(pattern, options)` with `dot`, `noglobstar`, `matchBase` and `nocase`, and `.match(path)`, from both its CommonJS and ESM entries. Both exist in 11.0.10, which ships both builds.
- A one-off script outside the repository compared 10.2.6 and 11.0.10 through those calls: 48 patterns × 16 option sets over 52 paths. 45 patterns matched identically. Three differed: `dir/?(x)`, `dir/sub/*(x)` and `**/*(x)` no longer match directory entries (paths that end in `/`). 11.0.10 matched nothing that 10.2.6 did not.
- This is the documented 11.0 change: an empty last path portion only matches an empty pattern portion ([changelog](https://github.com/isaacs/minimatch/blob/main/changelog.md)). It means the Slice B condition "identical match results" holds for the ordinary patterns, not for extglobs that can match an empty string.
- The only `archiver` consumer found outside `archiver` itself is nitropack's Azure preset, which globs `**/*` with `nodir`. The farm builds with the `node-server` preset. The project source does not import `archiver` or `readdir-glob`.

### Regression

`tests/node/nested-minimatch-boundaries.test.ts` resolves `minimatch` through `archiver` → `readdir-glob`, for the CommonJS and ESM builds. It covers the literal-only cases of `GHSA-c859-jr93-m5j4`, the `**/..` limit of `GHSA-g3hv-75wg-m249` at optimization level 2 (not an option `readdir-glob` sets), and `readdir-glob` pattern, `ignore`, `skip` and escaped-name behaviour on a temporary directory that the test creates and removes.

Run by explicit path: 17 of 17 pass on 11.0.10. Before the override, on 10.2.6, 4 passed (the normal pattern, `ignore` and `skip` cases) and 13 failed.

### Checks on the new lockfile

- `npm ci` (install scripts disabled by the repository `.npmrc`), `npm run lint`, `npm run typecheck` and `npm run build` passed on Node v24.22.3. These gates are not unit tests.
- Static `npm audit --omit=dev --package-lock-only`: 10 affected nodes before (9 moderate, 1 high), 1 after (`tar`, high). The `minimatch`, `readdir-glob`, `archiver`, `nitropack`, `nuxt` and `@nuxt/*` entries left the list.

### Remaining advisories and scope of the proof

- `tar@7.5.23` is still reported (high). Slice C is open and no `tar` or native RTC dependency changed. Not all advisories are resolved.
- The artifacts inspected are the local farm `.output` and `packages/connector/dist`. `.output` holds no `minimatch`, `readdir-glob` or `archiver` directory. The only name matches in it are an `archiver` development dependency line in the `package.json` of `openid-client` and of `oauth4webapi`. In `packages/connector/dist`, the only match is `cli.js`, which embeds the root manifest text, including the new override. No package code was found.
- The `.output` and `dist` contents were not compared byte for byte with a build of the previous lockfile, so the Slice B "`.output` unchanged" condition is not verified.
- No farm or Connector container image was built or inspected. No farm image observation applies to the Connector image.
- The tests show library behaviour. They do not show that any deployment was exploitable. The Azure preset path was not executed.
- Node 22 was not executed. No runtime, integration, security, Playwright or e2e suite was run. They remain deferred until project completion.

## Limits

- Static triage with local evidence only. No candidate version was executed, and no runtime, integration, security, Playwright or e2e test was run. Those are deferred until project completion.
- Advisory field `first_patched_version` is null for most tar records. Fix floors come from the advisory ranges, the registry and the maintainers' commits and changelogs.
- The build-recorded Nitro version (2.13.6) differs from the installed `nitropack` (2.14.0). The cause was not investigated.
- No exploitability is claimed. The classification describes reachability in this repository's build and image only.
- The CI workflows and `infra/` images were not reviewed (see "Not proven").

## Validation

Run at the base commit, after the report was written:

- `npm run lint` (prettier check over the repository, plus the hex-colour lint): passed.
- `npm run typecheck`: passed.
- `npm run build` (connector and farm app): passed.
- `npx prettier --check` on this report with the lockfile's prettier 3.10.1: passed.

These gates are not unit tests. No unit test, Playwright, e2e, Postgres, Go, RTSP or security suite was run, in line with the project's deferral rule.

## Resource ownership and cleanup

Task-owned resources in this unit: the `node_modules` tree in the task worktree, the `apps/farm/.output` build output, and scratch directories with lock-only experiment copies and downloaded advisory and registry responses under the session scratch directory. No containers, services, simulators or pulled images were created. Disposable outputs will be removed after the gates run. Scratch evidence stays in the session scratch directory and is not committed.
