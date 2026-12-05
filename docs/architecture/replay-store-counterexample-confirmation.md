# Replay attempt store counterexample confirmation

Verdict: **all three review findings confirmed** against the production store. The store stays inactive and NOT QUALIFIED. This confirmation changes no source, test or assertion and grants no send, retry or release authority.

Subject: [the durable replay store review](durable-replay-store-review.md) (`87ec0645`). The reviewer's scratch reproduction was not retained, so these counterexamples were rebuilt and rerun.

## Baseline

| Item                                               | Value                                                                |
| -------------------------------------------------- | -------------------------------------------------------------------- |
| Checkout HEAD                                      | `6bf41250817fee639b5cf795d3fc761a812db98e`                           |
| `apps/farm/app/utils/replay-attempt-store.ts` blob | `2805bcc2a874b10857c10f965cd05adde55b60f8` (last changed `24696094`) |
| Store file SHA-256                                 | `4d58a6f93bed9c9c33aa146c1fda4f82aff20061bb8f8b0bb5fae7c29087d7e9`   |
| `tests/unit/replay-attempt-store.test.ts` blob     | `3385bb29860461395ae01f7bb0ca2200e62312a4`                           |
| Runtime                                            | Node v24.22.2, Vitest 5.1.2, zod 4.6.7 (existing root dependencies)  |

## Method

- The probe imports `createReplayAttemptStore` from the path in `REPLAY_STORE_SOURCE` and calls only its public API: `persistReplayAttempt`, `loadReplayAttempts`, `recordReplayEvidence` and `recordReplayInspection`.
- Storage is the controlled transaction adapter from `tests/unit/replay-attempt-store.test.ts`. The probe config reads that adapter's text from the test file at run time and only erases TypeScript types. Writes become visible only at transaction commit. No adapter was written for the probe.
- The late-mutation cases pass a context, attempt or receipt object to the store, then mutate the **same object** in place before the transaction runs. This is how a reactive session object behaves during an account switch. Account switches change `account_id` and `key_id` together, because each account signs with its own key. No trusted callback was forged.
- Each case prints the expected contract behavior and the observed result. The probe assertions encode the **observed defect**, so a passing probe means the defect reproduced. A fixed store makes the corresponding case fail.
- The probe is retained outside the repository, with its config, runner, baseline and literal stdout, for the coordinator to rerun against the same blob.

## Results

Run result: `Test Files 1 passed (1)`, `Tests 6 passed (6)`, exit code 0. The literal lines below come from the retained stdout. Account `1111…` is principal A, account `3333…` is principal B.

### Finding 1: late caller-object mutation crosses the principal partition — CONFIRMED

`transact` runs the guard against a parsed snapshot, but the update closures match rows against the caller's original objects after `await open()`.

1a. Evidence. A direct call with A's context and B's attempt is rejected. The same call with A's context and A's attempt, followed by mutating both objects to B, commits evidence on B's row. A's row is unchanged.

```text
1a.direct recordReplayEvidence(ctx=A, attempt=B)
  EXPECTED: {"status":"rejected"}
  ACTUAL:   {"status":"rejected","error":"Replay attempt storage unavailable or invalid"}
1a.late recordReplayEvidence(ctx=A,attempt=A) then mutate to B
  EXPECTED: {"status":"rejected"}
  ACTUAL:   {"status":"resolved"}
1a.after A rows
  EXPECTED: "A evidence null"
  ACTUAL:   {"status":"available","records":[{"account":"11111111-1111-4111-8111-111111111111","cmd_id":"aaaaaaaa-1111-4111-8111-111111111111","evidence":null,"receipt":null}]}
1a.after B rows
  EXPECTED: "B evidence null (A caller must not write B)"
  ACTUAL:   {"status":"available","records":[{"account":"33333333-3333-4333-8333-333333333333","cmd_id":"bbbbbbbb-3333-4333-8333-333333333333","evidence":{"outcome":"outcome-unknown","claimed_at":10,"finished_at":20},"receipt":null}]}
```

