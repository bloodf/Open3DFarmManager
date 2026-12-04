# Spooler waste port

Source: bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030, `plugin/spooler/rfid.py` (`parse_slice`, `parse_waste`, `_plate_gcode`, `add_waste`, `maybe_applied`) and `plugin/spooler/sources.py` (`_hex6`). GPL-3.0-only. The LICENSE and NOTICE.md preserve the upstream license and notice, including the previous MIT notice.

The shared API accepts an XML Document parser at its boundary and uses the existing bounded ZIP reader. It does not send writes or commands. Unknown or ambiguous plate selection stays unknown. Synthetic fixtures do not qualify hardware or integration behavior.
