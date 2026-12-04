# Print calculator Spoolman rows port

SPDX-License-Identifier: MIT

Ported from bloodf/orca_print_calculator@6c72bfbb161a3f6a34e0a970b5d88d45de6f44cc,
`src/orca_print_calculator/core.py` (`_text`, `_money`, `_row_id`, `_extra_text`,
`_filament_row`, `_spool_row`, `_rows`, `_currency` and the result shape of
`spoolman_fetch`). Copyright (c) 2026 bloodf. The upstream MIT license is kept in
`LICENSE` next to this file.

Port: `packages/shared/src/orca-calculator/calculator-spoolman-rows.ts`.
Tests: `tests/unit/orca-ports/calculator-spoolman-rows.test.ts`.

## Deviations

- No I/O. The source fetches `/api/v1/info`, `/api/v1/setting/currency`,
  `/api/v1/filament` and `/api/v1/spool?allow_archived=true`. The port takes the
  decoded JSON bodies as a supplied snapshot. A missing currency setting (HTTP 404
  upstream) is supplied as `{ kind: 'not-found' }`. Transport errors, timeouts,
  redirects and the 20 MiB byte cap stay with the caller.
- Each snapshot carries a `{ farmId, serviceId }` source. Every row gets a
  `spoolman:<farm>:<service>:<filament|spool>:<id>` key, so equal Spoolman IDs from
  different farms or services never collide. Source IDs are limited to
  `[A-Za-z0-9._-]{1,128}`; anything else is refused (`invalid-source`).
- Field names are camelCase with explicit units: weights in grams
  (`weightGrams`, `initialWeightGrams`, `remainingWeightGrams`), prices in the
  snapshot `currency`. Missing or invalid price or weight is `null` (unknown), never 0.
- JSON numbers lose the int/float distinction in JavaScript: `1.0` is accepted as
  ID 1 where Python would skip it. IDs must be safe integers.
- Duplicate IDs are not merged or refused, matching the source.
- Refusal messages are pt-BR.

## Not claimed

No UI, runtime wiring or HTTP client. Behavior is shown only for the synthetic
fixtures in the test file.
