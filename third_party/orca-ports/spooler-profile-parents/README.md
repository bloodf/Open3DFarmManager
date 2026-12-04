# Spooler filament profile parents

SPDX-License-Identifier: GPL-3.0-only
Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030, `plugin/spooler/filament_profiles.py` (`_parent_ok`, `parent_candidates`, `parent_bases`) and `plate_check.py` (`split_list`). See LICENSE and NOTICE.md.

This pure port operates on caller-supplied, typed preset snapshots. It refuses malformed inputs and bounds the preset count and text length. Unlike Python's arbitrary object string conversion, config fields accept only strings or null; absent and empty material or printer data are reported as unknown. A condition without an explicit printer list is excluded as upstream does. An explicit list uses exact printer identity, and a missing list does not establish compatibility. Base sorting uses JavaScript lowercase rather than Python Unicode casefold, so uncommon Unicode names can sort differently. Empty preset names are refused. The port does not evaluate printer conditions or infer material compatibility.

UI and runtime integration remain pending; this code does not discover, install, or look up profiles.
