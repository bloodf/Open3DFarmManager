# AI tooling

Product development was resumed by the owner on 2026-11-11. Deployment, publication of the separate local payload, DNS or credential changes, production services and hardware tests still need separate authorization. Follow the existing security, review and resource ownership rules in `AGENTS.md`.

## Repository checks

Until the owner declares the project 100% complete, run only `npm run lint`, `npm run typecheck`, `npm run build`, and tests scoped to changed files: `npx vitest related --run <changed files>` plus any `node --test` files the change touches. Follow the execution policy in the repository's [AGENTS.md](../AGENTS.md).

The command descriptions below document what the scripts do; they do not authorize running suites currently prohibited by `AGENTS.md`. The `unit` mode can invoke prohibited suites, including Go tests, and must not be used to bypass the changed-file test scope.

Whole-unit runs, `npm run check:all`, browser, Playwright, journey, and e2e suites, Postgres, Go, RTSP, and final acceptance remain deferred until the owner declares the project 100% complete. They are deferred, not waived. The existing `unit` and `final` wrapper descriptions below remain available for reference only; they do not authorize any suite prohibited by `AGENTS.md` or expand the current execution policy.

Both modes run every step even after a failure, list the failed steps last and exit 1. Each run uses its own `TMPDIR` under `${XDG_CACHE_HOME:-$HOME/.cache}/openfarm-checks/`, removed on exit, and Vitest is capped with `--maxWorkers=50%`.

- `sh scripts/checks.sh unit [base]` checks only the committed changes in `base..HEAD` (`base` defaults to `$ORQ_BASE_SHA`, then `origin/main`): Prettier, the hex colour lint, typecheck, related Vitest tests, matching `tests/node` files and the Go tests, each only when relevant. Node tests are matched by direct imports, so commit first and do not treat this mode as the final gate.
- `sh scripts/checks.sh final` runs lint, typecheck, the full Vitest and Node suites, the Go and RTSP tests, the build and the default Playwright suite with two workers (also the local default in `playwright.config.ts`). It does not include `test:postgres:security` or `scripts/test-local-ci-regression.mjs`; `npm run check:all` does.

`sh scripts/checks.sh plan unit [base]` or `plan final` prints the commands without running them.

## Docker test runs

`node scripts/docker-base-image.mjs [--node-image <ref>]` builds `openfarm-test-base:<hash12>` (hash of `package-lock.json`, the Node image reference, `infra/test-base/Dockerfile` and `.npmrc`) only when it is missing, and prints the tag. `npm ci` runs only in that build (`infra/test-base/Dockerfile`), which needs the npm registry; runners call it themselves, copy its `node_modules` into their workspace and install nothing per run. `--prune` removes `openfarm-test-base:*` images older than seven days whose tag is not current, and touches no other repository. A change to any of those four inputs changes the tag, so the next run builds a new image.

Runners keep writable paths under `${XDG_CACHE_HOME:-$HOME/.cache}/openfarm-docker/<run-id>` or tmpfs, use `--rm`, and remove the run directory afterwards, also on SIGINT/SIGTERM once any in-flight `docker create` has returned (`scripts/docker-run-lib.mjs`). Evidence is copied to the existing evidence directory first. `scripts/test-docker-check-*.mjs` still build `infra/check/Dockerfile`, because that image is what they test.

## CodeGraph

The standalone CLI is pinned by `.codegraph-version`; it is not an application dependency. The reviewed 1.6.2 bundle can be installed on macOS or Linux by downloading and inspecting the installer at `https://raw.githubusercontent.com/colbymchenry/codegraph/f72c9d2efb14454ff4f9fd7b8460abd82f19a287/install.sh`, then running `CODEGRAPH_VERSION=v1.6.2 sh <downloaded-file>`. It requires `curl` and `tar`. Do not upgrade during feature work.

From the repository root:

```sh
sh scripts/codegraph.sh init --yes
sh scripts/codegraph.sh sync
sh scripts/codegraph.sh status --json
sh scripts/codegraph.sh query '<known symbol>' --limit 5 --json
sh scripts/codegraph.sh explore --max-files 3 '<narrow question or symbol names>'
```

Use the graph before broad source reads. Start with one to three files; use bounded text search for exact text, unsupported syntax or missing results. Verify relevant source and behavior independently. The graph does not prove runtime behavior or complete dynamic calls.

Each worktree needs its own index. The tracked `.codegraph/.gitignore` excludes local databases, logs, sockets and daemon state. Never copy indexes between worktrees or commit generated data. The MCP service watches changes only while active; the CLI route requires `sync` after checkout or edits. Re-run `index` after changing CodeGraph include, exclude or extension rules. Check `status --json` for completion and pending changes. Release 1.6.2 does not support `--strict`.

CodeGraph can install MCP configuration for Codex, Cursor and Antigravity through its CLI, but that changes user configuration and belongs to workstation setup, not this repository. Keep its default single `codegraph_explore` tool. Use the bounded CLI commands when MCP is unavailable, including for Grok or MiniMax.

## Other tools and routing

- RTK: follow `~/.codex/RTK.md`. With native hooks, run commands normally; without hooks, use supported `rtk` commands. Use `rtk bypass` only for unusable condensed output. Do not compress twice.
- Caveman and Ponytail: use native skills when available. Otherwise apply their principles manually: concise complete sentences, inspect callers, reuse existing code, and make the smallest complete verified change. Do not weaken safety, accessibility or tests.
- TokenEconomizer: use its repository learning, tool pruning and loop guidance only in supported harnesses. It is not a generic output compressor. Its suggestions never override user policy or required tools. Where unavailable, follow the same policy manually.
- Antigravity routes use Google models only. Argon remains parked while quota-exhausted. The central coordinator owns routing and capacity reservations; use only actual exposed authorized provider/model IDs, skip unavailable or exhausted routes, and do not invent quota or retry blindly. MiniMax M3.1 Flash requires the exact runtime-validated ID `m:minimax:MiniMax-M3.1-Flash:v:thinking`. The empty variant advertised by T3 fails with `Invalid model reasoning` because the runtime requires `FORCED_ON`; do not select a nonthinking variant. Keep mechanical tasks bounded and reserve frontier models for judgment and independent risky review. Unknown quota remains unknown.

No local token or cost savings have been measured. Limit graph output rather than assuming it reduces context.

## TypeScript compatibility

The root typecheck uses the TypeScript 7 native compiler through `typescript7`. The root and farm workspace pin TypeScript 6.0.3 for `vue-tsc`, which requires the JavaScript compiler API. Both use the same `vue-tsc` version so npm hoists the checker alongside its compatible TypeScript until it supports TypeScript 7. The route authorization test uses the `typescript-ast` alias for the TypeScript 7 snapshot and AST APIs.
