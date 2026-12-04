# Spooler plate archive member selection

Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030, `plugin/spooler/rfid.py` (`_plate_gcode`). SPDX-License-Identifier: GPL-3.0-only. The LICENSE and NOTICE.md retain the upstream license and previous MIT notice.

The API only selects among supplied names. It validates bounded input and refuses duplicate selected names because they do not identify a unique archive member. Archive acquisition, extraction and runtime integration are outside this port.
