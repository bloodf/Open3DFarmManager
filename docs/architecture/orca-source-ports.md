# Orca source ports: provenance and licence foundation

Status: **foundation only.** No code has been ported from the sources below. This document pins each source, records what its pinned files actually declare, and states the constraints every later port must meet. A port lands in its own commit, adds a per-file header, and updates the tables here.

## Authorization

The owner authorizes direct source ports from the seven repositories listed below, including adapted Python-to-TypeScript code. This supersedes the earlier inspiration-only restriction for these repositories only. Sources outside this list are not authorized.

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

- **kobracontrol.** The pinned LICENSE, README and NOTICE.md state no project copyright line, so no project holder is established. NOTICE.md records:
  - ports from KX-Bridge (copyright viewit and KX-Bridge contributors) and Kobralink (NatHacks), both GPL-3.0, neither pinned here;
  - the `cloud.py` ports of OrcaCubic (MIT, `Copyright (c) 2026 cathome1`) and an MIT block `Copyright (c) 2026 Anycubic Cloud Print Contributors`. NOTICE.md does not name the upstream for the second block. Attributing it to anycubic-plugin (Bob-41) would be an inference, and anycubic-plugin is not pinned here;
  - model data from anycubic_ha_local (MIT, `copyright 2026 Chris Fore`) and Rinkhals notes, both not pinned here.
- **u1control.** No project copyright line in the pinned files. NOTICE.md records a Snapmaker product image with no licence claimed.
- **spooler.** `Copyright (C) 2026 Dan J Moore` (Spoolio base) and `Copyright (C) 2026 Heitor Ramon Ribeiro and Spooler contributors`. The NOTICE records two MIT-licensed contributions, from Pablo Saura Sánchez and Jefferson J. Raimon, that are part of Spooler under GPL-3.0-only; their copyright stays with those authors. It also records Open Filament Database data (MIT, `Copyright © 2025 OpenFilamentCollective`), read at run time and not shipped.
- **embedder.** No project copyright line in the pinned files. NOTICE.md records three.js (MIT), Vue, PrimeVue and PrimeUIX (see the conflict below), Lucide (ISC), Manrope (SIL OFL 1.1, `Copyright 2018 The Manrope Project Authors`) and IBM Plex Mono (SIL OFL 1.1, `Copyright 2017 IBM Corp.`, Reserved Font Name "Plex").
- **orca_organizer.** No project copyright line and no NOTICE file in the pinned files.
- **orca_print_calculator.** `Copyright (c) 2026 bloodf` (LICENSE).
- **orca-ui-foundation.** `Copyright (c) 2026 bloodf` (LICENSE). Its LICENSE appends the third-party components that the foundation bundles, which are listed below and carry their own licences.

### Conflict: PrimeVue and PrimeUIX licence

embedder's NOTICE.md says that PrimeVue and PrimeUIX are MIT. The pinned orca-ui-foundation files say otherwise. Its LICENSE states "PrimeVue and @primeuix/themes (PrimeUI License)", and `licenses/PrimeVue.txt` and `licenses/PrimeUIX.txt` both read `PrimeUI License`, with the terms at `https://primeui.dev/licenses`. This document follows the pinned foundation, not the embedder NOTICE. No MIT grant is claimed for PrimeVue or PrimeUIX from any pinned source.

## Third-party constraints for ports

These constraints apply to every port. Nothing here grants a licence beyond the upstream notices.

