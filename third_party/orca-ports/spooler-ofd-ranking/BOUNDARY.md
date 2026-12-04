# Offline OFD ranking boundary

This port adapts `rank_ofd` and its material/name helpers from `plugin/spooler/filmatch.py` at the revision in the source header. It takes supplied records and never reads, fetches, updates, or installs an OFD index. Inputs are bounded and malformed records are refused rather than passed to the upstream function. A zero limit retains the upstream meaning of no truncation within the input bound.

Upstream ranks material, manufacturer and shared name words. It does not inspect color or establish printer suitability, so those remain unknown. A ranked proposal is not a compatibility validation. This does not implement the OFD index parser, download, installation, UI, or runtime integration.
