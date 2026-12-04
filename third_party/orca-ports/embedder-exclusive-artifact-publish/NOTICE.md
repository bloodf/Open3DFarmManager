SPDX-License-Identifier: GPL-3.0

Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee

Source: https://github.com/bloodf/embedder/blob/cd06ce1b4120f8e991b632108892edbef760eaee/src/embedder/threemf.py

The adjacent threemf.py is the exact named upstream source, including its original
notices. LICENSE is the exact upstream LICENSE at that commit (GNU GPL version 3).
No additional upstream files or dependencies were fetched. threemf.py has sha256
4020ce610c32ca2c3c7838eb599e5af0187315198fdf0f1811e9b3dfe066ee9e and was copied from a
local copy of the pinned upstream file; this port did not fetch it over the network.

Ported function: `_publish`. The port publishes a finished temporary file to a new
destination and never replaces an existing one. A hard link is attempted first, and where
links are not supported an exclusive create (O_CREAT|O_EXCL, mode 0644) does the same
job. The temporary source is left in place for its caller to remove.

Deviation from upstream, for safety: upstream closes the exclusive descriptor and
reopens the destination by path for the copy. The port writes through the descriptor it
created and unlinks a failed destination only while the path still resolves to that
inode, so a destination swapped after creation can neither receive the bytes nor be
removed by cleanup. A descriptor whose metadata cannot be read leaves the destination in
place for operator review.

Boundary differences: paths must be distinct and absolute, otherwise the port throws
`invalid-path`. An existing destination throws `exists`, matching upstream
ThreeMFError("exists"). A hard-link failure that carries no errno code is rethrown
instead of falling back. Nothing is fsynced, matching upstream. A symlinked source is
followed, as upstream does. No archive is transformed, no printer or network operation
is involved, and no HTTP surface is added.

Evidence: tests/node/prepared-artifact-publish.test.ts uses real temporary files to prove
hard-link publication, source preservation, refusal to replace an existing file or
symlink, the copy fallback, exclusive-create refusal, and removal of only the partial
destination this invocation created. The fallback and a mid-copy failure are forced
through two narrow seams (`link`, `beforeWrite`) that default to real filesystem
behaviour. This is a server utility slice: no route calls it yet, and prepared-copy
workflow wiring and integration proof remain pending.
