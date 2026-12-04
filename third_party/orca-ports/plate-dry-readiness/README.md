# Plate drying readiness

`plateDryReadiness` is a pure observation over caller-supplied spool, date, reminder thresholds, slot labels, configured slot IDs and live tray IDs. It refuses malformed or oversized inputs. A null source list means that source is unavailable, so a missing ID is unknown unless both sources are supplied. Numeric and string IDs compare by their string representation, as in the upstream port. Dates are the JSON-encoded Spoolman `dried` extra field. Missing or malformed dates produce unknown dryness. A material threshold selects a reminder only; it does not establish that filament is physically dry.

The returned English message follows the upstream `dry_part` wording. It is reference output, not localized UI copy. Integrating real records, localization and displaying the observation remain future work. The function does not operate a dryer or a printer.

As upstream does, configured numeric zero is an empty slot, while live numeric zero and configured string `"0"` are IDs. This bounded port accepts calendar dates in `YYYY-MM-DD` form only; upstream Python also accepts alternate ISO forms. Invalid stored dates remain unknown.
