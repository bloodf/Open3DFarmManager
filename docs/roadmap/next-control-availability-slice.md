# Next slice: read-only control availability reasons

Tracks the shared control foundation gap in #1129. This slice is product read-only: it explains why a control is unavailable on the printer detail page. It adds no command, capability, protocol, scope, default, automatic action or eligibility change.

## Current state (grounded)

- The generic guard `controlActionAvailability` in `apps/farm/app/utils/farm-control.ts` returns `{ available: false, reason }` with a pt-BR reason for every blocked case: read-only Kobra X, control not enabled, assignment or Connector not active, no approved device key, no live authenticated connection (also for historical observations), stale observation, action not advertised, and printer state incompatible with the action.
- The printer detail page `apps/farm/app/pages/impressoras/[printerKey].vue` wraps that guard in `availability(action)`, which also returns `Impressora não carregada.` when the row is not loaded.
- Reasons are rendered only for some controls: the motion, extrude, timelapse, queue, G-code, macro, temperature, emergency stop, exclude-object, power and service controls, and the print-file and filament controls. Their pattern is `aria-describedby` pointing at a visible help paragraph, as in `apps/farm/app/components/PrinterControls.vue`.
- Three controls on the same page are disabled from `availability(...)` but show no reason, so the operator sees a dead button with no explanation:
  - `Referenciar todos os eixos` (`home`), around `[printerKey].vue:1178`, inside the Creality detail block.
  - `Ligar ventoinha a 100%` / `Desligar ventoinha` (`set_fan`), around `[printerKey].vue:1344`.
  - `Ligar luz` / `Desligar luz` (`set_light`), around `[printerKey].vue:1362`.
- The `Pausar impressão` detail button (`pause`), around `[printerKey].vue:1157`, has the same gap.

## Slice

Show the existing guard reason, in pt-BR, as visible read-only help for these four disabled controls on the printer detail page, linked with `aria-describedby` in the same way as `PrinterControls.vue`. Nothing else changes: the enabled and disabled decision still comes only from `availability(...)`.

Out of scope:

- replay grams, the feeder inlet flag, uncertain-outcome recovery and history;
- new commands, capabilities, protocol fields, scopes, temperature or fan defaults, automatic actions or eligibility changes;
- the farm-page pause dialog in `apps/farm/app/utils/farm-pause.ts`, which already shows its own reasons;
- browser, e2e, hardware or PostgreSQL qualification.

## Gaps that stay open

- **Unknown state:** the generic guard has no separate "unknown" reason. Missing or historical observations map to `Não há conexão direta ao vivo.` and old ones to `O estado da impressora está desatualizado.`. This slice does not add a new unknown state.
- **Unsupported state:** `A ação não é suportada por esta impressora.` is reachable only when the snapshot advertises controls without the action. The three detail buttons are rendered only when `state.controls` includes their action, so this reason is not reachable from them. It stays in the guard for other callers.
- **Pause readiness:** the farm-page pause dialog already documents that the page does not know the Connector's pause readiness. That remains a server-side signal gap and is not part of this slice.

## Literal cases for the change

Mocked by a row with a live, non-stale observation and an approved, selected device key unless stated otherwise. Each case must be asserted in the unit test that exercises the guard (`tests/unit/farm-control-ui.test.ts`), not only in the page:

| Case                                        | Input                                      | Expected visible text                                                                                                                                                                      |
| ------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Allowed                                     | `home` advertised, printer idle, live row  | No reason; button enabled                                                                                                                                                                  |
| Blocked: no live connection                 | connection `closed`                        | `Comando indisponível. Não há conexão direta ao vivo.` (`home`, `set_fan` and `set_light` have no entry in `ACTION_NOUNS`, so the guard uses the `Comando` fallback; `pause` uses `Pausa`) |
| Blocked: stale                              | observation older than the freshness bound | `…O estado da impressora está desatualizado.`                                                                                                                                              |
| Blocked: read-only printer                  | Kobra X key                                | `…operam somente em leitura; comandos não são qualificados para este dispositivo.`                                                                                                         |
| Row not loaded (page helper, not the guard) | `row` missing                              | `Impressora não carregada.`                                                                                                                                                                |

Exact noun prefixes come from `ACTION_NOUNS` and the generic `Comando` fallback in `farm-control.ts`. Use the strings the guard already returns; do not add new copy. The row-not-loaded case is produced by `availability(...)` on the page and needs a page-level assertion, not a guard unit case.

## Acceptance

- Each of the four controls shows its guard reason when disabled and no reason when enabled.
- Every reason is linked from its button with `aria-describedby`, and the button keeps `aria-disabled` so it stays focusable.
- Copy is pt-BR and follows [UI glossary](../UI-GLOSSARY.md).
- The unit cases above pass as exact-file tests. Lint, typecheck and build are the gate's job.

## Source map

- Guard and reasons: `apps/farm/app/utils/farm-control.ts`
- Caller and detail buttons: `apps/farm/app/pages/impressoras/[printerKey].vue`
- Accessible pattern to mirror: `apps/farm/app/components/PrinterControls.vue`
- Pause dialog boundary (out of scope): `docs/FARM-PAUSE-UI-CHECKPOINT.md`
- Unit coverage of the guard: `tests/unit/farm-control-ui.test.ts`
