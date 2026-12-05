# Bounded review: browser and Connector current-role inventory grant boundary

## Verdict and revision

Reviewed revision `ce6cdec9ecc01f99daec23571c3a4966ed0e5dea` on branch
`orq/tpjl65/review-inventory-browser-grant-boundary-a1`, 2026-12-05. Only this
report was created. No product, test, configuration or authority change.

The two boundary claims hold on the code as integrated: a `viewer` cannot obtain
an expanded inventory grant, and a stale or revoked scope does not survive a
reconnect. Both hold by layered server-side enforcement plus a Connector that
refuses every observation, so today **no** role — including `operator`, `admin`
and `owner` — can obtain expanded rows. The expanded read path is mounted on
both ends and is inert end to end. Two enabled defects (F1, F2) block it, one
latent correctness defect (F3) would surface once they are fixed, and one
documentation hazard (F4) makes the mounted state easy to misread. No
unauthorized read, cross-farm or cross-assignment disclosure was demonstrated.

This review does not repeat or re-certify `expanded-inventory-role-carrier.md`,
`expanded-inventory-issuer-seam.md`, `expanded-inventory-attestation-review.md`,
`expanded-spool-role-foundation-review.md`,
`inventory-issuer-dispatcher-family-review.md`,
`browser-inventory-client-family-review.md`,
`integration-read-revocation-review.md`,
`spool-inventory-read-session-review.md`, `spool-service-binding-design.md`,
`assignment-status-withdrawal-review.md`, `legacy-safe-inventory-negotiation.md`
or `inventory-proof-contracts-family-review.md`. The two open findings in
`browser-inventory-client-family-review.md` about the read client's cached
actions and idle `state` getter were not re-verified here.

## Scope

In scope: the newly integrated browser grant carrier and picker mount, the
Connector current-role grant distribution and read channel mount, fresh
assignment and service binding, `viewer` denial, and scope lifetime across
reconnect. Reviewed commits include `0194a634`, `fd26819a`, `fba170e7`,
`02f00f0b` and `dfb29403`.

Out of scope: the legacy eight-row inventory summary, camera, pause, storage
writes, printer commands, the Integration API, and every surface already covered
by the reviews listed above.

## Method, navigation and evidence limits

- Gortex navigation was preferred and failed for this head: the daemon tracks
  only the primary checkout, reports a stale index, and two bounded queries
  (`gortex query symbol "expandedInventory" --index "$PWD" --limit 5`) ended
  with `search_symbols: context deadline exceeded`. No daemon, view or index was
  created. Fallback was bounded `rg`/`git grep` plus exact file ranges; the gap
  is that no graph-derived caller closure exists for this revision, so caller
  completeness rests on exhaustive text search of the named symbols.
- CodeGraph 1.6.2 is not initialized in this checkout and `.codegraph` is not
  gitignored, so indexing would have added untracked data to a review worktree.
  It was not initialized.
- No test, lint, typecheck or build was run. The worktree has no `node_modules`
  and `zod` is unresolvable, so any execution would have required a dependency
  install. All findings are static and are stated with read-only reproductions.
- No browser or E2E verification was performed. The owner's prohibition
  overrides the browser step of the `senior-frontend` skill, which was read for
  the UI part of this review.
- No additional reviewer family was used and no unavailable family was bypassed.

## Findings

### F1 — High — enabled defect: the Connector never answers the service challenge, and its own control handler withdraws inventory support when the challenge arrives

Actual caller path:

1. `apps/farm/server/services/signalling-runtime.ts:1026-1036` creates one
   issuance carrier for the transport, and `:1064-1072` sends exactly one
   `connector.inventory-service-challenge` to the bound Connector.
2. `packages/connector/src/webrtc/signalling-client-channel.ts:129-155` decodes
   that frame, verifies `control.transport_id` against its own transport
   (`:138-139`), requires `support-known` state (`:146-147`) and forwards it to
   `adapter.onControl`.
3. `packages/connector/src/runtime/agent.ts:1053-1061` is that adapter. It
   assigns `inventorySupportedTransport` only for `rtc.inventory-support` and
   sets it to `undefined` for every other control, including the challenge.