1. **PrimeUI (PrimeVue, PrimeUIX, `@primeuix/themes`).** The pinned notice file contains only a URL to `https://primeui.dev/licenses`. Its full terms are not established from the pinned sources, so no PrimeUI code, CSS or asset may be copied into this repository on the strength of this document. Use the packages only as dependencies, and only after a separate dependency decision.
2. **Lucide icons (ISC).** Keep the ISC notice with any copied icon path data.
3. **Manrope and IBM Plex Mono (SIL OFL 1.1).** Keep the OFL text with any copied font. Do not use the Reserved Font Name "Plex" for a modified copy of IBM Plex Mono.
4. **Vue (MIT).** Keep the MIT notice with any copied Vue component code.
5. **Product photographs and trademarks.** The pinned `kobracontrol` tree contains an Anycubic Kobra X product photo, and `u1control` contains a Snapmaker U1 product photo. The pinned NOTICE files state that no licence is granted for them. Do not copy either image into this repository. Trademarks (Anycubic, Kobra, Snapmaker, OrcaSlicer, Spoolman, Bambu Lab and others) are not licensed by these sources.
6. **Embedder brand art.** embedder's NOTICE.md states that its logo, tab icon and brand images are covered by that project's licence. That licence is GPL-3.0-only. Treat them as GPL-3.0-only, and do not copy them without that notice and an explicit decision.
7. **Certificates and private keys.** The pinned `kobracontrol` tree contains PEM client-certificate and private-key files named in the `src/kobracontrol/` directory, and a certificate-handling module (`certs.py`) that scans for PEM material of that kind. They were **not read**. They are excluded from any port, copy or fixture. Ports that depend on the TLS identity must take it from the user's own install or from configuration outside this repository.
8. **Unlisted upstream lineage.** kobracontrol's NOTICE.md records code derived from KX-Bridge, Kobralink, OrcaCubic, anycubic-plugin, anycubic_ha_local and Rinkhals. None of these is among the seven authorized pins. Porting a file from kobracontrol does not authorize the code's upstream lineage. Ports of kobracontrol files that carry that lineage need a separate owner decision before they land. **This is an open question for the owner.**
9. **Open Filament Database.** spooler reads these MIT-licensed data at run time when the option is on. Nothing from it is shipped, and no such data is to be copied into this repository without the attribution above.

## Port header requirements

Every ported or adapted file carries, in its header:

- an SPDX identifier matching the grant in the table above (`GPL-3.0-only`, `GPL-3.0-or-later` or `MIT`);
- the copyright lines from the pinned notices. If the pinned source states no copyright holder, the header says so and does not supply one;
- the literal line `Ported from bloodf/<repository>@<full-sha>:<path>`, using the full SHA from the table above;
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

No target path is assigned yet. Each port records its target in the file header and updates this table when its commit lands.

| Repository            | Planned target                | Status     |
| --------------------- | ----------------------------- | ---------- |
| kobracontrol          | not yet assigned (see item 8) | not ported |
| u1control             | not yet assigned              | not ported |
| spooler               | not yet assigned              | not ported |
| embedder              | not yet assigned              | not ported |
| orca_organizer        | not yet assigned              | not ported |
| orca_print_calculator | not yet assigned              | not ported |
| orca-ui-foundation    | not yet assigned              | not ported |

## Existing references and pins

`THIRD_PARTY_NOTICES.md` already cites other revisions for some sources. These pins do not replace them, and this change does not edit them:

- orca-ui-foundation `e4d93af0cf576660ad4b80ac5d5a1cdef4a5c795` (the spool illustration port). The pin here is `f665bded26366b1ca5b23906f5d4b7ba83570723`.
- kobracontrol `ed298ff44f48a5ed2db0ac08e7e19243d542e14c` and spooler `911dc7efa8d2a6c24b445170d9af34f28dbb9658` (the Anycubic slot report reference, which copies no source).

## Remaining acceptance

- Owner decision on item 8 (unlisted upstream lineage in kobracontrol).
- Owner or coordinator decision on the second MIT block in kobracontrol's NOTICE (`Anycubic Cloud Print Contributors`), which has no upstream named. Verify it at the upstream's own pin before any port that depends on it.
- A PrimeUI terms check before any PrimeUI asset is used, if it is used.
- Each port adds its header and its row in the planned-targets table, and passes `npm run lint`, `npm run typecheck` and `npm run build` as separate gates.
- Reconcile the older revision references listed above in a later change.
