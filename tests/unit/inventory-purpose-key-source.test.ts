// SPDX-License-Identifier: AGPL-3.0-or-later
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createInventoryPurposeKeySource,
  type InventoryPurposeKeyContext,
} from '../../packages/connector/src/webrtc/inventory-purpose-key-source.ts'
import {
  EXPANDED_INVENTORY_PURPOSE,
  expandedInventoryBindingDigest,
  signExpandedInventoryAttestation,
  verifyExpandedInventoryAttestation,
  type ExpandedInventoryCurrentAuthority,
} from '../../packages/farm-protocol/src/expanded-inventory-attestation.ts'
import {
  encodeExpandedInventoryKeyMetadata,
  EXPANDED_INVENTORY_KEY_METADATA_SCHEMA,
} from '../../packages/farm-protocol/src/expanded-inventory-key-metadata.ts'
import { base64url } from '../../packages/farm-protocol/src/encoding.ts'
import { canonicalize } from '../../packages/farm-protocol/src/canonical.ts'
import { assignmentSetDigest } from '../../packages/farm-protocol/src/rtc-assignment-set.ts'
import { RtcSessionBindingV2 } from '../../packages/farm-protocol/src/rtc-session-binding.ts'

const origin = 'https://enrolled.example'
const path = '/.well-known/inventory-purpose-key'
const url = origin + path
const sources: ReturnType<typeof createInventoryPurposeKeySource>[] = []
beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.reject(new Error('Unexpected network'))),
  )
})
afterEach(() => {
  for (const source of sources.splice(0)) source.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
function response(wire: string, init: ResponseInit = {}, responseUrl = url) {
  const result = new Response(wire, {
    headers: { 'content-type': 'application/json' },
    ...init,
  })
  Object.defineProperty(result, 'url', { value: responseUrl })
  return result
}
async function fixture() {
  const keys = await crypto.subtle.generateKey('Ed25519', false, [
    'sign',
    'verify',
  ])
  const metadata = {
    schema: EXPANDED_INVENTORY_KEY_METADATA_SCHEMA,
    v: 1,
    purpose: EXPANDED_INVENTORY_PURPOSE,
    issuer: 'inventory-issuer',
    key_id: 'inventory-key',
    public_key_spki: base64url(
      new Uint8Array(await crypto.subtle.exportKey('spki', keys.publicKey)),
    ),
    not_before: 1_000,
    not_after: 61_000,
  }
  const context: InventoryPurposeKeyContext = {
    enrollment: {
      authenticated: true,
      enabled: true,
      origin,
      issuer: metadata.issuer,
      revision: 1,
      expiresAt: 60_000,
    },
    configuration: {
      enabled: true,
      purpose: EXPANDED_INVENTORY_PURPOSE,
      issuer: metadata.issuer,
      key_id: metadata.key_id,
      revision: 1,
      expiresAt: 50_000,
      ttlMs: 10_000,
    },
    bindingExpiresAt: 40_000,
  }
  let wall = 1_000
  let monotonic = 0
  let send = () =>
    Promise.resolve(response(encodeExpandedInventoryKeyMetadata(metadata)))
  const transport = vi.fn<typeof fetch>(async (input, init) => {
    expect(input).toBe(url)
    expect(init).toMatchObject({
      method: 'GET',
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
    })
    return send()
  })
  const source = createInventoryPurposeKeySource({
    metadataPath: path,
    fetch: transport,
    clock: { sample: () => ({ wall, monotonic }) },
    timeoutMs: 100,
  })
  sources.push(source)
  return {
    source,
    context,
    metadata,
    keys,
    transport,
    send(fn: typeof send) {
      send = fn
    },
    time(w: number, m = w - 1_000) {
      wall = w
      monotonic = m
    },
    enable() {
      expect(source.update(context)).toBe(true)
    },
  }
}

describe('inactive inventory purpose key source', () => {
  it('starts disabled with zero fetch/import and rejects metadata, legacy keys and incomplete trust', async () => {
    const f = await fixture()
    const imports = vi.spyOn(crypto.subtle, 'importKey')
    expect(await f.source.refresh()).toBeNull()
    for (const input of [
      f.metadata,
      { keys: [f.metadata] },
      {
        ...f.context,
        enrollment: { ...f.context.enrollment, authenticated: false },
      },
      {
        ...f.context,
        configuration: { ...f.context.configuration, enabled: false },
      },
      {
        ...f.context,
        configuration: { ...f.context.configuration, purpose: 'commands' },
      },
      { ...f.context, enrollment: undefined },
    ]) {
      expect(f.source.update(input)).toBe(false)
      expect(await f.source.refresh()).toBeNull()
    }
    expect(f.transport).not.toHaveBeenCalled()
    expect(imports).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([
    'https://other.example/key',
    '//other.example/key',
    '/a/../key',
    '/%2e/key',
    '/key?q=x',
    '/key#x',
    '/a\\key',
    '/a//key',
    '/' + 'a'.repeat(256),
  ])('rejects non-normalized or arbitrary metadata path %s', (metadataPath) => {
    expect(() => createInventoryPurposeKeySource({ metadataPath })).toThrow()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('returns an immutable current Ed25519 verify pin with finite TTL and no automatic refresh', async () => {
    const f = await fixture()
    f.enable()
    const lease = await f.source.refresh()
    expect(lease).not.toBeNull()
    expect(lease?.expiresAt).toBe(11_000)
    expect(Object.isFrozen(lease)).toBe(true)
    expect(Object.isFrozen(lease?.pin)).toBe(true)
    expect(lease?.pin.publicKey.type).toBe('public')
    expect(lease?.pin.publicKey.algorithm.name).toBe('Ed25519')
    expect(lease?.pin.publicKey.usages).toEqual(['verify'])
    expect(f.source.current()).toBe(lease)
    f.time(11_000)
    expect(lease?.isCurrent()).toBe(false)
    expect(f.source.current()).toBeNull()
    expect(f.transport).toHaveBeenCalledTimes(1)
  })

  it.each(['metadata', 'configuration', 'enrollment', 'binding'] as const)(
    'never outlives the %s budget',
    async (budget) => {
      const f = await fixture()
      if (budget === 'metadata') f.metadata.not_after = 2_000
      if (budget === 'configuration') f.context.configuration.expiresAt = 2_000
      if (budget === 'enrollment') f.context.enrollment.expiresAt = 2_000
      if (budget === 'binding') f.context.bindingExpiresAt = 2_000
      f.enable()
      const lease = await f.source.refresh()
      expect(lease?.expiresAt).toBe(2_000)
      f.time(2_000)
      expect(f.source.current()).toBeNull()
    },
  )

  it.each([
    { purpose: 'commands' },
    { key_id: 'other' },
    { issuer: 'other' },
    { not_after: 1_000, not_before: 0 },
    { not_before: 2_000 },
    { extra: true },
    { public_key_spki: 'invalid' },
  ])('rejects strict metadata before importing: %j', async (patch) => {
    const f = await fixture()
    f.enable()
    f.send(async () => response(canonicalize({ ...f.metadata, ...patch })))
    const imports = vi.spyOn(crypto.subtle, 'importKey')
    expect(await f.source.refresh()).toBeNull()
    expect(imports).not.toHaveBeenCalled()
  })

  it.each(['redirect', 'offorigin', 'status', 'type', 'length'] as const)(
    'rejects %s without fallback or import',
    async (failure) => {
      const f = await fixture()
      f.enable()
      const r = response(
        encodeExpandedInventoryKeyMetadata(f.metadata),
        failure === 'status' ? { status: 503 } : {},
        failure === 'offorigin' ? 'https://other.example/key' : url,
      )
      if (failure === 'redirect')
        Object.defineProperty(r, 'redirected', { value: true })
      if (failure === 'type') r.headers.set('content-type', 'text/html')
      if (failure === 'length') r.headers.set('content-length', '2049')
      f.send(async () => r)
      const imports = vi.spyOn(crypto.subtle, 'importKey')
      expect(await f.source.refresh()).toBeNull()
      expect(imports).not.toHaveBeenCalled()
      expect(f.transport).toHaveBeenCalledTimes(1)
    },
  )

  it('bounds streamed bytes before decode/JSON/import even across chunk boundaries', async () => {
    const f = await fixture()
    f.enable()
    const cancel = vi.fn()
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new Uint8Array(2_000))
        c.enqueue(new Uint8Array(49))
      },
      cancel,
    })
    const r = new Response(body, {
      headers: { 'content-type': 'application/json' },
    })
    Object.defineProperty(r, 'url', { value: url })
    f.send(async () => r)
    const imports = vi.spyOn(crypto.subtle, 'importKey')
    expect(await f.source.refresh()).toBeNull()
    expect(imports).not.toHaveBeenCalled()
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  it('rejects invalid UTF-8 and noncanonical JSON without importing', async () => {
    const f = await fixture()
    f.enable()
    const imports = vi.spyOn(crypto.subtle, 'importKey')
    f.send(async () =>
      response(' ' + encodeExpandedInventoryKeyMetadata(f.metadata)),
    )
    expect(await f.source.refresh()).toBeNull()
    const r = new Response(new Uint8Array([0xff]), {
      headers: { 'content-type': 'application/json' },
    })
    Object.defineProperty(r, 'url', { value: url })
    f.send(async () => r)
    expect(await f.source.refresh()).toBeNull()
    expect(imports).not.toHaveBeenCalled()
  })

  it('has no grace on refresh failure and retries only on explicit calls', async () => {
    const f = await fixture()
    f.enable()
    const lease = await f.source.refresh()
    f.send(async () => {
      throw new Error('unavailable')
    })
    expect(await f.source.refresh()).toBeNull()
    expect(lease?.isCurrent()).toBe(false)
    expect(f.source.current()).toBeNull()
    expect(f.transport).toHaveBeenCalledTimes(2)
  })

  it('singleflights concurrent refreshes and bounds a stalled fetch', async () => {
    const f = await fixture()
    f.enable()
    vi.useFakeTimers()
    f.send(() => new Promise(() => {}))
    const pending = Array.from({ length: 30 }, () => f.source.refresh())
    expect(new Set(pending).size).toBe(1)
    expect(f.transport).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(100)
    expect(await Promise.all(pending)).toEqual(Array(30).fill(null))
    expect(f.source.current()).toBeNull()
    expect(f.transport).toHaveBeenCalledTimes(1)
  })

  it('admits no replacement while a cancelled transport still has not settled', async () => {
    const f = await fixture()
    f.enable()
    vi.useFakeTimers()
    const d = deferred<Response>()
    f.send(() => d.promise)
    const pending = f.source.refresh()
    await vi.advanceTimersByTimeAsync(100)
    expect(await pending).toBeNull()
    expect(await f.source.refresh()).toBeNull()
    expect(f.transport).toHaveBeenCalledTimes(1)
    const late = response(encodeExpandedInventoryKeyMetadata(f.metadata))
    if (!late.body) throw new Error('body required')
    const cancel = vi.spyOn(late.body, 'cancel')
    d.resolve(late)
    await vi.advanceTimersByTimeAsync(0)
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(f.source.current()).toBeNull()
    f.send(async () => response(encodeExpandedInventoryKeyMetadata(f.metadata)))
    expect(await f.source.refresh()).not.toBeNull()
    expect(f.transport).toHaveBeenCalledTimes(2)
  })

  it('cancels a stalled body and rejects revocation during a streamed read', async () => {
    const f = await fixture()
    f.enable()
    const reading = deferred<void>()
    const cancel = vi.fn()
    const body = new ReadableStream<Uint8Array>(
      {
        pull() {
          reading.resolve()
        },
        cancel,
      },
      { highWaterMark: 0 },
    )
    const r = new Response(body, {
      headers: { 'content-type': 'application/json' },
    })
    Object.defineProperty(r, 'url', { value: url })
    f.send(async () => r)
    const pending = f.source.refresh()
    await reading.promise
    f.source.update(null)
    expect(await pending).toBeNull()
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(f.source.current()).toBeNull()
  })

  it('shares a successful fetch/import across concurrent callers', async () => {
    const f = await fixture()
    f.enable()
    const imports = vi.spyOn(crypto.subtle, 'importKey')
    const leases = await Promise.all(
      Array.from({ length: 20 }, () => f.source.refresh()),
    )
    expect(leases[0]).not.toBeNull()
    expect(new Set(leases).size).toBe(1)
    expect(f.transport).toHaveBeenCalledTimes(1)
    expect(imports).toHaveBeenCalledTimes(1)
  })

  it.each(['revoke', 'expire', 'ABA', 'close'] as const)(
    'rejects %s during awaited fetch',
    async (change) => {
      const f = await fixture()
      f.enable()
      const d = deferred<Response>()
      f.send(() => d.promise)
      const pending = f.source.refresh()
      if (change === 'revoke') f.source.update(null)
      if (change === 'expire') f.time(60_000)
      if (change === 'ABA') {
        f.source.update(null)
        f.enable()
      }
      if (change === 'close') f.source.close()
      d.resolve(response(encodeExpandedInventoryKeyMetadata(f.metadata)))
      expect(await pending).toBeNull()
      expect(f.source.current()).toBeNull()
    },
  )

  it('rechecks context after key import and rejects import failures', async () => {
    const f = await fixture()
    f.enable()
    const original = crypto.subtle.importKey.bind(crypto.subtle)
    const entered = deferred<void>()
    const resume = deferred<void>()
    vi.spyOn(crypto.subtle, 'importKey').mockImplementation(
      async (...args: Parameters<typeof crypto.subtle.importKey>) => {
        entered.resolve()
        await resume.promise
        return original(...args)
      },
    )
    const pending = f.source.refresh()
    await entered.promise
    f.source.update(null)
    f.enable()
    resume.resolve()
    expect(await pending).toBeNull()
    vi.restoreAllMocks()
    vi.spyOn(crypto.subtle, 'importKey').mockRejectedValue(
      new Error('import failed'),
    )
    expect(await f.source.refresh()).toBeNull()
    expect(f.source.current()).toBeNull()
  })

  it('rejects same-kid replacement, including after failure/revocation, until explicit revision reset', async () => {
    const f = await fixture()
    f.enable()
    const old = await f.source.refresh()
    const replacement = await fixture()
    f.metadata.public_key_spki = replacement.metadata.public_key_spki
    expect(await f.source.refresh()).toBeNull()
    expect(old?.isCurrent()).toBe(false)
    f.source.update(null)
    f.enable()
    expect(await f.source.refresh()).toBeNull()
    f.context.configuration.revision++
    f.enable()
    expect(await f.source.refresh()).not.toBeNull()
    f.context.configuration.revision--
    expect(f.source.update(f.context)).toBe(false)
    expect(f.source.current()).toBeNull()
  })

  it('rejects origin/issuer/kid changes without explicit configuration and enrollment revisions', async () => {
    const f = await fixture()
    f.enable()
    for (const context of [
      {
        ...f.context,
        enrollment: {
          ...f.context.enrollment,
          origin: 'https://other.example',
        },
      },
      {
        ...f.context,
        configuration: { ...f.context.configuration, key_id: 'other' },
      },
      {
        ...f.context,
        enrollment: { ...f.context.enrollment, issuer: 'other' },
        configuration: { ...f.context.configuration, issuer: 'other' },
      },
      {
        ...f.context,
        enrollment: { ...f.context.enrollment, origin: origin + '/' },
      },
    ])
      expect(f.source.update(context)).toBe(false)
    expect(f.transport).not.toHaveBeenCalled()
  })

  it('copies trusted inputs, revokes leases on updates and closes permanently', async () => {
    const f = await fixture()
    f.enable()
    const lease = await f.source.refresh()
    f.context.enrollment.expiresAt = 0
    expect(lease?.isCurrent()).toBe(true)
    expect(f.source.update(f.context)).toBe(false)
    expect(lease?.isCurrent()).toBe(false)
    f.source.close()
    f.context.enrollment.expiresAt = 60_000
    expect(f.source.update(f.context)).toBe(false)
    expect(await f.source.refresh()).toBeNull()
    expect(f.source.current()).toBeNull()
    expect(f.transport).toHaveBeenCalledTimes(1)
  })

  it('fails closed on a backwards or uncertain clock and monotonic TTL exhaustion', async () => {
    const f = await fixture()
    f.enable()
    const lease = await f.source.refresh()
    f.time(1_001, 10_000)
    expect(lease?.isCurrent()).toBe(false)
    f.time(999)
    expect(await f.source.refresh()).toBeNull()
    expect(f.transport).toHaveBeenCalledTimes(1)
  })

  it('provides a pin accepted by the qualified verifier, then revokes its result', async () => {
    const f = await fixture()
    f.enable()
    const lease = await f.source.refresh()
    expect(lease).not.toBeNull()
    if (!lease) throw new Error('pin required')
    const hash = 'A'.repeat(43)
    const farmId = randomUUID(),
      agentId = randomUUID(),
      assignmentId = randomUUID()
    const assignments = [{ assignmentId, agentId, printerKey: 'printer-one' }]
    const set = await assignmentSetDigest({ farmId, agentId }, assignments)
    const binding = RtcSessionBindingV2.parse({
      v: 2,
      purpose: 'read-only-rtc',
      transport_id: randomUUID(),
      farm_id: farmId,
      agent_id: agentId,
      account_id: 'account-one',
      key_id: randomUUID(),
      browser_public_key: { kty: 'EC', crv: 'P-256', x: hash, y: hash },
      browser_thumbprint: hash,
      connector_public_key_spki: f.metadata.public_key_spki,
      connector_fingerprint: 'SHA256:' + hash,
      credential_jti: randomUUID(),
      origin,
      audience: origin,
      browser_nonce: hash,
      connector_nonce: hash,
      issued_at: 1_000,
      expires_at: 31_000,
      commands_enabled: false,
      offer_sha256: hash,
      answer_sha256: hash,
      browser_dtls: Array(32).fill('AB').join(':'),
      connector_dtls: Array(32).fill('CD').join(':'),
      assignment_count: set.count,
      assignment_digest: set.digest,
    })
    const authority: ExpandedInventoryCurrentAuthority = {
      binding,
      assignments,
      scope: {
        farmId,
        agentId,
        assignmentId,
        printerKey: 'printer-one',
        serviceId: randomUUID(),
      },
      farm_role: 'operator',
      observation_generation: randomUUID(),
      observed_at: 1_000,
      deadlines: {
        session: 31_000,
        browser_key: 31_000,
        membership: 31_000,
        credential: 31_000,
        assignment: 31_000,
        service: 31_000,
        observation: 31_000,
        issuer_pin: lease.expiresAt,
      },
    }
    const wire = await signExpandedInventoryAttestation(
      {
        v: 1,
        purpose: EXPANDED_INVENTORY_PURPOSE,
        issuer: f.metadata.issuer,
        key_id: f.metadata.key_id,
        attestation_id: randomUUID(),
        issued_at: 1_000,
        expires_at: lease.expiresAt,
        commands_enabled: false,
        farm_role: 'operator',
        account_id: binding.account_id,
        browser_key_id: binding.key_id,
        browser_thumbprint: binding.browser_thumbprint,
        farm_id: farmId,
        agent_id: agentId,
        credential_jti: binding.credential_jti,
        connector_fingerprint: binding.connector_fingerprint,
        transport_id: binding.transport_id,
        binding_digest: await expandedInventoryBindingDigest(binding),
        assignment_id: assignmentId,
        printer_key: 'printer-one',
        service_id: authority.scope.serviceId,
        observation_generation: authority.observation_generation,
      },
      f.keys.privateKey,
    )
    const verified = await verifyExpandedInventoryAttestation(
      wire,
      () => {
        const current = f.source.current()
        return current ? { authority, pin: current.pin } : null
      },
      { sample: () => ({ wall: 1_000, monotonic: 0 }) },
    )
    expect(verified?.isCurrent()).toBe(true)
    f.source.update(null)
    expect(verified?.isCurrent()).toBe(false)
  })
})
