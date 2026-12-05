# Kobra camera stream framing and remux feed

Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570,
`src/kobracontrol/fmp4.py`, `FlvReader` and `Remuxer` with their `feed`
entrypoints, `_config` and `_frame`.
Upstream author: bloodf. License: GPL-3.0-only. The exact upstream LICENSE
is retained in this directory. Existing project MIT notices remain unchanged.

Source SHA-256: `8572d21168c98c4c886864408a261a59ab22c287178d5e6d6392758f51ccb4c0`.
Source URL: https://raw.githubusercontent.com/bloodf/kobracontrol/94c76fd64d3600c7a43801a0540c799c0d6f9570/src/kobracontrol/fmp4.py
License URL: https://raw.githubusercontent.com/bloodf/kobracontrol/94c76fd64d3600c7a43801a0540c799c0d6f9570/LICENSE

No direct source dependencies beyond Python's standard-library `struct` are
needed by these entrypoints. Only the named source and LICENSE were fetched.

## What this port adds, and what it reuses

The existing shared and Connector TypeScript APIs were searched for an FLV tag
reader and for a fragmented-MP4 stream feed. `packages/sim-tools/src/flv-fixture.ts`
builds FLV for a simulator and reads no stream; `packages/connector/src/creality/camera-webrtc.ts`
reassembles RTP into Annex-B access units from a different source and contract.
Neither provides the source's FLV tag framing or its remux feed.

This port adds only `FlvReader` and `Remuxer`. `init_segment`, `media_segment`
and `sps_size` are already ported by the sibling modules in
`packages/shared/src/orca-kobra/` and are imported from them here, not
duplicated: `kobra-fmp4-init` supplies `initSegment`, `kobra-fmp4-media`
supplies `mediaSegment`, and `kobra-fmp4-sps` supplies `spsSize` and `SpsError`.

## Naming

The plan unit for this port is titled "split bounded Annex-B input into
source-matched frames" and the file is named `kobra-annexb-stream.ts`. The
pinned source contains no Annex-B handling: the feed behavior it defines splits
an FLV byte stream into tags, and the AVC payloads inside those tags are
length-prefixed AVCC, never Annex-B. The ported behaviour is the source's, so
the exported symbols keep the source names `FlvReader` and `Remuxer`.

## Fixtures

`fixtures.json` contains literal outcomes produced by the pinned Python
`FlvReader` and `Remuxer` driven with synthetic bytes built by a bit writer:
no real stream, encoder or device was used. Each case lists the successive
`feed` chunks and, per call, either the tags or events the source returned or
the exception class and message it raised. Byte references are hex up to 4 KiB
and a uniform fill plus SHA-256 beyond that, so every input is reconstructible
and every output is checked exactly.

Cases cover chunking at every boundary (whole stream, byte at a time, header,
tag header, previous tag size, trailing partial tag), the header data offset at
8, 9, 1024 and 1025, tag type masking, audio and script tags, empty bodies,
both timestamp bytes, ignored previous tag sizes, the declared-size check at
`MAX_TAG` and `MAX_TAG + 1` before the tag is buffered, keyframe waiting,
one-frame latency, configuration equality and change, frame types 1 to 5, video
info and end-of-sequence packets, short tag bodies, gap boundaries at 0,
negative, 5000 and 5001, composition offsets at both 24-bit signed limits, the
16 and 8192 dimension limits and both sides of them, truncated and unparsable
SPS, and every refusal the source raises.

## Behaviour

Units and defaults are the source's: `MAX_TAG` is 4 MiB, `DEFAULT_DURATION` is
100 ms, decode times are a bigint running sum of durations at the source's
1000 Hz timescale, and a frame goes out only when the next one arrives.

Where the source raises, the port returns an explicit refusal carrying the
source's reason: `Unsupported("not an FLV stream")` becomes `not-flv-stream`,
`FlvError("bad FLV header")` becomes `bad-flv-header`,
`FlvError("FLV tag too large")` becomes `flv-tag-too-large`,
`Unsupported("the camera stream is not H.264")` becomes `not-h264`,
`FlvError("bad AVC configuration")` becomes `bad-avc-configuration`,
`FlvError("bad SPS")` becomes `bad-sps` and
`FlvError("bad SPS size %dx%d")` becomes `bad-sps-size`.

A refusal discards the events of that `feed` call, as the source's exception
discards them, and leaves the instance in the state the source's exception
would have left it in. Callers should discard the instance after one.

Two refusals have no source counterpart. `invalid-chunk` covers a chunk that is
not a byte array, where the source raises `TypeError`. The
`init-segment:*` and `media-segment:*` reasons relay a refusal from the reused
sibling ports; neither is reachable for input the source accepts, because the
configuration and frame bytes stay below `MAX_TAG`, both dimensions are inside
uint16 after the 16..8192 check, the duration and composition offset are inside
uint32 and int32, and the sequence number or decode time would need more than
2**32 emitted frames to leave range.

The reused `kobra-fmp4-sps` port bounds SPS input to 1 MiB and POC cycle
entries to 4096, where the source has no bound. A configuration's SPS length is
a uint16, so the size bound cannot be reached here; a crafted SPS that declares
more than 4096 POC cycle entries is refused as `bad-sps` where the source would
parse it. That bound belongs to the sibling port and is not changed here.

`kobra-client-cert.ts` keeps a byte comparison module-private, so this port
carries its own four-line comparison rather than exporting that one.

The exported classes perform no I/O and add no command authority, transport,
runtime integration or automatic actuation. UI/runtime and hardware integration
qualification remain pending.
