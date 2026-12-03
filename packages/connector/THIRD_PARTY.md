# node-datachannel native binary provenance

The Connector uses node-datachannel 0.33.7, distributed under MPL-2.0. Its platform binaries come from the npm packages `@node-datachannel/<platform>@0.33.7` at https://registry.npmjs.org/@node-datachannel/; the package lock records their tarball URLs and integrity values. The registry identifies the wrapper and all nine platform packages' source as https://github.com/murat-dogan/node-datachannel/tree/ebaa2ac6d42ac6054022902ce07b3e6323fd808c.

The SHA-256 values for the extracted `node_datachannel.node` files are recorded in `verify-native.mjs`. They were computed from the official registry tarballs for all nine platform packages after each tarball matched its package-lock SHA-512 integrity; each extracted manifest names the expected package and version 0.33.7. The binaries were not executed. The Connector build verifies the installed platform binary against that list and fails if it is missing or differs. These hashes identify published binaries; they do not prove a reproducible build or independently establish the licenses of embedded components. See the repository THIRD_PARTY.md for the outstanding embedded-component review and retained notices.

The 0.33.7 wrapper requires each platform package at exactly 0.33.7 and loads it after checking the same local build paths that `verify-native.mjs` rejects. Its `CMakeLists.txt`, loader source and `LICENSE` match the registry-declared source revision byte for byte. That revision still selects libdatachannel v0.24.6 (commit `6b1e2e620f1e37f0eafeee702eaea0043cb305fd`). The wrapper's MPL-2.0 text matches the retained `notices/node-datachannel/node-datachannel-LICENSE` byte for byte.

## Historical macOS arm64 observation (0.33.6)

This section records an earlier review of the 0.33.6 artifact and has not been
repeated for 0.33.7. The installed 0.33.6 npm prebuilt matched SHA-256
`325829afa497aaf11e2d2ebb18c0232cc57c4b802adfd1b405327ffdca4ee8d6`.
The wrapper's installed MPL-2.0 text matched the retained
`notices/node-datachannel/node-datachannel-LICENSE` byte for byte. The wrapper
source selected libdatachannel v0.24.6 (commit
`6b1e2e620f1e37f0eafeee702eaea0043cb305fd`).

That macOS artifact exposed `juice_create`, `usrsctp_init`, `srtp_init` and
`SSL_do_handshake` symbols. Its linked libraries were macOS system libraries
and it contained the string `OpenSSL 3.6.3 9 Jun 2026`. These observations
support including the retained libjuice, usrsctp, libsrtp and OpenSSL notices.
The Connector bundle carries the existing node-datachannel notice directory
alongside this record. The other notices are retained for source reference.
Exact embedded component revisions, the completeness of the retained notices
for 0.33.7, and binary evidence on every platform remain open for
redistribution review.
