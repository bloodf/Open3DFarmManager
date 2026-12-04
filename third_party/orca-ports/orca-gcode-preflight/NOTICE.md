# G-code structural preflight port

Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570

Upstream author: bloodf. Upstream pyproject.toml declares GPL-3.0-only and
no dependencies. The unmodified upstream LICENSE is retained here. Existing
project notices remain in place. No dependencies were added.

The adapted implementation ports `inspect` from `src/kobracontrol/gcode_check.py`.
Tests derive literal cases from `tests/test_gcode_check.py` and the synthetic
`tests/fixtures/gcode/{good,no_config_block,no_thumbnail}.gcode` files.
These are source-derived fixtures, not hardware captures.

The API reports advisory marker presence only. It does not validate printer
compatibility, thumbnail payload integrity, or command safety. Library G-code
ingestion now stores the bounded advisory in optional metadata and the library
metadata component presents its findings with pt-BR advisory text. Historical
versions without this evidence remain unknown. Preset checks, archive extraction
and printer integration remain outside this unit. The separate reader uses upstream's 1 MiB head
and 256 KiB tail limits. Read failures and short reads return unavailable.

Only the listed source/test/fixture files, LICENSE and pyproject.toml were
retrieved. Source SHA-256 digests:

- `gcode_check.py`: `9b7258ccd38a298f6afcbd24aa9eaf57ad93ff3f94a0df20f6fe234ad3851379`
- `test_gcode_check.py`: `d8e9a4f251300290243336483141ca5192aaa3abb68219b84e3cb37ad25580ce`
- `good.gcode`: `4beadba2dc6ff4f0974fb1cd68321110dc0fbc17993e8328fdd6e35eeb8741b2`
- `no_config_block.gcode`: `02b6a117a66cfb9b12c51b3ca2de2d867a6415eba191795a3118f55012604dd2`
- `no_thumbnail.gcode`: `aa7516a56ffbfde0626b1e910483689ac201417a6192af333cf9ce7add1fd70d`
- `LICENSE`: `3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986`
- `pyproject.toml`: `3bc53347775fa000afaa10b2e767939cac843e5cc6bd12092c7e56f286ea1ca4`