1b. Receipt. A direct inspection with A's context and a receipt for B's attempt is rejected. The same call, followed by mutating the context object to B, commits the receipt on B's row.

```text
1b.direct recordReplayInspection(ctx=A, receipt for B attempt)
  EXPECTED: {"status":"rejected"}
  ACTUAL:   {"status":"rejected","error":"Replay attempt storage unavailable or invalid"}
1b.late recordReplayInspection(ctx=A, same receipt) then mutate ctx to B
  EXPECTED: {"status":"rejected"}
  ACTUAL:   {"status":"resolved"}
1b.after B rows
  EXPECTED: "B receipt null"
  ACTUAL:   {"status":"available","records":[{"account":"33333333-3333-4333-8333-333333333333","cmd_id":"bbbbbbbb-3333-4333-8333-333333333333","evidence":{"outcome":"outcome-unknown","claimed_at":10,"finished_at":20},"receipt":{"inspection_id":"11111111-1111-4111-8111-111111111111","cmd_id":"bbbbbbbb-3333-4333-8333-333333333333"}}]}
```

1c. Load. A direct load for A returns only A's row. The same call, followed by mutating the context to B, returns B's row.

```text
1c.direct loadReplayAttempts(ctx=A)
  EXPECTED: "only A records"
  ACTUAL:   {"status":"available","records":[{"account":"11111111-1111-4111-8111-111111111111","cmd_id":"aaaaaaaa-1111-4111-8111-111111111111","evidence":null,"receipt":null}]}
1c.late loadReplayAttempts(ctx=A) then mutate ctx to B
  EXPECTED: "only A records or unavailable"
  ACTUAL:   {"status":"available","records":[{"account":"33333333-3333-4333-8333-333333333333","cmd_id":"bbbbbbbb-3333-4333-8333-333333333333","evidence":null,"receipt":null}]}
```

1d. Guard bypass. B's partition holds only a row under epoch `stale`, so a direct load for B under `session-1` fails closed. A load that starts as A and is mutated to B's stale context returns B's stale row, because the guard only ran for A.

```text
1d.direct loadReplayAttempts(ctx=B session-1) with stale B row
  EXPECTED: {"status":"resolved","value":{"status":"unavailable"}}
  ACTUAL:   {"status":"resolved","value":{"status":"unavailable"}}
1d.late loadReplayAttempts(ctx=A) then mutate ctx to B/stale
  EXPECTED: "only A records"
  ACTUAL:   {"status":"available","records":[{"account":"33333333-3333-4333-8333-333333333333","cmd_id":"bbbbbbbb-3333-4333-8333-333333333333","evidence":null,"receipt":null}]}
```

### Finding 2: in-progress unknown evidence blocks later terminal evidence — CONFIRMED

An attempt prepared as `pending` accepts `outcome-unknown` evidence with `finished_at: null`. Evidence is write-once, so the later finished unknown, the later `applied` result and the receipt are all refused. A persist far past retention leaves the row unresolved and unexpired. This fails closed, but the hold can never resolve.

```text
2.record in-progress unknown {finished_at:null}
  EXPECTED: {"status":"resolved"}
  ACTUAL:   {"status":"resolved"}
2.later outcome-unknown finished_at=20
  EXPECTED: {"status":"resolved"}
  ACTUAL:   {"status":"rejected","error":"Replay attempt storage unavailable or invalid"}
2.later applied finished_at=20
  EXPECTED: {"status":"resolved"}
  ACTUAL:   {"status":"rejected","error":"Replay attempt storage unavailable or invalid"}
2.receipt after null-finish evidence
  EXPECTED: {"status":"resolved"}
  ACTUAL:   {"status":"rejected","error":"Replay attempt storage unavailable or invalid"}
2.rows after persist at now=100000000
  EXPECTED: "CMD_A advances to terminal evidence or receipt"
  ACTUAL:   {"status":"available","records":[{"account":"11111111-1111-4111-8111-111111111111","cmd_id":"aaaaaaaa-1111-4111-8111-111111111111","evidence":{"outcome":"outcome-unknown","claimed_at":10,"finished_at":null},"receipt":null},{"account":"11111111-1111-4111-8111-111111111111","cmd_id":"cccccccc-1111-4111-8111-111111111111","evidence":null,"receipt":null}]}
```

