# Source-port evidence inventory

## Snapshot and limits

This inventory describes the immutable checkout snapshot `583e1c33078d94a27f2de974c037273d3b880e0c` (2026-12-04). It is a source inventory, not a claim that this commit is merged to `main`, passes release gates, or is hardware-qualified. The preserved branch named `origin/orq/tpi2bm/roadmap-current-a3-l2` was not available as a Git ref in this checkout, so no commits from it were assumed or merged.

The current tracker records #1176 (stale implementation queue/tooling) and #1178 (source-port evidence) as open. Closing either issue would not establish implementation or qualification. This document distinguishes evidence types explicitly:

- **Implementation port:** repository code identifies a source implementation and has an OpenFarm implementation.
- **Reference-only:** source informs an original implementation or fixture, but no source code port is claimed.
- **Literal parity evidence:** pinned source hashes, fixtures or tests compare known values. This is bounded evidence, not whole-program equivalence.
- **Hardware qualification:** requires evidence from the target hardware. No source port or synthetic test supplies it.

## Confirmed implementation ports

| Area | OpenFarm implementation | Provenance and evidence | Limits |
| --- | --- | --- | --- |
| Embedder geometry | `packages/shared/src/orca-embedder/embedder-hexagon.ts` and `embedder-cylinder.ts` | `third_party/orca-ports/embedder-hexagon/README.md` and `embedder-cylinder/README.md` identify `bloodf/embedder` `cd06ce1b4120f8e991b632108892edbef760eaee`, `src/embedder/geometry.py`. Exact focused tests: `tests/unit/orca-ports/embedder-hexagon.test.ts` and `embedder-cylinder.test.ts`. | Geometry/unit fixtures do not qualify a physical printer, slicing workflow or complete embedder UI. GPL-3.0-only obligations and notices apply; see `THIRD_PARTY_NOTICES.md`. |
| Spooler history entry | `packages/shared/src/orca-spooler/history-entry.ts` | `third_party/orca-ports/history-entry/README.md` identifies `bloodf/spooler` `084e3da36b57d3cbe24fe173d6a4cb448cba7030`, `plugin/spooler/stats.py` `_hist_entry`. Focused test: `tests/unit/orca-ports/history-entry.test.ts`. | A parser/format port is not a full history integration or live Spoolman qualification. |
| Spooler waste parsing | `packages/shared/src/orca-spooler/spooler-waste.ts` | `third_party/orca-ports/spooler-waste/README.md` lists source functions and the pinned spooler revision. Focused test: `tests/unit/orca-ports/spooler-waste.test.ts`. | Uses bounded ZIP/XML parsing boundaries; synthetic fixtures are not captured-device evidence. |
| Calibration offers | `packages/shared/src/orca-spooler/spooler-calibration-offers.ts` | `third_party/orca-ports/spooler-calibration-offers/README.md` identifies the source revision and functions; `source-sha256.json` records hashes of reviewed source files. Focused test: `tests/unit/orca-ports/spooler-calibration-offers.test.ts`. | The port is constrained to the documented API and UI representation. Its tests do not establish a live plugin interaction. |
| Spoolman RFID matching | `packages/shared/src/orca-spooler/spooler-rfid-offers.ts`, with Connector-side inventory resolution in `packages/connector/src/spoolman/` | `third_party/orca-ports/orca-spoolman-rfid/README.md` and `source-sha256.json` record the pinned source, reviewed files and hashes. Focused test: `tests/unit/orca-ports/spooler-rfid-offers.test.ts`; related resolver evidence is in `packages/connector/test/`. | Tests use synthetic source-derived values. Printer-adapter RFID ingestion and hardware captures are not established by this port. |
| U1 G-code process plan | `packages/shared/src/orca-u1/u1-gcode-process-plan.ts` | `third_party/orca-ports/u1-gcode-process-plan/PROVENANCE.md` and `source-fixtures.json` record provenance and fixtures. Focused test: `tests/unit/orca-ports/u1-gcode-process-plan.test.ts`. | Fixture parity covers recorded cases only; actual U1 firmware behavior remains unqualified. |
| U1 usage acknowledgement | `packages/shared/src/orca-u1/u1-usage-ack.ts` | `third_party/orca-ports/u1-usage-ack/source-sha256.json` records source hashes. Focused test: `tests/unit/orca-ports/u1-usage-ack.test.ts`. | Acknowledgement parsing does not prove device reporting or real-printer behavior. |

These examples are a traceable sample, not an exhaustive enumeration of every port. The `packages/shared/src/orca-embedder/`, `orca-spooler/`, `orca-kobra/` and `orca-u1/` modules have corresponding focused tests under `tests/unit/orca-ports/`; additional port provenance and licensing are recorded beside entries in `third_party/orca-ports/` and in `THIRD_PARTY_NOTICES.md`.

## Reference-only and derived material

The Anycubic slot mapping in `packages/connector/src/anycubic/ace.ts` is described in `THIRD_PARTY_NOTICES.md` as an original implementation informed by report shapes and rules from pinned KobraControl and Spooler sources; that entry expressly says it is not a source copy/port. Do not count it as a port. Other third-party trees can contain upstream source, fixtures, hashes or notices for review without those artifacts proving that all corresponding product behavior is ported. Use each module header and the local port README/provenance record to classify it; a directory name alone is not evidence.

Some ports preserve literal source-derived values through hashes or fixtures. These records establish provenance for the listed inputs and cases only. They do not establish byte-for-byte parity across all behavior, complete feature wiring, broader licensing clearance, performance gains or compatibility with every upstream revision. No token or cost savings are claimed because none have been measured.

## Current gaps

- Phase 0 remains incomplete. The [implementation queue](../IMPLEMENTATION-QUEUE.md), [Phase 0 ledger](../PHASE-0.md) and named checkpoints remain the acceptance record for simulator, camera, outage/recovery and combined candidate evidence.
- A source module and its exact unit test do not prove that every user-facing page or printer adapter is wired to it. UI and integration wiring must be checked at the call sites and accepted with the relevant scoped evidence.
- Synthetic fixtures and loopback simulators do not qualify physical printers. No hardware qualification is recorded here.
- Postgres, Go, RTSP, security integration, browser/e2e and final acceptance remain deferred under `AGENTS.md` until the owner declares project completion. They are deferred, not waived.
- The project remains AGPL-3.0-or-later and retains the previous MIT notice and required third-party license/notice files. Port-specific license and notice obligations remain applicable.