4. Nothing calls the responder's `respond`. `git grep -n "\.respond(" -- apps
packages` returns only `packages/connector/src/webrtc/configuration-session.ts`
   (unrelated) and `tests/unit/inventory-service-responder.test.ts`.
   `git grep -n "connector.inventory-service-proof" -- apps packages` returns
   only the server consumer at `signalling-runtime.ts:1084` and the protocol
   definitions, so no production code produces a proof.
5. The server consumes the carrier only on a proof frame
   (`signalling-runtime.ts:1087-1091`) and has no timeout that removes it; it is
   dropped when the transport disappears (`:1659-1665`).

Effect: issuance never completes, `mount.supported()`
(`agent.ts:954-957`) becomes false so the inventory data channel is never
created, and the transport's single attempt is consumed
(`signalling-runtime.ts:1012`, `apps/farm/server/utils/spool-read-issuer-runtime.ts:201-202`,
`apps/farm/app/utils/webrtc/authenticated-signalling-client.ts:329,351`).

This is enabled behavior, not an authorization hole: it fails closed. It matches
the staging comment at `agent.ts:1196-1197`.

Smallest responsible fix: handle `connector.inventory-service-challenge`
explicitly in `agent.ts:1053-1061` — keep `inventorySupportedTransport`, call
`inventoryResponder.respond(control.wire)` and send the resulting
`connector.inventory-service-proof`. `sendInventory` already exists at
`signalling-client-channel.ts:412-422`, but `ReadonlyInventoryAdapter`
(`signalling-client-channel.ts:10-12`) exposes only `onControl`, so the channel
must also hand a bound sender to the adapter. Two small edits, no new authority.

### F2 — High — enabled defect: the Connector dispatcher mount can never authenticate an observation

`packages/connector/src/runtime/agent.ts:986-991` builds every dispatcher with
`localCurrent: () => null`, annotated as "no trusted carrier yet".
`packages/connector/src/webrtc/inventory-read-dispatcher.ts:38-41` requires a
non-null local state, and
`packages/farm-protocol/src/expanded-inventory-attestation.ts:409-411` returns
null without one. The authenticator additionally requires a recorded challenge
and a `consumeChallenge` callback in local state
(`expanded-inventory-attestation.ts:413-427`), which no server control delivers.

Effect: even with a proof and a signed attestation, `open()` returns null and
the Connector closes expanded state only, leaving the base read-only session
intact. This is the second gate that must be removed before any role can read.

Smallest responsible fix: deliver the server-signed observation challenge record
over the authenticated signalling socket and return it from `localCurrent` with
its `consumeChallenge`; do not relax the authenticator.

### F3 — Medium — latent correctness defect, currently unreachable

`agent.ts:969-973` resolves the assignment for `open()` with
`config.assignments.find(farm_id, agent_id)` — the first match — and observes the
service for that assignment (`:981-985`, `:1000-1004`). For an agent with more
than one assignment, a read for any other assignment is refused because
`inventory-read-dispatcher.ts:44-52` compares the observed service against the
scope from local state (`expanded-inventory-attestation.ts:418,452`). It fails
closed, so it is not a disclosure; it becomes a functional defect once F1 and F2
are fixed.

Smallest responsible fix: resolve the assignment from the authenticated local
scope after `authenticateExpandedInventoryObservation` succeeds, instead of the
first config match.

### F4 — Low — documentation hazard on mounted code

The mounted primitives still declare themselves inactive:
`packages/connector/src/webrtc/inventory-service-responder.ts:74`,
`packages/connector/src/webrtc/inventory-read-dispatcher.ts:18`,
`packages/connector/src/webrtc/inventory-purpose-key-source.ts:46-51` and
`packages/farm-protocol/src/expanded-inventory-attestation.ts:400-401`. They are
mounted at `agent.ts:938-1009` and `signalling-runtime.ts:1026-1072`.

Effect: a reader of the primitives concludes nothing is mounted, while the real
state — mounted but inert — is visible only at the mount sites. No test covers
the agent mount: `git grep -ln "inventoryMount" -- tests` is empty, and every
`localCurrent` in tests is a fixture, not the agent's null.

Smallest responsible fix: state the mount site and the current refusal in those
headers, and add one agent-level test asserting the refusal.

### F5 — Low — accepted deviation from the design's server-side service resolution

The server does not resolve the service from its own state. The attestation takes
`service_id` from the Connector's signed statement
(`apps/farm/server/utils/spool-read-attestation-issuer.ts:210`), and the only
server-side equality check runs when the browser supplied a service
(`apps/farm/server/utils/spool-read-issuer-runtime.ts:226-227`, fed from
`signalling-runtime.ts:1035`). The wire field is optional
(`packages/farm-protocol/src/expanded-inventory-negotiation.ts:143`), and the
relay is documented in the protocol header.

Compensating controls: the browser client always sends a service
(`apps/farm/app/utils/webrtc/browser-inventory-read.ts:306-310`) and refuses a
grant whose service differs from the page's trusted live service (`:151-161`);
the Connector compares against its own current observation
(`inventory-read-dispatcher.ts:44-52`). A crafted frame that omits `service_id`
can therefore only obtain an attestation for the service the Connector currently
asserts for the same SQL-authorized assignment, and the browser read client then
refuses it. No cross-assignment or cross-service read follows.

Smallest responsible fix, if the design's stricter reading is wanted: drop
`.optional()` from `service_id` in `browser.inventory-request`. Independent
server-side resolution from authoritative state is a larger change.

### F6 — Accepted boundary, not a defect

Connector-side authentication does not compare `farm_role` against local state:
`boundObservationClaims`
(`expanded-inventory-attestation.ts:120-139`) omits the role, and
`authenticateExpandedInventoryObservation` compares only binding, scope and
challenge id (`:452-459`). The Connector cannot read farm authority, so it
relies on the server signature plus the claims schema, which admits only
`operator`, `admin` and `owner`. A server-side role error would not be detected
by the Connector. This is documented in the protocol header and is outside the
defect set for this scope.

## Boundary claims that hold

### A `viewer` cannot obtain expanded inventory reads

Enforced in five independent places, none of them UI:

1. The claims schema admits only `operator`, `admin`, `owner`
   (`expanded-inventory-attestation.ts:26`, used at `:37` and `:187`).
2. The SQL read denies a viewer for expanded reads:
   `apps/farm/server/storage/postgres-signalling-authorization.ts:405-414` filters
   roles to `owner/admin/operator` when `expandedSpoolRead` is set, and `:242-243`
   denies a viewer result.
3. The issuer re-reads authority and refuses any role outside the whitelist:
   `spool-read-attestation-issuer.ts:123-145`, role gate at `:134`.
4. The browser adapter builds no read tuple for a non-admitted role:
   `browser-inventory-read.ts:92-96,151-161`; the read client re-checks the role
   and expiry per tuple: `apps/farm/app/utils/spool-inventory-read-client.ts:180-188`.
5. The Connector refuses every observation today (F2).

Because of F1 and F2 the claim is currently vacuous: no role can read. The
denial itself is structural, not dependent on the inert path.

### Fresh assignment binding

The browser's assignment is a selector only
(`signalling-runtime.ts:1017-1025`, `spool-read-issuer-runtime.ts:92-93`). The
authoritative assignment comes from the SQL read, which requires the selector to
exist in the account's locked assignment set
(`postgres-signalling-authorization.ts:267-271`); the admission copies that set
(`spool-read-issuer-runtime.ts:149-160`). The issuer compares the Connector's
statement against the admitted assignment
(`spool-read-attestation-issuer.ts:118-122`) and re-reads authority at issue
time (`:123-145`). The Connector independently requires the scope's assignment to
be in its own assignment set
(`expanded-inventory-attestation.ts:141-155`).

### Service binding

The service identity is relayed from the Connector's signed current-service
statement and pinned by the browser's selection when present (F5). It is never
adopted as a new scope by the browser
(`browser-inventory-read.ts:149-161`), and the Connector binds it to its own
current observation, epoch and configuration revision
(`inventory-read-dispatcher.ts:44-52`).

### Stale or revoked scope cannot survive reconnect

- Browser client: the grant is valid only while the admitted binding object is
  identical and both expiries and the monotonic deadline hold
  (`authenticated-signalling-client.ts:369-383`, `:567-571`). Revocation happens
  on terminal (`:294-295`), on any unexpected control (`:260-262`), on a read
  scope mismatch (`:429-433`) and on a 5 s read timeout (`:441-444`); the closed
  latch at `:480` prevents a second attempt on that client, and a reconnect
  builds a new client.
- Browser view: the channel is detached with `null` when the transport closes
  (`apps/farm/app/composables/useFarmView.ts:71-76`), which the collector calls
  on every terminal (`apps/farm/app/utils/farm-view.ts:1091-1104`). The adapter
  bumps its transport generation and invalidates held rows on every attach
  (`browser-inventory-read.ts:209-221,242-269`).
- Server: one carrier per transport with no retry
  (`signalling-runtime.ts:1012,1048-1061`; `spool-read-issuer-runtime.ts:201-202,243-246`),
  the carrier is dropped when its transport no longer exists
  (`signalling-runtime.ts:1659-1665`), and the coordinator re-reads authority and
  closes on any mismatch (`apps/farm/server/services/signalling-coordinator.ts:802-827`).
- Connector: a dispatcher exists only for the current peer and live local state
  (`inventory-read-dispatcher.ts:38-41`), a new channel constructs a new
  negotiation instance (`packages/connector/src/webrtc/readonly-session.ts:533-583`),
  and the channel is created only while the peer is current, verified, supported
  and eligible (`packages/connector/src/webrtc/readonly-peer.ts:596-606`). An
  attestation is bound to `transport_id` and a binding digest, so replay on a new
  transport fails.

Residual, accepted: an already-issued attestation is not actively revoked by the
server. It dies at `min(claims.expires_at, statement.expires_at)` — capped by the
role observation window at `spool-read-attestation-issuer.ts:60,161` — or when
the transport closes. This is the documented outage bound, not a defect.

## Enabled versus inactive

| Item                                                   | State at this head                                                                                                                             |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Browser picker, read adapter, feed and view wiring     | Enabled and mounted (`fba170e7`); always refuses because no grant ever arrives                                                                 |
| Server issuance carrier, challenge and proof handling  | Enabled and config-gated by `inventoryPurpose`; reached, then waits forever for a proof                                                        |
| Connector responder, purpose key source, mount         | Enabled and config-gated by `config.expandedInventory`; the responder's `respond` has no caller and support is withdrawn on the challenge (F1) |
| Connector dispatcher                                   | Enabled but always refuses (`localCurrent: () => null`, F2)                                                                                    |
| Expanded inventory rows over the authenticated channel | Not delivered to any role                                                                                                                      |

## Not verified

- No runtime execution of the mounted path. The "never completes" conclusion
  rests on the absence of callers at this head, which is conclusive for the code
  but is not an executed observation.
- No test, lint, typecheck or build; no browser, simulator, hardware, Postgres,
  Go or RTSP run.
- The read client's cached-action and idle-`state` findings from
  `browser-inventory-client-family-review.md` remain open and were not
  re-verified, so the reconnect conclusion above is bounded to the adapter layer.
- No claim is made about surfaces outside the scope list, and no prior review is
  re-certified.

## Resources and cleanup

- Baseline: clean worktree (`git status --porcelain` empty), 223 GiB available at
  the final check.
- Created: this report, and the empty task directory
  `/home/cortexos/Developer/t3-cortexos/projects/Open3DFarmManager/.orq/tmp/review-inventory-browser-grant-boundary-a1`.
- No worktree, service, daemon, index, simulator, container, image, volume,
  network or dependency was created or started. No pre-existing resource was
  removed, and no other edit or untracked file was touched.
- Nothing to clean beyond the empty task directory, which is retained as the
  evidence location for this review.
