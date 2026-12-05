# AI tooling

The repository uses npm workspaces with `package-lock.json`, Nuxt 4 and TypeScript. This document records navigation and validation policy; it does not authorize installs, indexing, services or checks outside the rules below. Follow [`AGENTS.md`](../AGENTS.md) for the complete development, resource and safety policy.

## Source navigation

Use Gortex for bounded symbol navigation when the current repository view is available. The verified CLI is `~/.local/bin/gortex`; for example:

```sh
gortex query symbol <known-symbol> --index <primary> --limit 5 --format json
gortex call read_file --json <bounded-args>
```

Use the native MCP equivalent when exposed. Do not index, install embeddings, enable inference, LSP or hooks, or start a service for documentation work. A linked worktree may need an existing view; do not reconcile or create an index without the project's resource checks and serial admission. If Gortex is unavailable or incomplete, use the existing index or bounded `rg` searches and state the gap. Do not claim token savings without measurement.

Preserve existing RTK hooks and security/review gates. With native hooks, run commands normally; without them, use supported `rtk` commands. Use `rtk bypass` only when condensed output is unusable, and do not compress twice. Do not install repository tools or alter workstation configuration as part of a feature task.

## Checks and publication

Until the owner declares the project 100% complete, publish only after these separate gates pass on the exact candidate:

- `npm run lint`
- `npm run typecheck`
- `npm run build`

They are separate checks, not unit tests. Unit tests are selected per changed file and run only by explicit path, for example `npx vitest run tests/unit/example.test.ts` or `node --test tests/node/example.test.mjs`. Confirm the runner reports only those files. Never use `npx vitest related`, whole directories, broad name filters, `npm run test`, `npm run test:node` or `npm run check:all`.

Playwright, journey and e2e suites, Postgres, Go, RTSP, security integration and final acceptance remain deferred until the owner declares completion. Final acceptance is deferred, not waived; its gates remain separate and must be reported. Automated tests use simulators only and never command physical printers.

Scripts may describe broader commands, but descriptions are not permission to run them. Builds, container checks and simulator runs require the disk, worktree and resource ownership checks in `AGENTS.md` first. Remove only verified task-owned outputs at task completion.

## Licensing and publication

The project is AGPL-3.0-or-later. Retain the previous MIT notice and all required third-party notices. Review the immutable publication diff for private material, secrets and license obligations. The existing local payload still requires its separate publication authorization. Do not deploy, change DNS or credentials, start production services or test hardware without separate authorization.
