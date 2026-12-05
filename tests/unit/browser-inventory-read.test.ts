import { beforeAll, describe, expect, it } from 'vitest'
import { createBrowserInventoryRead } from '../../apps/farm/app/utils/webrtc/browser-inventory-read.ts'
import type {
  BrowserInventoryChannel,
  SelectedInventoryService,
} from '../../apps/farm/app/utils/webrtc/browser-inventory-read.ts'
import type { BrowserInventoryGrant } from '../../apps/farm/app/utils/webrtc/authenticated-signalling-client.ts'
import { RtcSessionBindingV2 } from '../../packages/farm-protocol/src/rtc-session-binding.ts'
import { ExpandedInventoryAttestationClaims } from '../../packages/farm-protocol/src/expanded-inventory-attestation.ts'
import { ExpandedInventoryServiceStatement } from '../../packages/farm-protocol/src/expanded-inventory-service.ts'
import { validateBrowserDevicePublicKey } from '../../packages/farm-protocol/src/browser-device-proof.ts'
import {
  base64url,
  decodeBase64url,
} from '../../packages/farm-protocol/src/encoding.ts'
import type { SpoolInventoryReadReply } from '../../packages/farm-protocol/src/spool-inventory-read.ts'

const farmId = '11111111-1111-4111-8111-111111111111'
const agentId = '22222222-2222-4222-8222-222222222222'
const assignmentId = '33333333-3333-4333-8333-333333333333'
const otherAssignmentId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const serviceId = '44444444-4444-4444-8444-444444444444'
const otherServiceId = '55555555-5555-4555-8555-555555555555'
const transportId = '66666666-6666-4666-8666-666666666666'
const printerKey = 'printer-a'
const digest = 'A'.repeat(42) + 'A'

const row = (spoolId: number) => ({
  spoolId,
  name: `Bobina ${spoolId}`,
  material: 'PLA',
  colorHex: null,
  remainingGrams: 100,
  location: null,
  archived: false,
})

// Real browser and Connector key material, so the fixture uses the same shapes
// the authenticated carrier produces.
let material: {
  publicKey: Awaited<
    ReturnType<typeof validateBrowserDevicePublicKey>
  >['publicKey']
  thumbprint: string
  spki: string
  fingerprint: string
}

beforeAll(async () => {
  const browser = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify'],
  )
  const jwk = await crypto.subtle.exportKey('jwk', browser.publicKey)
  const key = await validateBrowserDevicePublicKey({
    kty: jwk.kty,
    crv: jwk.crv,
    x: jwk.x,
    y: jwk.y,
  })
  const connector = await crypto.subtle.generateKey('Ed25519', true, [
    'sign',
    'verify',
  ])
  const spki = base64url(
    new Uint8Array(await crypto.subtle.exportKey('spki', connector.publicKey)),
  )
  const fingerprint = base64url(
    new Uint8Array(
      await crypto.subtle.digest(
        'SHA-256',
        new Uint8Array(decodeBase64url(spki, 44)),
      ),
    ),
  )
  material = {
    publicKey: key.publicKey,
    thumbprint: key.thumbprint,
    spki,
    fingerprint: 'SHA256:' + fingerprint,
  }
})

