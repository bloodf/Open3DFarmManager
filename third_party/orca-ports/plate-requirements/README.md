# Plate requirements port

This pure function accepts already supplied slicer footer lines and string metadata. It uses the last exact `; filament used [g] =` prefix and assigns parsed gram quantities to one-based slots in order. Missing metadata or a missing position is null; explicit empty strings remain empty. The Bambu model marker is case-insensitive; an absent model yields an unknown (null) marker. No matching footer yields an empty slot list. The upstream numeric extraction accepts negative and malformed surrounding text; callers must not treat this result as a safety or inventory decision.

The port refuses more than 10,000 lines, 1,000,000 total input characters, or 256 parsed slots or metadata list items, non-string inputs, and non-finite numbers. It does not read files, contact printers, or perform inventory checks. Integration with slicer metadata and any user interface remains future work.