### Finding 3: a resolved, expired stale-context row guards a new context — CONFIRMED

A row under `session-1` is resolved by `applied` evidence finished at 20. At `now = 60,000,020`, 100 retention periods later, every `session-2` operation stays unavailable and the resolved row is still stored. A write under the stale `session-1` context at the same time succeeds. By code inspection its expiry pass deletes the old row, but the write adds a new unresolved `session-1` row; the probe observed only the success and the still-unavailable `session-2` load. `session-2` therefore stays unavailable. The review described the stale write as the only escape. The probe shows that it is no escape at all, because every successful stale write leaves another unresolved stale row. Reusing an existing identical `cmd_id` returns before expiry runs.

```text
3.persist new attempt under session-2, now=resolved+60000000
  EXPECTED: {"status":"resolved"}
  ACTUAL:   {"status":"rejected","error":"Replay attempt storage unavailable or invalid"}
3.load session-2
  EXPECTED: {"status":"resolved","value":{"status":"available","records":[]}}
  ACTUAL:   {"status":"resolved","value":{"status":"unavailable"}}
3.load session-2 again (no time-based escape)
  EXPECTED: "available"
  ACTUAL:   {"status":"resolved","value":{"status":"unavailable"}}
3.stale row still present under session-1
  EXPECTED: "expired/evicted"
  ACTUAL:   {"status":"available","records":[{"account":"11111111-1111-4111-8111-111111111111","cmd_id":"aaaaaaaa-1111-4111-8111-111111111111","evidence":{"outcome":"applied","claimed_at":10,"finished_at":20},"receipt":null}]}
3.write under stale session-1 at same now (expiry runs, but adds a session-1 row); then load session-2
  EXPECTED: "session-2 available"
  ACTUAL:   {"escape":{"status":"resolved"},"afterEscape":{"status":"unavailable"}}
```

## Rerun

The retained probe directory holds `replay-store-counterexamples.probe.ts`, `vitest.probe.config.ts`, `run.sh`, `baseline.txt`, `stdout.txt` and `exit-code.txt`. It uses the existing root dependencies, installs nothing and writes no `node_modules` cache: `fsModuleCache` is off, `cacheDir` is under `ORQ_TMP`, and the config loads with the native loader.

```sh
export ORQ_TMP=<writable temp dir>
REPLAY_STORE_SOURCE=<checkout>/apps/farm/app/utils/replay-attempt-store.ts \
DEPS_NODE_MODULES=<root>/node_modules \
ORQ_TMP="$ORQ_TMP" \
<probe dir>/run.sh
```

`REPLAY_STORE_TEST` overrides the adapter source. It defaults to `<checkout>/tests/unit/replay-attempt-store.test.ts`, derived from `REPLAY_STORE_SOURCE`. The runner prints the SHA-256 of both files first, so a rerun shows which blob it exercised. `6 passed` means every counterexample still reproduces.

## Limitations

- The controlled adapter models the commit boundary only. Its `getAll` resolves in a microtask after `open`. A real IndexedDB also completes `open` and the read asynchronously, so the window for a late mutation exists there too. This probe makes no claim about real-browser timing or durability.
- No browser, Playwright, journey, e2e, integration, acceptance or full unit suite ran. No production importer exists, so no production caller was exercised.
- Findings 2 and 3 fail closed. They block activation, not safety. Finding 1 is the only partition breach.