function grant(
  over: {
    role?: 'operator' | 'admin' | 'owner'
    service?: string
    assignment?: string
    printer?: string
    statementService?: string
  } = {},
): BrowserInventoryGrant {
  const issuedAt = 1_000
  const expiresAt = 20_000
  const binding = RtcSessionBindingV2.parse({
    v: 2,
    purpose: 'read-only-rtc',
    transport_id: transportId,
    farm_id: farmId,
    agent_id: agentId,
    account_id: 'account_test',
    key_id: '77777777-7777-4777-8777-777777777777',
    browser_public_key: material.publicKey,
    browser_thumbprint: material.thumbprint,
    connector_public_key_spki: material.spki,
    connector_fingerprint: material.fingerprint,
    credential_jti: '88888888-8888-4888-8888-888888888888',
    origin: 'https://farm.example',
    audience: 'farm-test',
    browser_nonce: digest,
    connector_nonce: digest,
    issued_at: issuedAt,
    expires_at: 30_000,
    commands_enabled: false,
    offer_sha256: digest,
    answer_sha256: digest,
    browser_dtls: Array(32).fill('AB').join(':'),
    connector_dtls: Array(32).fill('CD').join(':'),
    assignment_count: 1,
    assignment_digest: digest,
  })
  const claims = ExpandedInventoryAttestationClaims.parse({
    v: 1,
    purpose: 'expanded-inventory-current-role',
    issuer: 'issuer_text',
    key_id: 'kid_text',
    attestation_id: '99999999-9999-4999-8999-999999999999',
    issued_at: issuedAt,
    expires_at: expiresAt,
    commands_enabled: false,
    farm_role: over.role ?? 'operator',
    account_id: 'account_test',
    browser_key_id: '77777777-7777-4777-8777-777777777777',
    browser_thumbprint: material.thumbprint,
    farm_id: farmId,
    agent_id: agentId,
    credential_jti: '88888888-8888-4888-8888-888888888888',
    connector_fingerprint: material.fingerprint,
    transport_id: transportId,
    binding_digest: digest,
    assignment_id: over.assignment ?? assignmentId,
    printer_key: over.printer ?? printerKey,
    service_id: over.service ?? serviceId,
    observation_generation: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  })
  const statement = ExpandedInventoryServiceStatement.parse({
    v: 1,
    purpose: 'expanded-inventory-current-service',
    binding_digest: digest,
    transport_id: transportId,
    farm_id: farmId,
    agent_id: agentId,
    credential_jti: '88888888-8888-4888-8888-888888888888',
    connector_fingerprint: material.fingerprint,
    assignment_id: over.assignment ?? assignmentId,
    printer_key: over.printer ?? printerKey,
    challenge_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    nonce: digest,
    issued_at: issuedAt,
    expires_at: issuedAt + 9_000,
    current_service_id: over.statementService ?? over.service ?? serviceId,
    service_epoch: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    configuration_revision: 1,
  })
  return Object.freeze({
    wire: `attestation-${over.role ?? 'operator'}-${over.service ?? serviceId}-${over.assignment ?? assignmentId}-${over.printer ?? printerKey}-${over.statementService ?? ''}`,
    claims: Object.freeze(claims),
    binding,
    context: Object.freeze({
      provenance: 'connector-assertion' as const,
      statement: Object.freeze(statement),
    }),
  })
}

