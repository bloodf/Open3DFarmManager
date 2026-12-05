# Cross-family review — public inventory purpose key metadata

Reviewed head: `b6aa09f8`. Verdict: **PASS (scoped units only)**, with one P2 and two P3
findings, and the limitations named in [Limitations](#limitations).

This review covers only the purpose key loader, the strict public metadata DTO, the
purpose-bound metadata factory, and the disabled metadata route with its runtime seam. It
does not certify the Connector purpose key source, the attestation issuer or the inventory
read dispatcher, which are reviewed elsewhere, and it does not certify the wider legacy
tree. It does not replace the pending broad periodic review, which remains outstanding, and
it does not change author-family evidence.

## Scope

| Unit                            | Commit(s)  | Source                                                                                                                                                                                                            | Contract test                                        |
| ------------------------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Purpose key loader              | `a3571622` | `apps/farm/server/utils/spool-read-purpose-key-loader.ts`                                                                                                                                                         | `tests/node/spool-read-purpose-key-loader.test.ts`   |
| Strict public metadata DTO      | `6df9e8cc` | `packages/farm-protocol/src/expanded-inventory-key-metadata.ts`                                                                                                                                                   | `tests/unit/expanded-inventory-key-metadata.test.ts` |
| Purpose-bound metadata factory  | `02ab7b3f` | `apps/farm/server/utils/spool-read-key-metadata.ts`                                                                                                                                                               | `tests/unit/spool-read-key-metadata.test.ts`         |
| Disabled route and runtime seam | `0d807047` | `apps/farm/server/api/rtc/inventory-key-metadata.get.ts`, `apps/farm/server/utils/spool-read-key-metadata-handler.ts`, `apps/farm/server/services/spool-read-key-metadata-runtime.ts`, `apps/farm/nuxt.config.ts` | `tests/unit/spool-read-key-metadata-handler.test.ts` |

No in-scope file differs between the commits above and the reviewed head.

## What was checked and what holds

### No signer, private key or operational configuration reaches the endpoint or an error

The handler returns only `result.wire` (`spool-read-key-metadata-handler.ts:15-20`), which is
the canonical encoding of the eight-field public DTO. No path, fingerprint, `kid`, private key
or loader reason can reach the body. Every other path — a throwing `config()`, a throwing
loader, a non-`available` status, an oversized wire — ends at `setResponseStatus(event, 503)`
with the constant body `{"error":"unavailable"}` (lines 21-25).

`SpoolReadPurposeKeyError` carries only one of eight fixed reasons and sets no `cause`
(`spool-read-purpose-key-loader.ts:46-64`); the factory discards the error entirely
(`spool-read-key-metadata.ts:87-90`). The loader's own test asserts that neither the temporary
directory nor the PKCS#8 value appears in `String(error)`, the serialized error or the stack
(`tests/node/spool-read-purpose-key-loader.test.ts:293-309`). `Cache-Control: no-store` and
`Content-Type: application/json` are set before the branch (handler lines 11-12).

### Single purpose, single key identity

`purpose` is a literal at all three layers: the DTO
(`expanded-inventory-key-metadata.ts:44`), the key file
(`spool-read-purpose-key-loader.ts:40`) and the loader configuration (line 26). The pin's
`purpose` is taken from the constant, never from input (line 241). `Config` is a discriminated
union whose disabled member is a strict object with no other keys (lines 34-37), so a disabled
configuration cannot smuggle a path, and `Enabled` is a `strictObject`, so an inline
`privateKeyPkcs8` is rejected as `config`.

Reuse of a key pinned for another purpose is refused from the configured fingerprint list
before the file is opened (line 178); the test proves the ordering with a nonexistent path.
The file must also agree with the independently configured issuer and key id (lines 204-205).

### Ed25519 public and private key match

The loader imports PKCS#8 as a non-extractable `['sign']` key and the configured SPKI as a
non-extractable `['verify']` key (lines 216-229), then signs a fixed domain-separated challenge
and verifies it with the configured public key (lines 233-238). A consistent pin for a
different key pair therefore fails `key`. The SPKI fingerprint must equal `publicFingerprint`
(lines 176-177), and `publicKeySpki` must round-trip canonically at 44 bytes (lines 169-174).
The factory additionally verifies one signature against both the metadata public key and
`pin.publicKey` (`spool-read-key-metadata.ts:63-77`), so published metadata, configuration and
key file must all describe the same key pair. The loader test asserts `extractable === false`,
usages `['sign']`, and that exporting the signing key rejects.

### 2 KiB wire bound before parsing

`MAX_EXPANDED_INVENTORY_KEY_METADATA_BYTES` is 2048
(`expanded-inventory-key-metadata.ts:20`). `decodeExpandedInventoryKeyMetadata` rejects on both
`wire.length` and the UTF-8 byte length before calling `parseBoundedJson` (lines 68-74), so the
bound precedes any JSON parsing or key import. `encodeExpandedInventoryKeyMetadata` re-decodes
its own output (lines 88-92) and the handler re-checks the encoded length before returning
(handler lines 15-19). The tests cover an oversize ASCII wire and a multibyte wire that is under
2048 characters but over 2048 bytes. The private key file has its own separate 4096-byte bound
(`spool-read-purpose-key-loader.ts:20`), which is a different artifact.

### Trusted-configuration expiry and TTL

`not_after > not_before` and `not_after - not_before <= 90 days`
(`expanded-inventory-key-metadata.ts:22`, 54-59), and both timestamps must be non-negative safe
integers (line 24). `isExpandedInventoryKeyMetadataCurrent` is `[not_before, not_after)` with no
grace and rejects any non-safe-integer clock (lines 95-104). The factory checks currentness
before loading and again after loader I/O without extending the deadline
(`spool-read-key-metadata.ts:44-49`, 78-85). No renewal or rotation path exists; renewal is a
new explicit enrollment. `no-store` keeps a cached response from outliving the window.

### Missing or disabled configuration: zero I/O and 503

The loader returns a frozen `{ status: 'disabled' }` before any digest, key import or
filesystem call (lines 162-165); its test asserts zero `digest` and zero `importKey` calls, and
that a disabled object carrying a path is a `config` error. The factory returns a closed reader
with no loader, clock or crypto call (`spool-read-key-metadata.ts:26-27`), asserted for all
three. The runtime seam answers `unavailable` for anything that is not exactly
`{ enabled: true, keyConfig, metadata }`, before the factory is constructed
(`spool-read-key-metadata-runtime.ts:8-19`). The handler answers 503 for `undefined`,
`{ enabled: false }` and `{ enabled: 'true' }` with no loader or crypto call. The repository
defaults are disabled with empty identity fields (`nuxt.config.ts:36-58`), so no path or key
material is present in the repository.

### One normalized endpoint

A single GET route returns one canonical wire computed once per factory, with no per-request
variation and no input taken from the request URL, issuer, path or role. The handler test sends
`?issuer=attacker&path=secret&role=owner` and asserts the body contains none of `secret`,
`private`, `attacker`, `owner` or `pkcs8`. Every failure mode shares one status and one body.

### No role grant and no unconfigured Connector pin

The DTO is a `strictObject` of exactly eight fields
(`expanded-inventory-key-metadata.ts:40-53`) with no role, command flag, trust flag or key-set
array. The tests reject `farm_role`, `commands_enabled`, `issuer_keys`, `kid`, `private_key`,
`trust_from_browser`, an unknown field, an array wrapper and a legacy `TrustedIssuerKey` entry.
The schema literal differs from the trusted-key-set schema, and the module states that parsing
grants no trust. No consumer of the HTTP route exists at this head.

### No exposure through Nuxt runtime configuration

`spoolReadKeyMetadata` is a direct child of `runtimeConfig` (`nuxt.config.ts:35-58`), not of
`runtimeConfig.public`, so it stays server-only, and the route reads it through the
server-side `useRuntimeConfig()`. That route is its only reader in the repository; no
provisioning, key generation or activation code exists.

### The contract tests do not hide wrong key, purpose or expiry errors

Wrong key is exercised by a real signature verification, not by a mock assertion: a different
SPKI in the metadata, and a different `pin.publicKey`, both fail on `crypto.subtle.verify`.
Wrong purpose is rejected at the DTO, file, configuration and pin level. Expiry is exercised
with `not_after` equal to the current clock, a clock past `not_after`, `NaN`, `Infinity`, a
fractional clock, a clock before `not_before`, and a re-check after loader I/O. No assertion in
the four files passes vacuously.

## Findings

### P2 — the mounted endpoint does not inherit the factory's permanent latch or monotonic-clock guard

`apps/farm/server/services/spool-read-key-metadata-runtime.ts:20-24` constructs a new factory on
every request, so the two safety properties the factory implements and its test asserts are
scoped to a single factory instance and do not hold for the mounted route.

`createSpoolReadKeyMetadata` latches `failed` on any failure (`spool-read-key-metadata.ts:87-90`)
and keeps `previous` to reject a backward wall clock (lines 35, 44-49, 78-85). Both are
per-instance state. A throwaway probe against the real modules, run outside the repository,
measured:

| Sequence                                                             | Result        |
| -------------------------------------------------------------------- | ------------- |
| One factory, clock steps backward inside it                          | `unavailable` |
| Two endpoint reads, loader fails on the first, healthy on the second | `available`   |
| Two endpoint reads, clock steps backward between them                | `available`   |

Consequences:

- `tests/unit/spool-read-key-metadata.test.ts` asserts "permanently closes" and the backward
  clock rejection against one factory, so the tested property is not the property the route has.
- A wall-clock rollback into the validity window is not detected at the endpoint.
- Each request re-encodes the metadata, re-imports the public key and reads the private key
  file twice. The probe counted five real key-file loads across two endpoint reads and one
  factory creation.

Impact is bounded: the route is disabled by default and unreachable without a complete valid
configuration, and the published wire carries explicit `not_before` and `not_after`, so a server
clock rollback does not by itself let a Connector accept an expired key. The defect is the
divergence between the asserted contract and the mounted behaviour, and it should be closed
before the route is enabled. A per-configuration memoized factory in the runtime seam would make
both properties process-scoped.

### P3 — the cross-purpose reuse check is optional configuration

`apps/farm/server/utils/spool-read-purpose-key-loader.ts:32` declares
`otherPurposeFingerprints` as `.optional()`. When an operator omits it, no cross-purpose reuse
check runs, so single-purpose isolation rests on the issuer, key id, public key and fingerprint
binding alone. The repository default is an explicit empty array (`nuxt.config.ts:46`), but the
schema does not require an operator to state it.

### P3 — the loader does not enforce the Ed25519 SPKI prefix

The protocol module validates the twelve-byte Ed25519 SubjectPublicKeyInfo prefix
(`expanded-inventory-key-metadata.ts:25-38`), while the loader accepts any canonical 44-byte
value (`spool-read-purpose-key-loader.ts:169-174`) and relies on `crypto.subtle.importKey`
rejecting a non-Ed25519 structure (lines 223-232). The outcome is fail-closed, but the two
validators for the same artifact have diverged.

## Observations

1. **The global database gate can answer before this handler.** `databaseGateBlocks` blocks
   every non-exempt path while the database is not serving, so the uniform 503 JSON is reached
   only in the serving phase. The gate's own answer is a generic service-unavailable response,
   so nothing leaks; this is pre-existing behaviour outside this diff.
2. **The commit message of `6df9e8cc` is stale at this head.** It states that no route or loader
   uses the new DTO, while `packages/connector/src/webrtc/inventory-purpose-key-source.ts`
   imports it. That file is outside this review's scope and is not certified here.

## Inactive status

- No key is provisioned and no configuration is activated. The repository default is
  `enabled: false` (`nuxt.config.ts:37`) with `keyConfig.enabled: false` (line 39).
- The route is mounted and answers 503 for every request at the default configuration.
- `loadSpoolReadPurposeKey`, `createSpoolReadKeyMetadata` and `readSpoolReadKeyMetadata` have
  no production caller other than this disabled route.

## Limitations

- Scope is the four units above. The Connector purpose key source, the attestation issuer and
  the inventory read dispatcher were not reviewed here; they are assigned elsewhere.
- This limited independent review does not replace the pending broad periodic review, which
  remains outstanding, and it does not change author-family evidence.
- The four owned contract tests were executed at this head and passed. They were read as the
  literal contract. No source or test file was modified.
- No lint, typecheck or build was run; the native gate owns those.
- No integration, Postgres, security, journey, browser or acceptance suite was run. Those
  remain held.
- The P2 evidence comes from a throwaway probe that imported the real modules and injected the
  loader and the clock through the existing options seam. It was not added to the repository.

## Method

Each in-scope source file was read in full, together with the primitives they share
(`expanded-inventory-attestation.ts`, `trusted-keys.ts`, `canonical.ts`, `encoding.ts`,
`json.ts`, `browser-device-proof.ts`) and the two server middleware files that could intercept
the route. The four owned contract tests were read in full. Executing them required a minimal
dependency install outside the repository at the pinned versions, because the checkout had no
installed dependencies; that install and its temporary link were removed afterwards. Commit
ancestry was checked to confirm that no in-scope file changed between the reviewed commits and
the head.
