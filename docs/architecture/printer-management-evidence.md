# Printer and farm management evidence audit

Tracking issue: [#992](https://github.com/bloodf/Open3DFarmManager/issues/992).
Status: audit of repository evidence. No hardware was contacted, no simulator
was run for this document, and no write path was unlocked.

Inspected: worktree base `3e783c6b`, which contains two commits that are not
on `main` (`8dfc7666`). Those commits change five `packages/connector/src/kobra-x/`
files (`14b8b32a`, ignoring job fields of unknown Kobra X print actions). This
audit did not evaluate that difference line by line. Re-check the Kobra X rows
after the branch is rebased or merged.

## 1. How to read the tables

Each cell has exactly one evidence level. The level describes the strongest
claim the repository supports for that capability, and nothing above it.

| Level               | Meaning                                                                                                                                                | What it does not mean                                |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------- |
| `hardware`          | A dated read-only report in [docs/hardware-reports](../hardware-reports/README.md) matches this printer, model and firmware and proves the capability. | Acceptance of the owner's hardware checklist.        |
| `reference-matched` | Code follows a pinned upstream source or capture. Not run against a physical printer.                                                                  | Certification, or that the printer behaves the same. |
| `simulator`         | Exercised against an OpenFarm loopback simulator (`packages/sim-tools`, `infra/sim`) or fixtures in tests.                                             | Hardware behaviour.                                  |
| `code`              | Implemented in Connector or farm source. No simulator journey and no catalog grade supports it.                                                        | That it works on any printer.                        |
| `documented`        | Stated in a document or an owner note. No dated report, and no code path checked here.                                                                 | Repository-verified behaviour.                       |
| `missing`           | No repository support, or the Connector refuses it by design.                                                                                          | That the printer lacks the feature.                  |

Where a cell says "gated", the code exists but the write is refused until a
qualification entry lists the exact model and firmware. Every such list ships
empty, except where a hardware row below says otherwise.

Catalog grades in `apps/farm/app/utils/compatibility/` use the words
`hardware`, `reference-matched`, `documented`, `simulated` and `unknown`. They
map here as `hardware`, `reference-matched`, `documented`, `simulator` and
`missing` or `code`. The catalog does not grant authority. Labels never enable
commands ([klipper.md](../compatibility/klipper.md)).

Product strings shown in the farm UI are pt-BR. Terms follow
[the UI glossary](../UI-GLOSSARY.md): Connector, impressora, farm, trabalho,
biblioteca.

## 2. Adapter families

Paths are relative to `packages/connector/src/` unless they start with
`apps/` or `docs/`.

### 2.1 Klipper / Moonraker (`moonraker/`)

| Capability    | Level                                                                                     | Support                                                                                                                | Gap                                                                                                                                  |
| ------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Status        | `hardware`: Sovol SV06 (2026-11-21, 2026-11-23) and Snapmaker U1 (2026-11-21, 2026-11-23) | `moonraker/subscription.ts`, `parse.ts`, `normalize.ts`; reports in `docs/hardware-reports/`                           | Four telemetry fields on each reported printer. Other Klipper models are `simulator` or `code` only.                                 |
| Detail        | `simulator`                                                                               | `moonraker/detail-stream.ts`, `detail-normalize.ts`                                                                    | No hardware detail report. Detail beyond the four status fields is not hardware-checked.                                             |
| Commands      | `simulator`                                                                               | `moonraker/control-*.ts`, `pause-driver.ts`, `klipper-command.ts`; grades in [klipper.md](../compatibility/klipper.md) | Pause, resume and cancel are `simulated`. U1 heater, motion and console controls are `simulated` until observed on hardware.         |
| File transfer | `code`                                                                                    | `moonraker/upload.ts` (upload). Listing: `moonraker/files.ts`, `hardware` on SV06 (18 entries) and U1 (16)             | Upload is not hardware-proven. Upload compatibility audit is open as [#995](https://github.com/bloodf/Open3DFarmManager/issues/995). |
| Camera        | `hardware`: one JPEG snapshot, Snapmaker U1, 2026-11-23                                   | `moonraker/snapshot.ts`, `control-webcams.ts`                                                                          | One printer and one snapshot. No stream. SV06 exposes no webcam. The second U1 source returned 404.                                  |

### 2.2 Bambu Lab (`bambu/`)

| Capability    | Level       | Support                                                              | Gap                                                                                                                                                          |
| ------------- | ----------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Status        | `simulator` | `bambu/report.ts`, `runtime.ts`, `bambu-collection` tests            | No hardware report for any Bambu model. Catalog telemetry is `simulated`.                                                                                    |
| Detail        | `simulator` | `bambu/printer-detail.ts`, `ams.ts`, `filament.ts`                   | AMS and filament detail are not hardware-checked.                                                                                                            |
| Commands      | `simulator` | `bambu/commands.ts`, `control-driver.ts`, `control-authorization.ts` | Catalog pause, resume and cancel are `simulated`. Authorization and Bambu Connect are `documented` only ([bambu.md](../compatibility/bambu.md) is research). |
| File transfer | `simulator` | `bambu/ftps.ts`, `ftps-ops.ts`, `files.ts`, `bambu-ftps-upload` test | Catalog files `simulated`. No FTPS run against a printer.                                                                                                    |
| Camera        | `code`      | `bambu/camera.ts`, `camera-media.ts`, `rtsps-bridge.ts`              | Catalog camera `unknown`. No simulator grade and no hardware.                                                                                                |

### 2.3 Anycubic Kobra 3, LAN mode (`anycubic/`, model id 20024)

| Capability    | Level       | Support                                                                 | Gap                                                                                                                                                                         |
| ------------- | ----------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status        | `simulator` | `anycubic/report.ts`, `lan-telemetry` and `anycubic-discovery` tests    | Catalog telemetry `simulated`. The 2026-11-23 Kobra X MQTT run failed TLS and is not evidence for Kobra 3.                                                                  |
| Detail        | `code`      | `anycubic/printer-detail.ts`, `filament.ts`                             | No simulator grade for detail.                                                                                                                                              |
| Commands      | `simulator` | `anycubic/commands.ts`, `lan-control-driver.ts`, `control-transport.ts` | Pause, resume and cancel `simulated`. The broker pin and client-certificate order were fixed under [#969](https://github.com/bloodf/Open3DFarmManager/issues/969) (closed). |
| File transfer | `simulator` | `anycubic/files.ts`, `anycubic-20024-files` test                        | Catalog files `simulated`. Other Anycubic LAN models are not recognized by the driver.                                                                                      |
| Camera        | `code`      | `anycubic/camera.ts`, `camera-media.ts`                                 | Catalog camera `unknown`.                                                                                                                                                   |

### 2.4 Anycubic Kobra X, direct native LAN (`kobra-x/`)

Direct Anycubic MQTT and the printer's HTTP endpoints only. The `kobralink`
bridge is never used for Kobra X evidence (see section 2.5). Verified
behaviour is for firmware 2.0.2.8 only
([kobra-x-lan.md](../compatibility/kobra-x-lan.md#verified-and-unverified)).

| Capability    | Level                                                                                                         | Support                                                                                                                                                                           | Gap                                                                                                                                                                                                                                                                  |
| ------------- | ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status        | `hardware`: state, nozzle and bed temperatures, fans, ACE slots (2026-11-21 native; 2026-11-23 pinned retest) | `kobra-x/status.ts`, `state-evidence.ts`, `docs/hardware-reports/2026-11-21-anycubic-kobra-x-native.json`, `docs/hardware-reports/2026-11-23-anycubic-kobra-x-native-pinned.json` | Firmware 2.0.2.8 only. The 2026-11-23 MQTT run failed TLS (`CERT_HAS_EXPIRED`) before subscription and is not evidence of status.                                                                                                                                    |
| Detail        | `hardware` for ACE slots and temperatures; `missing` for print assist                                         | `kobra-x/ace.ts`, `printer-detail.ts`                                                                                                                                             | "Print Assist and printer details" are unverified in [kobra-x-lan.md](../compatibility/kobra-x-lan.md#print-assist-and-printer-details-not-verified).                                                                                                                |
| Commands      | `simulator` for pause, resume and stop; `documented` for light, home, jog and heating                         | `kobra-x/control-driver.ts`, `gate.ts`, `actions.ts`, `control-support.ts`; `pause-dispatch-driver-integration` test                                                              | No hardware capture of pause, resume or stop. Kobra X pause is `simulated` in the catalog. Light, home, jog and heating were observed by the source owner and have no dated report in the repository.                                                                |
| File transfer | `code` (upload and print start are in the code path, not qualified)                                           | `kobra-x/files.ts`: `upload` posts to `/gcode_upload`; `print-start`; `gate.ts` returns no refusal for `upload`                                                                   | The multipart field name and the source of the `s` token are unverified. Credential recovery does not enable native uploads. The gate does not refuse `upload`; this audit did not trace whether a signed command can reach it. Treat as an open gap, see section 5. |
| Camera        | `code`                                                                                                        | `kobra-x/camera.ts`, `kobra-x-capture-flv` test; FLV source with `helper` hash                                                                                                    | The 2026-11-21 report shows the camera URL reachable but not wired to the media session. Capture-gated firmware: the Connector leaves the camera disabled because a stop cannot be scoped to one capture.                                                            |

### 2.5 Kobralink bridge (`kobralink/`)

Not assessed in this audit as a printer family. The Kobra X path never uses it,
per the decisions for #992. Its tests and contracts remain in
`docs/compatibility/kobralink-*.json`. Do not cite any Kobralink result as
Kobra X evidence.

### 2.6 Creality (`creality/`, WebSocket)

| Capability    | Level       | Support                                                                         | Gap                                                   |
| ------------- | ----------- | ------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Status        | `simulator` | `creality/control-driver.ts`, `creality-telemetry` and `creality-collect` tests | No hardware report. Catalog telemetry `simulated`.    |
| Detail        | `simulator` | `creality/printer-detail.ts`, `creality-fan-merge` test                         | Not hardware-checked.                                 |
| Commands      | `simulator` | `creality/commands.ts`, `creality-commands` test                                | Catalog pause, resume and cancel `simulated`.         |
| File transfer | `simulator` | `creality/files.ts`, `creality-files` and `creality-file-journeys` tests        | Catalog files `simulated`. K3 files are `documented`. |
| Camera        | `code`      | `creality/camera.ts`, `camera-webrtc.ts`                                        | Catalog camera `unknown`.                             |

### 2.7 Elegoo SDCP (`sdcp/`: Saturn, Mars and Centauri)

Evidence is documentary and simulator-based
([elegoo.md](../fullfarmmanager/evidence/elegoo.md)). Its own start qualification
needs a supervised run on idle hardware before any pair is added.

| Capability    | Level       | Support                                       | Gap                                                                                                                |
| ------------- | ----------- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Status        | `simulator` | `sdcp/monitor.ts`, `sdcp-status` test         | No hardware run.                                                                                                   |
| Detail        | `simulator` | `sdcp/detail.ts`                              | Not hardware-checked.                                                                                              |
| Commands      | `simulator` | `sdcp/control-driver.ts`, `sdcp-control` test | Start is gated behind the start qualification. Pause, resume and cancel are reference-backed but not hardware-run. |
| File transfer | `simulator` | `sdcp/files.ts`, `sdcp-upload` test           | The upload does not start a print. No printer upload run.                                                          |
| Camera        | `simulator` | `sdcp/video.ts`, `sdcp-media` test            | The camera path only relays an `rtsp://` address; enabling the stream is a separate signed write (see elegoo.md).  |

### 2.8 Anycubic Photon resin, P1 Max (`anycubic-resin/`)

Every row stays unqualified. The runtime refuses every model except the P1 Max
before a session can start ([anycubic-resin.md](../fullfarmmanager/evidence/anycubic-resin.md)).

| Capability    | Level        | Support                                                                         | Gap                                                                                                   |
| ------------- | ------------ | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Status        | `code`       | `anycubic-resin/session.ts`, `status.ts`, `anycubic-resin-session` test         | No model-specific simulator journey for status, loss or recovery.                                     |
| Detail        | `code`       | `anycubic-resin/reports.ts`                                                     | No simulator journey.                                                                                 |
| Commands      | `code`       | `anycubic-resin/control-driver.ts`, `qualification.ts`                          | No write is offered on any printer. Stop and start stay refused until a model-specific record exists. |
| File transfer | `documented` | Start from USB: request fields come from library source, not a captured request | The USB start has no captured request and no simulator journey.                                       |
| Camera        | `code`       | `anycubic-resin/camera.ts`; HTTP-FLV endpoint from the P1 notes                 | Camera start needs a reported camera; no hardware check.                                              |

### 2.9 HALOT resin (`halot/`)

Every catalog row stays unqualified ([halot.md](../fullfarmmanager/evidence/halot.md)).

| Capability    | Level       | Support                                                                                       | Gap                                                                                                                                                                                                                                                                    |
| ------------- | ----------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Status        | `simulator` | `halot/status.ts`, `session.ts`, `collection.ts`, `packages/sim-tools/src/halot-simulator.ts` | No temperatures, resin level or camera in the reply.                                                                                                                                                                                                                   |
| Detail        | `missing`   | None beyond status                                                                            | No temperatures or resin level on the wire.                                                                                                                                                                                                                            |
| Commands      | `simulator` | `halot/control-driver.ts`, `qualification.ts`; `HALOT_QUALIFIED_WRITES` is empty              | Pause, resume and cancel are guarded and refused. The simulator covers the pause toggle and stop. Prerequisites: [#967](https://github.com/bloodf/Open3DFarmManager/issues/967) (open). Guards: [#974](https://github.com/bloodf/Open3DFarmManager/pull/974) (merged). |
| File transfer | `missing`   | None                                                                                          | Upload and start have no entry kind; they are not implemented.                                                                                                                                                                                                         |
| Camera        | `missing`   | None                                                                                          | The camera address in the protocol note is not used.                                                                                                                                                                                                                   |

### 2.10 Phrozen resin (`phrozen/`)

`PHROZEN_QUALIFIED_WRITES` (`phrozen/qualification.ts`) ships empty, so every
write is refused. Evidence: [phrozen.md](../fullfarmmanager/evidence/phrozen.md).

| Capability    | Level       | Support                                                                                      | Gap                                                                                                    |
| ------------- | ----------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Status        | `simulator` | `phrozen/collection.ts`, `phrozen/session.ts`, `packages/sim-tools/src/phrozen-simulator.ts` | No hardware run. Firmware V138 and V153 are source-backed.                                             |
| Detail        | `simulator` | `phrozen/resin-usage.ts`                                                                     | Not hardware-checked.                                                                                  |
| Commands      | `simulator` | `phrozen/control-driver.ts`, `operations.ts`; qualification list empty                       | Refused until an exact pair is qualified on hardware. A test-only qualification exercises the journey. |
| File transfer | `simulator` | `phrozen/upload.ts` (`.ctb` and `.prz` only; Cmd 258)                                        | The journey uses a test-only qualification. No upload run on hardware.                                 |
| Camera        | `code`      | `phrozen/collection.ts` (read); enabling video is Cmd 386                                    | Enabling the stream is not a signed command yet. A camera session admission does not authorize it.     |

### 2.11 Flashforge (`flashforge/`)

`FLASHFORGE_QUALIFIED_WRITES` (`flashforge/qualification.ts`) is empty. A signed
command is refused as `unsupported-action`
([flashforge.md](../fullfarmmanager/evidence/flashforge.md)).

| Capability    | Level       | Support                                                                    | Gap                                                                                      |
| ------------- | ----------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Status        | `simulator` | `flashforge/collection.ts`, `flashforge-collection` test                   | Identity and detail on the simulator. No hardware report.                                |
| Detail        | `simulator` | `flashforge/collection.ts`                                                 | Not hardware-checked.                                                                    |
| Commands      | `simulator` | `flashforge/control-driver.ts`, `openFixedFlashforgeControl`               | Refused until a pair is listed with a supervised hardware run recorded in flashforge.md. |
| File transfer | `simulator` | `flashforge/index.ts`; flat file listing                                   | Upload and start are gated. No printer run.                                              |
| Camera        | `simulator` | `flashforge/collection.ts` (MJPEG read); activation sends `streamCtrl_cmd` | Camera off during a print is refused (#956). Not hardware-checked.                       |

### 2.12 Formlabs (`formlabs/`)

Evidence is simulator only ([formlabs.md](../fullfarmmanager/evidence/formlabs.md)).

| Capability    | Level       | Support                                                                               | Gap                                                                                        |
| ------------- | ----------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Status        | `simulator` | `formlabs/index.ts`, `formlabs-status` test                                           | Form 4 and Form 4L shapes only; no hardware.                                               |
| Detail        | `code`      | `formlabs/operations.ts`                                                              | Not simulator-graded.                                                                      |
| Commands      | `missing`   | The Connector refuses `command()` with `unsupported`                                  | Start-with-upload exists in the adapter only.                                              |
| File transfer | `code`      | Adapter upload (`POST /v1/scene/print/` with `print_now`) in `formlabs/operations.ts` | Not reachable through the Connector. Firmware upload is refused (`unsupported-operation`). |
| Camera        | `missing`   | None                                                                                  | No printer camera route.                                                                   |

### 2.13 PrusaLink (`prusa/`)

Every Connector command is read-only for PrusaLink assignments
([prusa.md](../fullfarmmanager/evidence/prusa.md)).

| Capability    | Level       | Support                                                                  | Gap                                                                                                                     |
| ------------- | ----------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| Status        | `simulator` | `prusa/index.ts`, `prusa-runtime` test, `startPrusaLinkPrinterSimulator` | Not hardware-checked. Buddy and Pi shapes are source-backed.                                                            |
| Detail        | `simulator` | `prusa/models.ts`, `prusa-models` test                                   | The configured identity reflects the printer's setting, not a hardware check.                                           |
| Commands      | `missing`   | Connector refuses signed commands; no `control-driver.ts`                | Waiting for hardware evidence and owner approval ([DRIVER-REGISTRATION.md](../fullfarmmanager/DRIVER-REGISTRATION.md)). |
| File transfer | `code`      | Adapter `PUT` under `/api/v1/files/usb/` in `prusa/index.ts`             | Not reachable through the Connector; no printer run.                                                                    |
| Camera        | `simulator` | `prusa/index.ts` for the Pi snapshot path                                | Buddy has no camera route. Pi behaviour is simulated only.                                                              |

### 2.14 Qidi (`qidi/`)

Every model remains unqualified ([qidi.md](../fullfarmmanager/evidence/qidi.md)).

| Capability    | Level       | Support                                                     | Gap                                                                                                        |
| ------------- | ----------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Status        | `simulator` | `qidi/index.ts`, `qidi/readings.ts`, `qidi-collection` test | Plus4 and Q2 Box slots are refused ([qidi.md](../fullfarmmanager/evidence/qidi.md#refused-or-unreported)). |
| Detail        | `simulator` | `qidi/profiles.ts`, `qidi-variants` test                    | Not hardware-checked.                                                                                      |
| Commands      | `missing`   | No `control-driver.ts` in `qidi/`                           | No Connector command surface.                                                                              |
| File transfer | `simulator` | `qidi/index.ts`: API-key G-code upload                      | Not hardware-checked.                                                                                      |
| Camera        | `simulator` | `qidi/index.ts`: configured same-origin JPEG snapshot       | Not hardware-checked.                                                                                      |

## 3. Farm management

These areas are farm-server code under `apps/farm/server/`. Levels here reflect
what the current code shows. Earlier checkpoint documents are pointers only and
are not evidence for current `main`.

| Area                               | Current support (paths)                                                                                                                                                                                                                                                                                                                                                                 | Level                                                                                                                       | Gaps and links                                                                                                                                                                                                                                                                                                             |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Members and roles                  | Roles `owner`, `admin`, `operator`, `viewer` (`services/members.ts:3`); `services/members-http.ts`; `api/farms/[farmId]/members/index.get.ts`, `[accountId]/role.post.ts`, `[accountId]/remove.post.ts`, `[accountId]/reset-link.post.ts`; `api/farms/[farmId]/invites.post.ts`                                                                                                         | `code` (100 test files name members; a name match, not coverage)                                                            | Last-owner protection is in `MembersError`. Viewer and operator restrictions were exercised in [PRINTER-ASSIGNMENT-HTTP-ACCEPTANCE.md](../PRINTER-ASSIGNMENT-HTTP-ACCEPTANCE.md), a past local run not repeated here. Library edit role checks are open as [#993](https://github.com/bloodf/Open3DFarmManager/issues/993). |
| Sign-in                            | Password: `api/auth/login.post.ts`, `register.post.ts`, `bootstrap.post.ts`, `password.post.ts`, `password-reset-*.ts`, `logout.post.ts`, `me.get.ts`, `sessions/revoke.post.ts`. Google: `api/auth/google/*`, `utils/identity-google.ts`. OIDC: `api/auth/oidc/*`. Providers and rules: `services/sign-in-providers.ts`, `services/sign-in-rules.ts`, `api/admin/sign-in-providers/*`. | `code` (38 test files name sign-in; a name match, not coverage)                                                             | The login checkpoint ([INDEPENDENT-LOGIN-CHECKPOINT.md](../INDEPENDENT-LOGIN-CHECKPOINT.md)) predates the current Google and OIDC surface. Current behaviour is not claimed here.                                                                                                                                          |
| Connectors (pairing and inventory) | `api/connector-pairing/{capability.get, start.post, challenge.post, claim.post, proof.post, approve.post}.ts`; `services/connector-pairing.ts`, `connector-proof.ts`, `enrolled-connector-proof.ts`, `connector-inventory.ts`; `api/farms/[farmId]/connectors.get.ts`, `connectors/[agentId]`. Connector side: `packages/connector/src/provisioning/`, `identity/`, `auth/`             | `code` (20 test files name pairing; a name match, not coverage)                                                             | Proof checkpoint: [PAIRING-PROOF-CHECKPOINT.md](../PAIRING-PROOF-CHECKPOINT.md) covers proof only, not enrollment approval. Inventory is read-only ([CONNECTOR-INVENTORY-CHECKPOINT.md](../CONNECTOR-INVENTORY-CHECKPOINT.md)).                                                                                            |
| Printer assignment                 | `api/farms/[farmId]/printers.post.ts`, `printers/[assignmentId]`; `services/printer-assignments.ts`; `utils/printer-assignments/role-policy.ts`, `runtime.ts`; Connector `control/printer-binding.ts`                                                                                                                                                                                   | `simulator` (prior run)                                                                                                     | Owner or admin registers a printer key to an approved Connector. Database role trust: direct SQL can bypass checks ([PRINTER-OWNERSHIP-CHECKPOINT.md](../PRINTER-OWNERSHIP-CHECKPOINT.md)). Limits: 128 UTF-16 code units.                                                                                                 |
| Network                            | `api/farms/[farmId]/network.get.ts`; `services/farm-network.ts`; `utils/network-projection.ts` (Connector `rtcScope`: `loopback`, `lan` or `disabled`)                                                                                                                                                                                                                                  | `code` (3 test files; real-RTC run in [RTC-FARM-ACCEPTANCE-CHECKPOINT.md](../RTC-FARM-ACCEPTANCE-CHECKPOINT.md), prior run) | No hardware LAN run. Browser-to-Connector WebRTC only; no TURN or HTTP command fallback (AGENTS.md).                                                                                                                                                                                                                       |

## 4. Existing findings and PRs (checked on current GitHub state)

The issue body of #992 listed some items as open. On the state checked for
this audit, several have changed:

| Item                                                                                                                                                                                           | State now           | Relevance                                                                                                                                                            |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [#967](https://github.com/bloodf/Open3DFarmManager/issues/967) HALOT prerequisites                                                                                                             | open                | Gate for any HALOT write. Section 2.9.                                                                                                                               |
| [#969](https://github.com/bloodf/Open3DFarmManager/issues/969) Anycubic TLS pin order                                                                                                          | closed              | Section 2.3. Not a current blocker.                                                                                                                                  |
| [#970](https://github.com/bloodf/Open3DFarmManager/issues/970) RTC acceptance socket path                                                                                                      | closed              | Section 3 network.                                                                                                                                                   |
| [#972](https://github.com/bloodf/Open3DFarmManager/issues/972) Moonraker queue-clock flake                                                                                                     | open                | Affects collection confidence for section 2.1.                                                                                                                       |
| [#971](https://github.com/bloodf/Open3DFarmManager/pull/971), [#973](https://github.com/bloodf/Open3DFarmManager/pull/973), [#974](https://github.com/bloodf/Open3DFarmManager/pull/974)       | merged (not drafts) | Anycubic identity and pin, firmware and admission proof, HALOT write guards. Code evidence only.                                                                     |
| [#995](https://github.com/bloodf/Open3DFarmManager/issues/995) Moonraker upload audit                                                                                                          | open                | Precondition for any new Moonraker upload path. Section 2.1.                                                                                                         |
| [#993](https://github.com/bloodf/Open3DFarmManager/issues/993) Print library role checks                                                                                                       | open                | Precondition for library and member-role changes. Section 3.                                                                                                         |
| [#996](https://github.com/bloodf/Open3DFarmManager/issues/996) Tracking: printer management gate, library organisation and Integration API file workflows                                      | open                | Umbrella for the file-workflow gates in section 5.                                                                                                                   |
| [#9](https://github.com/bloodf/Open3DFarmManager/issues/9) Farm view and Phase 0 acceptance                                                                                                    | closed on GitHub    | The owner's hardware checklist ([HARDWARE-ACCEPTANCE-CHECKLIST.md](../HARDWARE-ACCEPTANCE-CHECKLIST.md)) is owner-run. This repository holds no completed run of it. |
| [#668](https://github.com/bloodf/Open3DFarmManager/issues/668), [#663](https://github.com/bloodf/Open3DFarmManager/issues/663), [#576](https://github.com/bloodf/Open3DFarmManager/issues/576) | open                | Printer-side merge, catalog and drivers, full review. Context only.                                                                                                  |

Kobra X upload and print start have no open issue that names them. #368 (Kobra X
control, ACE, files and print start) is closed. Gaps in section 2.4 need a
bounded issue, which the coordinator should file. This audit did not file one.

## 5. Prerequisites before new write paths

No new write path is admitted by this document. Each rule below applies before
the matching path is added or enabled.

1. **Qualification entries.** A model and firmware pair enters a qualification
   list only with a dated hardware report that meets the requirements in the
   adapter's own evidence note. Current lists are empty for HALOT, Phrozen and
   Flashforge.
2. **Command safety.** Browser commands stay WebRTC-only. API-originated
   commands need an owner-granted scope, an issuer-signed envelope and
   Connector refusal with a reason. Commands with an unknown outcome are never
   retried automatically ([COMMAND-SECURITY.md](../COMMAND-SECURITY.md)).
3. **File transfer.**
   - Moonraker: close [#995](https://github.com/bloodf/Open3DFarmManager/issues/995) before any new upload path.
   - Kobra X: before enabling upload or print start, record the multipart field
     name and the `s` token source from a capture, and decide whether `gate.ts`
     should refuse `upload` until then. This is the main open gap in this audit.
   - Phrozen, Flashforge, SDCP and HALOT: keep upload gated until an exact pair is qualified.
4. **Camera.** Kobra X capture-gated firmware stays disabled until a stop can
   be scoped to one capture. Bambu camera stays `code` until it has a simulator grade.
5. **Farm management.** Member-role checks on library edits ([#993](https://github.com/bloodf/Open3DFarmManager/issues/993))
   and the printer-assignment role matrix must hold before new roles or write
   permissions are added.
6. **Hardware.** No hardware row changes from this document. The owner's
   checklist remains the only route to hardware acceptance for other printers.

## 6. Limits of this audit

- Levels come from static reading of code and docs, plus the existing hardware
  reports. No test or simulator was run for this document.
- Kobra X rows reflect worktree base `3e783c6b`, not `main` `8dfc7666`. See the
  note at the top.
- The farm management levels do not re-check the test results of earlier
  checkpoints.
- Qualification lists, catalog grades and simulator coverage can change. Re-check
  each row when its family changes.
