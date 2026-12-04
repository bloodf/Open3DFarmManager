# Provenance

Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030, `plugin/spooler/filmatch.py`, `_finite`, `ofd_problem`, and the deterministic cache selection boundary of `ofd_preset`. GPL-3.0-only; see LICENSE and NOTICE.md.

The caller supplies untrusted records and snapshots. This subset validates supported settings and returns their original text and units. It neither reads a cache nor downloads, writes, installs, or grants consent. Unlike upstream's sanitized filename selection, snapshots use exact IDs and duplicate IDs are refused to avoid collisions. Bounds and actionable refusals are additional boundary rules. No claim is made for other source functions or runtime integration.
