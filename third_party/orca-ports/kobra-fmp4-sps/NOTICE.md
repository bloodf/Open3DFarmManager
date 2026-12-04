# Kobra fMP4 SPS parser

Ported from `src/kobracontrol/fmp4.py` in bloodf/kobracontrol, commit `94c76fd64d3600c7a43801a0540c799c0d6f9570`, by bloodf. Source: https://github.com/bloodf/kobracontrol/blob/94c76fd64d3600c7a43801a0540c799c0d6f9570/src/kobracontrol/fmp4.py (SHA-256 `8572d21168c98c4c886864408a261a59ab22c287178d5e6d6392758f51ccb4c0`). The upstream GPL-3.0 license is retained in LICENSE. Existing project notices remain in their original locations.

The port covers Bits.u, Bits.ue, Bits.se and sps_size. It limits bit reads to 32 bits, input to 1 MiB and POC cycle entries to 4096 to bound resource usage; inputs outside those limits are rejected. No stream handling or camera transport is included.

The parser returns `[width, height]` in pixels and throws `SpsError` for malformed codes or resource-limit refusals. Like upstream, reads past the input are zero-padded, so truncated input may still produce dimensions. Callers must validate dimensions for their intended use.
