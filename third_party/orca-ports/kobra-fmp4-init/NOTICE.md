# Kobra fragmented MP4 init segment

Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570,
`src/kobracontrol/fmp4.py`, `box`, `full` and `init_segment`.
Upstream author: bloodf. License: GPL-3.0-only. The exact upstream LICENSE
is retained in this directory. Existing project MIT notices remain unchanged.

Source SHA-256: `8572d21168c98c4c886864408a261a59ab22c287178d5e6d6392758f51ccb4c0`.
Source URL: https://raw.githubusercontent.com/bloodf/kobracontrol/94c76fd64d3600c7a43801a0540c799c0d6f9570/src/kobracontrol/fmp4.py
License URL: https://raw.githubusercontent.com/bloodf/kobracontrol/94c76fd64d3600c7a43801a0540c799c0d6f9570/LICENSE

The existing shared and Connector TypeScript APIs were searched for ftyp, moov,
avcC and init-segment builders. None existed. `kobra-fmp4-media` encodes its
fixed moof layout inline and exports no generic box helper, so this port adds
`box`, `full` and `initSegment` only. SPS parsing stays in `kobra-fmp4-sps`.

`fixtures.json` contains literal bytes produced by the pinned Python `box`,
`full` and `init_segment` on synthetic inputs, plus the exception class the
pinned Python raised for each invalid case. Cases cover empty and multi-part
payloads, flags wider than 24 bits, version 255, uint16 dimension limits,
empty avcC and a 1920x1080 High-profile avcC.

Behaviour: dimensions are pixels packed as uint16 and the timescale is 1000 Hz,
as upstream. Where Python raises `struct.error` (dimension outside uint16, a
`version << 24 | flags` header outside uint32, a box size beyond uint32) the
port returns an explicit refusal. Like the source, box kinds are copied as
given without a length check, and the remuxer's 16..8192 SPS size check is not
part of `init_segment`. The port adds one bound: avcC is capped at 4 MiB, the
source MAX_TAG ceiling of the FLV tag it arrives in.

The exported functions perform no I/O and add no command authority, transport,
runtime integration or automatic actuation. UI/runtime and hardware integration
qualification remain pending.
