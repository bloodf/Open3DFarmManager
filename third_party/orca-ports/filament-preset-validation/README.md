# Filament preset validation port

Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030, `preset_problem`, `link_fits`, `spool_link` and their link-text helpers. This pure snapshot check validates known preset keys and selects a spool or filament link using the supplied user compatibility snapshot. Standalone string settings retain the upstream exception. Unknown keys on inherited presets are reported as unsupported. The result retains the supplied farm and source spool identities; neither identity is used as a lookup key.

Inputs have explicit size bounds. No preset is imported or written, no consent is inferred, and no compatibility condition is evaluated. A condition on a nonselected printer without an explicit printer list refuses the link. The selected printer uses the supplied compatibility flag. UI and runtime integration, live snapshot acquisition, integration and hardware acceptance remain future work.