/** Fake signalling/RTC boundary. It records everything and grants nothing. */
class FakeChannel implements BrowserInventoryChannel {
  grant: BrowserInventoryGrant | null = null
  intents: unknown[] = []
  reads: Record<string, unknown>[] = []
  accept = true
  #changes = new Set<() => void>()
  #replies = new Set<(reply: SpoolInventoryReadReply) => void>()
  requestInventory(input: {
    assignmentId: string
    printerKey: string
    serviceId: string
  }) {
    this.intents.push({ ...input })
    return true
  }
  inventoryGrant() {
    return this.grant
  }
  onInventoryChange(listener: () => void) {
    this.#changes.add(listener)
    return () => this.#changes.delete(listener)
  }
  onInventoryReply(listener: (reply: SpoolInventoryReadReply) => void) {
    this.#replies.add(listener)
    return () => this.#replies.delete(listener)
  }
  requestInventoryRead(input: unknown) {
    this.reads.push(input as Record<string, unknown>)
    return this.accept
  }
  /** The signalling client notifies listeners whenever the grant changes. */
  setGrant(next: BrowserInventoryGrant | null) {
    this.grant = next
    for (const listener of [...this.#changes]) listener()
  }
  emitReply(reply: unknown) {
    for (const listener of [...this.#replies])
      listener(reply as SpoolInventoryReadReply)
  }
}

function harness() {
  const channel = new FakeChannel()
  let selection: SelectedInventoryService | null = {
    assignmentId,
    printerKey,
    serviceId,
  }
  let viewGeneration = 1
  const now = 2_000
  let ids = 0
  const timers: Array<{ run(): void; ms: number; live: boolean }> = []
  const read = createBrowserInventoryRead({
    selection: () => selection,
    viewGeneration: () => viewGeneration,
    now: () => now,
    newRequestId: () =>
      `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
    setTimer: (run, ms) => {
      const timer = { run, ms, live: true }
      timers.push(timer)
      return timer
    },
    clearTimer: (timer) => {
      ;(timer as { live: boolean }).live = false
    },
  })
  read.attach(channel)
  const lastRead = () => channel.reads.at(-1)!
  const reply = (result: unknown, over: Record<string, unknown> = {}) => ({
    v: 1,
    t: 'spool.read.result',
    requestId: lastRead().requestId,
    farmId,
    agentId,
    assignmentId,
    printerKey,
    serviceId,
    result,
    ...over,
  })
  const page = (rows: unknown[], nextCursor: string | null = null) =>
    reply({ kind: 'page', observedFrom: 1, observedTo: 2, rows, nextCursor })
  return {
    channel,
    read,
    timers,
    reply,
    page,
    lastRead,
    get selection() {
      return selection
    },
    set selection(value: SelectedInventoryService | null) {
      selection = value
    },
    bumpView: () => (viewGeneration += 1),
    /** Loads one page through the real request/reply path. */
    async load(rows = [row(1), row(2)], nextCursor: string | null = null) {
      const pending = read.requestPage('pla')
      channel.emitReply(page(rows, nextCursor))
      return pending
    },
  }
}

describe('browser inventory read adapter', () => {
  it('admits page and current-row queries for a current server grant with a matching service', async () => {
    for (const role of ['operator', 'admin', 'owner'] as const) {
      const h = harness()
      h.channel.setGrant(grant({ role }))
      expect(h.read.eligible()).toBe(true)
      expect(await h.load([row(1), row(2)], 'c'.repeat(43))).toBe('ok')
      expect(h.read.state.rows.map((item) => item.spoolId)).toEqual([1, 2])
      expect(h.read.state.page?.nextCursor).toBe('c'.repeat(43))
      expect(h.lastRead()).toMatchObject({
        kind: 'page',
        limit: 2,
        search: 'pla',
        farmId,
        agentId,
        assignmentId,
        printerKey,
        serviceId,
      })

      // The current row is re-read through the same qualified channel.
      expect(h.read.select(1)).toBe(true)
      const review = h.read.requestCurrentRow()
      expect(h.channel.reads).toHaveLength(2)
      expect(h.lastRead()).toMatchObject({ kind: 'row', spoolId: 1 })
      h.channel.emitReply(
        h.reply({ kind: 'row', observedFrom: 3, observedTo: 4, row: row(1) }),
      )
      expect(await review).toBe('ok')
      expect(h.read.state.current?.row?.spoolId).toBe(1)
      expect(h.read.state.review).toBe('equal')
    }
  })

  it('sends nothing for support or an ACK alone, without a current server grant', async () => {
    const h = harness()
    h.read.adapter.onControl({
      v: 1,
      t: 'rtc.inventory-support',
      transport_id: transportId,
    } as never)
    expect(h.read.support).toBe('supported')
    expect(h.read.eligible()).toBe(false)
    expect(await h.read.requestPage('pla')).toBe('unsupported')
    expect(h.read.open()).toBe(true)
    expect(h.channel.reads).toEqual([])
    expect(h.read.state.rows).toEqual([])
  })

  it('sends nothing for a foreign assignment, printer or service context', async () => {
    const cases = [
      grant({ service: otherServiceId, statementService: otherServiceId }),
      grant({ assignment: otherAssignmentId }),
      grant({ printer: 'printer-b' }),
      // The relayed Connector assertion disagrees with the selected service.
      grant({ statementService: otherServiceId }),
    ]
    for (const candidate of cases) {
      const h = harness()
      h.channel.setGrant(candidate)
      expect(h.read.eligible()).toBe(false)
      expect(await h.read.requestPage('pla')).toBe('unsupported')
      expect(h.channel.reads).toEqual([])
      expect(h.read.state.rows).toEqual([])
    }
  })

  it('never yields rows to a viewer or an unknown role', async () => {
    // The current-role claims cannot represent a viewer or an unknown role, so
    // no authenticated carrier can ever hand one to this adapter.
    const base = grant()
    for (const role of ['viewer', 'unknown', '']) {
      expect(() =>
        ExpandedInventoryAttestationClaims.parse({
          ...base.claims,
          farm_role: role,
        }),
      ).toThrow()
    }
    // Even a forged carrier that bypasses the schema builds no tuple, so
    // nothing is sent and no row is ever produced.
    const forged = {
      ...base,
      claims: { ...base.claims, farm_role: 'viewer' },
    } as unknown as BrowserInventoryGrant
    const h = harness()
    h.channel.setGrant(forged)
    expect(h.read.eligible()).toBe(false)
    expect(await h.read.requestPage('pla')).toBe('unsupported')
    expect(h.channel.reads).toEqual([])
    expect(h.read.state.rows).toEqual([])
  })

  it('clears immediately on revoke and ignores a late reply', async () => {
    const h = harness()
    h.channel.setGrant(grant())
    expect(await h.load([row(1)], 'c'.repeat(43))).toBe('ok')
    expect(h.read.state.rows).toHaveLength(1)

    const inFlight = h.read.requestNextPage()
    h.channel.setGrant(null)
    expect(await inFlight).toBe('reset')
    expect(h.read.state.rows).toEqual([])
    expect(h.read.state.selection).toBeNull()
    expect(h.read.state.current).toBeNull()
    expect(h.read.state.page).toBeNull()

    // A late reply for the abandoned request must not resurrect rows.
    h.channel.emitReply(h.page([row(9)]))
    expect(h.read.state.rows).toEqual([])
  })

  it('clears on a context switch, a view generation change and transport end', async () => {
    const h = harness()
    h.channel.setGrant(grant())
    expect(await h.load([row(1)])).toBe('ok')

    h.selection = { assignmentId, printerKey, serviceId: otherServiceId }
    h.read.refresh()
    expect(h.read.state.rows).toEqual([])
    expect(h.read.eligible()).toBe(false)

    h.selection = { assignmentId, printerKey, serviceId }
    h.read.refresh()
    expect(await h.load([row(2)])).toBe('ok')

    h.bumpView()
    h.read.refresh()
    expect(h.read.state.rows).toEqual([])

    h.channel.setGrant(grant())
    expect(await h.load([row(3)])).toBe('ok')
    h.read.attach(null)
    expect(h.read.eligible()).toBe(false)
    expect(h.read.state.rows).toEqual([])
    expect(await h.read.requestPage('pla')).toBe('unsupported')
  })

  it('drops a page over two rows, an oversize frame and enforces the 5 s TTL', async () => {
    const h = harness()
    h.channel.setGrant(grant())

    const overLimit = h.read.requestPage('pla')
    expect(h.lastRead()).toMatchObject({ kind: 'page', limit: 2 })
    h.channel.emitReply(h.page([row(1), row(2), row(3)]))
    // The reply is refused, so only the client deadline ends the request.
    expect(h.read.state.rows).toEqual([])
    h.timers.at(-1)!.run()
    expect(await overLimit).toBe('timeout')

    expect(await h.load([row(1), row(2)], 'c'.repeat(43))).toBe('ok')
    expect(h.read.state.rows).toHaveLength(2)

    const next = h.read.requestNextPage()
    expect(h.lastRead()).toMatchObject({
      kind: 'page',
      cursor: 'c'.repeat(43),
      limit: 2,
    })
    h.channel.emitReply(h.page([row(3)]))
    expect(await next).toBe('ok')

    const oversize = h.read.requestPage('pla')
    h.channel.emitReply({ ...h.page([row(1)]), padding: 'p'.repeat(4096) })
    // The oversize frame is dropped, so the previous page stays untouched.
    expect(h.read.state.rows.map((item) => item.spoolId)).toEqual([3])
    h.timers.at(-1)!.run()
    expect(await oversize).toBe('timeout')
    expect(h.timers.at(-1)!.ms).toBe(5_000)
  })

  it('does no key, fetch, command or write work when no trusted channel exists', async () => {
    const read = createBrowserInventoryRead({
      selection: () => ({ assignmentId, printerKey, serviceId }),
      viewGeneration: () => 1,
    })
    expect(read.eligible()).toBe(false)
    expect(read.open()).toBe(false)
    expect(await read.requestPage('pla')).toBe('unsupported')
    expect(await read.requestNextPage()).toBe('invalid')
    expect(await read.requestCurrentRow()).toBe('invalid')
    expect(read.select(1)).toBe(false)
    expect(read.state.rows).toEqual([])
  })

  it('treats a selected row as review evidence only, with no mutation', async () => {
    const h = harness()
    h.channel.setGrant(grant())
    expect(await h.load([row(7)])).toBe('ok')
    const before = h.channel.reads.length
    const intentsBefore = h.channel.intents.length
    expect(h.read.select(7)).toBe(true)
    expect(h.read.state.selection?.spoolId).toBe(7)
    // Selecting a row sends nothing: no save, bind, update or command.
    expect(h.channel.reads).toHaveLength(before)
    expect(h.channel.intents).toHaveLength(intentsBefore)
    h.read.clearSelection()
    expect(h.read.state.selection).toBeNull()
    expect(h.read.state.current).toBeNull()
  })

  it('reports a refused read when the signalling surface rejects the request', async () => {
    const h = harness()
    h.channel.setGrant(grant())
    h.channel.accept = false
    expect(await h.read.requestPage('pla')).toBe('send-failed')
    expect(h.read.state.rows).toEqual([])
  })

  it('forwards the selected intent and refuses it without a trusted selection', () => {
    const h = harness()
    expect(h.read.open()).toBe(true)
    expect(h.channel.intents).toEqual([{ assignmentId, printerKey, serviceId }])
    h.selection = null
    expect(h.read.open()).toBe(false)
    expect(h.channel.intents).toHaveLength(1)
  })
})
