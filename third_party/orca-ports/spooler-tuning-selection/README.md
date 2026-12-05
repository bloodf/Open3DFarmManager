# Spooler tuning selection

Ported from bloodf/spooler revision 084e3da36b57d3cbe24fe173d6a4cb448cba7030, `plugin/spooler/filament_profiles.py` and its material aliases in `plugin/spooler/filmatch.py`. GPL-3.0-only. `LICENSE.txt` and `NOTICE.txt` retain the upstream license and notice, including the MIT notice. No upstream source is bundled here.

The port selects from supplied snapshots and does not write files or issue commands. `useWith` is reused from the existing filament profile targets port. Tuning rows are supplied already parsed; `tuningNumber` checks numeric values against upstream ranges and rounds to four decimal places.
