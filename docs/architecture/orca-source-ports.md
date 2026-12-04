# Orca source ports: provenance and licence structure

Status: **foundation plus identified files.** Some files in this repository are identified as ported or derived from these sources or their lineage (see [Identified ports](#identified-ports)). No file has been ported from the pinned commits in the table below. This document pins each source, records what its pinned files declare, and states the constraints every later port must meet. A port lands in its own commit, adds a per-file header, and updates the tables here.

## Authorization

The owner authorizes direct source ports from the seven repositories listed below, including adapted Python-to-TypeScript code. This supersedes the earlier inspiration-only restriction for these repositories only. Sources outside this list are not authorized.

Questions that earlier drafts left open for the owner are settled under this authorization, in [Licence structure](#licence-structure) and [Third-party constraints for ports](#third-party-constraints-for-ports). No separate approval gate is added.

## Pinned sources

Each source is pinned to a full commit SHA. The immutable URL is `https://github.com/bloodf/<repository>/tree/<commit>`. Blob IDs and hashes were read from the pinned tree through the GitHub API.

| Repository            | Pinned commit (full SHA)                   | Declared grant                                                                                                                                  | LICENSE blob (git SHA-1)                   | LICENSE SHA-256                                                    |
| --------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------ |
| kobracontrol          | `94c76fd64d3600c7a43801a0540c799c0d6f9570` | GPL-3.0-only (README, NOTICE.md)                                                                                                                | `f288702d2fa16d3cdf0035b15a9fcbc552cd88e7` | `3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986` |
| u1control             | `9a3e3e0f612c34488e9dee7792e705d7a7335bee` | GPL-3.0-only (README, pyproject.toml)                                                                                                           | `f288702d2fa16d3cdf0035b15a9fcbc552cd88e7` | `3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986` |
| spooler               | `084e3da36b57d3cbe24fe173d6a4cb448cba7030` | GPL-3.0-only (README, NOTICE.md, SPDX headers in `plugin/spooler/*.py`)                                                                         | `f288702d2fa16d3cdf0035b15a9fcbc552cd88e7` | `3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986` |
| embedder              | `cd06ce1b4120f8e991b632108892edbef760eaee` | GPL-3.0-only (README, NOTICE.md)                                                                                                                | `f288702d2fa16d3cdf0035b15a9fcbc552cd88e7` | `3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986` |
| orca_organizer        | `c22d4d34cf408bccfe095c7208592604d95680ac` | GPL-3.0-or-later (README). No `only` statement, no NOTICE file, no pyproject. The LICENSE is the GPL-3.0 text.                                  | `53d1f3d01864c35841739c55aeba9700657627b7` | `e57f1c320b8cf8798a7d2ff83a6f9e06a33a03585f6e065fea97f1d86db84052` |
| orca_print_calculator | `6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc` | MIT (pyproject.toml, README, LICENSE)                                                                                                           | `c88a328ee4f46a14892243345033b4342391e606` | `1b1c7f350b4115df681b66206cb226075d2568d4c50a36e38768620173f3cf83` |
| orca-ui-foundation    | `f665bded26366b1ca5b23906f5d4b7ba83570723` | MIT for the repository's own files (LICENSE). The same LICENSE file appends third-party component notes that are **not** part of the MIT grant. | `75fbd279142d3699c3e741bf4c0dea591cfd2569` | `03a6e0165cd0a0e45c38b0ef4ca32b57d17119e026a178b672b8998916af4024` |

Five repositories are GPL-3.0 family (four `only`, one `or-later`). Their LICENSE texts are identical GPL-3.0 text, except that `orca_organizer` has one extra trailing blank line. The sidecar [`LICENSES/orca-plugins-GPL-3.0.txt`](../../LICENSES/orca-plugins-GPL-3.0.txt) is the kobracontrol pinned LICENSE, byte for byte (SHA-256 `3972dc97…6986`). The sidecar [`LICENSES/orca-plugins-MIT.txt`](../../LICENSES/orca-plugins-MIT.txt) is the orca_print_calculator pinned LICENSE, byte for byte (SHA-256 `1b1c7f35…3cf83`). Neither sidecar establishes the grant of any project. The grant comes from the table above.

The only/or-later distinction is load-bearing. Code from `orca_organizer` may be licensed `GPL-3.0-or-later`. Code from the other four GPL-3.0 repositories is `GPL-3.0-only`. Do not carry an `or-later` grant into a file ported from an `only` source, and do not infer an `or-later` grant from the GPL appendix text.

## Copyright and attribution as pinned

- **kobracontrol.** The pinned LICENSE, README and NOTICE.md state no project copyright line, so no project holder is established. NOTICE.md is kept byte for byte as [`LICENSES/kobracontrol-NOTICE.txt`](../../LICENSES/kobracontrol-NOTICE.txt): its Git blob is `0841551de4995c8a8cf4a7a7eb34e7264c9f72e8` (6583 bytes), the same blob as the pinned file, and its SHA-256 is `bd68b8d227fa0da55b2b1a23ada5416d40ea87a7e689c5ae4dd7ca75dcedfd0d`. The NOTICE records:
  - ports from KX-Bridge (copyright viewit and KX-Bridge contributors) and Kobralink (NatHacks), both GPL-3.0, per module. Neither is pinned here;
  - modules not listed in its table, which it says are adapted from u1control (GPL-3.0-only) or written for kobracontrol;
  - the `cloud.py` ports of OrcaCubic (MIT, `Copyright (c) 2026 cathome1`) and an MIT block `Copyright (c) 2026 Anycubic Cloud Print Contributors`. NOTICE.md names no upstream for the second block. Attributing it to anycubic-plugin (Bob-41), or to any other project, would be an inference, and no contributor identity is inferred here. `cloud.py` is excluded from every port (constraint 10);
  - model data from anycubic_ha_local (MIT, `copyright 2026 Chris Fore`) and Rinkhals notes, neither pinned here;
  - a bundled Anycubic client certificate and key, and a printer photo. The certificate and key files were not read. See constraints 5, 7 and 10.
- **u1control.** No project copyright line in the pinned files. NOTICE.md records a Snapmaker product image with no licence claimed.
- **spooler.** `Copyright (C) 2026 Dan J Moore` (Spoolio base) and `Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors`. The NOTICE records two MIT-licensed contributions, from Pablo Saura Sánchez and Jefferson J. Raimon, that are part of Spooler under GPL-3.0-only; their copyright stays with those authors. It also records Open Filament Database data (MIT, `Copyright © 2025 OpenFilamentCollective`), read at run time and not shipped.
- **embedder.** No project copyright line in the pinned files. NOTICE.md records three.js (MIT), Vue, PrimeVue and PrimeUIX (see the conflict below), Lucide (ISC), Manrope (SIL OFL 1.1, `Copyright 2018 The Manrope Project Authors`) and IBM Plex Mono (SIL OFL 1.1, `Copyright 2017 IBM Corp.`, Reserved Font Name "Plex").
- **orca_organizer.** No project copyright line and no NOTICE file in the pinned files.
- **orca_print_calculator.** `Copyright (c) 2026 bloodf` (LICENSE).
- **orca-ui-foundation.** `Copyright (c) 2026 bloodf` (LICENSE). Its LICENSE appends the third-party components that the foundation bundles, which are listed below and carry their own licences.

### Conflict: PrimeVue and PrimeUIX licence

embedder's NOTICE.md says that PrimeVue and PrimeUIX are MIT. The pinned orca-ui-foundation files say otherwise. Its LICENSE states "PrimeVue and @primeuix/themes (PrimeUI License)", and `licenses/PrimeVue.txt` and `licenses/PrimeUIX.txt` both read `PrimeUI License`, with the terms at `https://primeui.dev/licenses`. This document follows the pinned foundation, not the embedder NOTICE. No MIT grant is claimed for PrimeVue or PrimeUIX from any pinned source.

## Licence structure

This is settled decision 14. It was checked against the root [AGPL-3.0 LICENSE](../../LICENSE), section 13 ("Remote Network Interaction; Use with the GNU General Public License"), against the pinned GPL-3.0 text in [`LICENSES/orca-plugins-GPL-3.0.txt`](../../LICENSES/orca-plugins-GPL-3.0.txt), section 13 ("Use with the GNU Affero General Public License"), and against the SPDX license expression specification (`https://spdx.github.io/spdx-spec/v3.1-dev/annexes/spdx-license-expressions/`). The GPL text is the one pinned for kobracontrol, u1control, spooler and embedder, which share the same LICENSE blob.

1. **GPL code lives in separate helper modules.** A helper that ports from an `only` source is `GPL-3.0-only`. A helper that ports from orca_organizer is `GPL-3.0-or-later`. Each helper keeps the copyright lines its pinned source states (none is inferred), the exact `Ported from` line, and a dated modification notice, as GPL-3.0 section 5(a) requires for a modified version. For example: `Modified YYYY-MM-DD: <what changed>`.
2. **AGPL wrappers import the helpers.** The project's own files stay `AGPL-3.0-or-later` and keep their AGPL and original notices. A wrapper does not copy helper code into its own body, and it does not take a GPL grant.
3. **MIT stays MIT.** The OuiSpool-derived components remain `MIT`, `Copyright (c) 2026 bloodf`.
4. **No blanket relicensing.** The project `LICENSE` is not changed. No GPL file is relicensed as AGPL, and no AGPL file is relicensed as GPL.
5. **Mixed source is avoided.** If a single file ever mixes sources, its SPDX expression must be the accurate `AND` form (for example `AGPL-3.0-or-later AND GPL-3.0-only`), with each notice kept. An `OR` expression is never used, because it would let a reader pick the weaker grant.
6. **Why separation works.** GPL-3.0 section 13 and AGPL-3.0 section 13 each permit combining a work under one licence with a work under the other into a combined work, with each covered part still governed by its own licence. Helper separation keeps each file's grant visible without relying on that combination.

## Identified ports

This inventory comes from a text search of `apps`, `packages`, `tests`, `infra`, `scripts` and `docs` for `Ported from`, `adapted from`, `derived from` and `copied from`. It is not proof that no un-annotated derivation exists.

| File                                                                                | Source and pin                                                                                                                                                                                                                                                        | Grant                            | Status                                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `apps/farm/app/components/spool-art/FarmSpool.vue`, `FarmSlot.vue`, `FarmLevel.vue` | orca-ui-foundation `src/components/OuiSpool.vue`, `OuiSlot.vue`, `OuiLevel.vue` at `e4d93af0cf576660ad4b80ac5d5a1cdef4a5c795`                                                                                                                                         | MIT, `Copyright (c) 2026 bloodf` | **Ported.** The pin is older than the table's `f665bded…`, and it is kept until re-pinned. Their headers use a looser spelling than the port header requirements require. They are unchanged here because this change does not own them.                                                                                                                                                   |
| `packages/connector/src/anycubic/alerts.ts`                                         | kobracontrol `src/kobracontrol/kobra.py`: `CANCEL_CODES`, `succeeded` and `State._on_print`, at `c414db4f36d4c96f2b232c368ad6cfe56e3d0408`, as cited in its header. This commit is not in the table and was not verified in this change.                              | AGPL-3.0-or-later header         | **Derived, not ported.** Its header says it records wire facts and decision rules, with no source text copied. The pin is not the table's `94c76fd…`, and the header omits the `:<path>` part of the port line. The header claims a port, so decision 14 applies to it in a follow-up: re-pin it, and move any GPL-derived rules into a `GPL-3.0-only` helper, or record why they are not. |
| `packages/connector/src/anycubic/ace.ts`                                            | Original implementation. Behaviour references only: kobracontrol `ed298ff44f48a5ed2db0ac08e7e19243d542e14c` (`src/kobracontrol/ace.py`, `kobra.py`, `tests/kobra_captures.py`) and spooler `911dc7efa8d2a6c24b445170d9af34f28dbb9658` (`plugin/spooler/anycubic.py`). | AGPL-3.0-or-later (original)     | **Not ported.** Its no-copy statement covers this original implementation only. It does not describe later ports of other files, and it does not describe `alerts.ts`.                                                                                                                                                                                                                     |

## Third-party constraints for ports

These constraints apply to every port. Nothing here grants a licence beyond the upstream notices.

1. **PrimeUI (PrimeVue, PrimeUIX, `@primeuix/themes`).** The pinned notice file contains only a URL to `https://primeui.dev/licenses`. Its full terms are not established from the pinned sources. No PrimeUI runtime code, CSS, font or icon is ported or copied into this repository. The only component and artwork taken from orca-ui-foundation are its own MIT OuiSpool component and artwork. The packages may be used only as dependencies, and only after a separate dependency decision.
2. **Lucide icons (ISC).** Keep the ISC notice with any copied icon path data.
3. **Manrope and IBM Plex Mono (SIL OFL 1.1).** Keep the OFL text with any copied font. Do not use the Reserved Font Name "Plex" for a modified copy of IBM Plex Mono.
4. **Vue (MIT).** Keep the MIT notice with any copied Vue component code. Vue is an existing dependency.
5. **Product photographs and trademarks.** The pinned `kobracontrol` tree contains an Anycubic Kobra X product photo, and `u1control` contains a Snapmaker U1 product photo. The pinned NOTICE files state that no licence is granted for them. Do not copy either image into this repository. Trademarks (Anycubic, Kobra, Snapmaker, OrcaSlicer, Spoolman, Bambu Lab and others) are not licensed by these sources.
6. **Embedder brand art.** embedder's NOTICE.md states that its logo, tab icon and brand images are covered by that project's licence. That licence is GPL-3.0-only. Treat them as GPL-3.0-only, and do not copy them without that notice and an explicit decision.
7. **Certificates and private keys.** The pinned `kobracontrol` tree contains PEM client-certificate and private-key files named in the `src/kobracontrol/` directory, and a certificate-handling module (`certs.py`) that scans for PEM material of that kind. They were **not read**. They are excluded from any port, copy or fixture. Ports that depend on the TLS identity must take it from the user's own install or from configuration outside this repository.
8. **Unlisted upstream lineage (resolved).** kobracontrol's NOTICE.md declares code from KX-Bridge and Kobralink, both GPL-3.0 and neither among the seven pins. Under the existing authorization, that GPL protocol lineage is retained, not removed. A port from a kobracontrol module that carries it keeps the GPL-3.0 grant and the notices in [`LICENSES/kobracontrol-NOTICE.txt`](../../LICENSES/kobracontrol-NOTICE.txt). This does not authorize reading or copying KX-Bridge, Kobralink or any other unpinned upstream. It does not require running the cortex-kobralink bridge, which stays prohibited.
9. **Open Filament Database.** spooler reads these MIT-licensed data at run time when the option is on. Nothing from it is shipped, and no such data is to be copied into this repository without the attribution above.
10. **Excluded code.** Cloud code (`cloud.py`), AES code (`aes.py`), certificate and credential recovery code, and the bundled Anycubic client certificate and key are excluded from every port, copy and fixture. So are the vendor product photos in constraint 5. The NOTICE's cloud MIT blocks are kept as declared notices only and do not authorize a port.

## Port header requirements

Every ported or adapted file carries, in its header:

- an SPDX identifier matching the grant in the table above (`GPL-3.0-only`, `GPL-3.0-or-later` or `MIT`), or the `AND` expression from decision 14 if a file ever mixes sources;
- the copyright lines from the pinned notices. If the pinned source states no copyright holder, the header says so and does not supply one;
- the literal line `Ported from bloodf/<repository>@<full-sha>:<path>`, using the full SHA from the table above or from the identified-ports table, and the exact upstream path;
- for a modified GPL-licensed file, a dated `Modified YYYY-MM-DD: <what changed>` notice;
- any third-party notices that the file's content requires (see the constraints).

No AI attribution is added to headers. Source attribution is required.

Most sampled pinned files carry no SPDX or copyright header. Sampled kobracontrol files (`mqtt.py`, `kobra.py`, `ace.py`, `cloud.py`, `aes.py`, `certs.py`), the `orca_organizer` file `shape_arrange.py` and the calculator script files have only a docstring. Their headers say so, and the grant comes from the repository table. spooler's `plugin/spooler/anycubic.py` and `capabilities.py` carry the SPDX line and the two copyright lines.

## Connector and safety constraints

Any printer feature ported from these sources is an OpenFarm Connector capability behind the generic API, not a plugin feature. The following hold for every port.

- No plugin-specific public endpoints, no Orca host bridge, no cortex-kobralink, and no TURN or HTTP command fallback.
- Browser commands are WebRTC-only.
- API-originated commands require an owner-granted scope, are delivered as issuer-signed envelopes, and are checked by the Connector. The Connector refuses unsafe or unauthorized commands and states the reason.
- No automatic retry of an uncertain command.
- Safety is enforced in the Connector, including while the server is unavailable. Degraded mode is read-only.
- Automated tests never command a physical printer. Test transports are synthetic in-process fixtures, explicitly made up and not captured hardware.

## Planned targets

No target path is assigned to any repository yet. Each port records its target in the file header and updates this table when its commit lands.

| Repository            | Planned target                        | Status                                                                                 |
| --------------------- | ------------------------------------- | -------------------------------------------------------------------------------------- |
| kobracontrol          | not yet assigned                      | Derived only: `packages/connector/src/anycubic/alerts.ts` (pin `c414db4f…`, see above) |
| u1control             | not yet assigned                      | not ported                                                                             |
| spooler               | not yet assigned                      | not ported                                                                             |
| embedder              | not yet assigned                      | not ported                                                                             |
| orca_organizer        | not yet assigned                      | not ported                                                                             |
| orca_print_calculator | not yet assigned                      | not ported                                                                             |
| orca-ui-foundation    | `apps/farm/app/components/spool-art/` | Ported (older pin `e4d93af0…`; see above)                                              |

## Existing references and pins

`THIRD_PARTY_NOTICES.md` and the identified-ports table cite other revisions for some sources. These pins do not replace the table above, and this document does not rewrite them:

- orca-ui-foundation `e4d93af0cf576660ad4b80ac5d5a1cdef4a5c795` (the spool illustration port). The table pin is `f665bded26366b1ca5b23906f5d4b7ba83570723`.
- kobracontrol `c414db4f36d4c96f2b232c368ad6cfe56e3d0408` (`alerts.ts`, not in the table) and kobracontrol `ed298ff44f48a5ed2db0ac08e7e19243d542e14c` and spooler `911dc7efa8d2a6c24b445170d9af34f28dbb9658` (the Anycubic slot report references, which copy no source).

## Remaining acceptance

- Re-pin or re-port `alerts.ts` (see the identified-ports table) and apply decision 14 to any GPL-derived rule it contains. This is a follow-up change, not an owner question.
- Re-pin the spool illustration port to the table pin, or record why it stays at `e4d93af0…`. Re-format its headers to the port header requirements when those files are next touched.
- Verify the kobracontrol `cloud.py` MIT blocks at the upstream pin named in the NOTICE before any port that depends on them. No such port is planned, and `cloud.py` is excluded by constraint 10.
- A PrimeUI terms check is needed only before a PrimeUI asset or runtime code is proposed. None is used.
- Each port adds its header and its row in the planned-targets table, and passes `npm run lint`, `npm run typecheck` and `npm run build` as separate gates.
- Reconcile the older revision references listed above in a later change.
