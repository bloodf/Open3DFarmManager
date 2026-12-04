import { describe, it, expect } from 'vitest'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { validateBrowserDevicePublicKey } from '../../packages/farm-protocol/src/browser-device-proof.ts'
import {
  decodeTrustedKeySetFrame,
  type TrustedIssuerKey,
} from '../../packages/farm-protocol/src/trusted-keys.ts'
import {
  createTrustedKeyPublisher,
  type TrustedKeyRow,
} from '../../apps/farm/server/utils/trusted-keys/publisher.ts'

const NOW = 1_800_000_000_000
const issuerName = 'open3dfarm:trusted-key-issuer'

function farmId(index: number): string {
  const suffix = index.toString(16).padStart(12, '0')
  return `00000000-0000-4000-8000-${suffix}`
}
const TARGET = farmId(0)
/** More other farms than the publisher keeps cached. */
const CROWD = 300

async function browserRow(farm: string): Promise<TrustedKeyRow> {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  )
  const { kty, crv, x, y } = await crypto.subtle.exportKey(
    'jwk',
    pair.publicKey,
  )
  const key = await validateBrowserDevicePublicKey({ kty, crv, x, y })
  return {
    farmId: farm,
    key_id: randomUUID(),
    account_id: 'synthetic-account',
    thumbprint: key.thumbprint,
    public_key: key.publicKey,
  }
}

async function fixture() {
  const pair = await crypto.subtle.generateKey('Ed25519', false, [
    'sign',
    'verify',
  ])
  const issuer: TrustedIssuerKey = {
    issuer: issuerName,
    kid: 'issuer-1',
    public_key_spki: Buffer.from(
      await crypto.subtle.exportKey('spki', pair.publicKey),
    ).toString('base64url'),
  }
  const rows = new Map<string, TrustedKeyRow[]>()
  const sent: string[] = []
  const errors: Array<[string, string]> = []
  const faults = { send: false, observer: false }
  let held: { started: () => void; released: Promise<void> } | null = null
  let wall = NOW
  const publisher = createTrustedKeyPublisher({
    source: {
      async read(farm) {
        // Snapshot first: a slow read returns what was true when it began.
        const browserKeys = rows.get(farm) ?? []
        const gate = farm === TARGET ? held : null
        if (gate) {
          held = null
          gate.started()
          await gate.released
        }
        return { issuerKeys: [issuer], browserKeys }
      },
    },
    inboxes: {
      sendToFarmInboxes(farm, wire) {
        if (faults.send) throw new Error('synthetic socket failure')
        if (farm === TARGET) sent.push(wire)
        return 1
      },
      onInboxProved: () => () => {},
    },
    signer: {
      issuer: issuerName,
      kid: issuer.kid,
      signingKey: pair.privateKey,
    },
    clock: { wall: () => wall },
    timers: { every: () => () => {} },
    onError: (farm, reason) => {
      errors.push([farm, reason])
      if (faults.observer) throw new Error('synthetic observer failure')
    },
  })
  return {
    publisher,
    rows,
    errors,
    faults,
    sets: () => sent.map((wire) => decodeTrustedKeySetFrame(wire).key_set),
    advance: () => void (wall += 1),
    /** Holds the next TARGET read until `release` is called. */
    hold() {
      let started!: () => void
      let release!: () => void
      const reading = new Promise<void>((resolve) => (started = resolve))
      const released = new Promise<void>((resolve) => (release = resolve))
      held = { started, released }
      return { reading, release }
    },
    async crowd() {
      for (let index = 1; index <= CROWD; index++) {
        wall += 1
        await publisher.notifyChange(farmId(index))
      }
    },
  }
}

describe('trusted-key publisher with a refresh in flight on a crowded server', () => {
  it('never lets a slow stale read overtake a later revocation', async () => {
    const f = await fixture()
    f.rows.set(TARGET, [await browserRow(TARGET)])
    const slow = f.hold()
    const approval = f.publisher.notifyChange(TARGET)
    await slow.reading
    await f.crowd()

    f.rows.set(TARGET, [])
    f.advance()
    const revocation = f.publisher.notifyChange(TARGET)
    // Give an unserialised refresh the chance to finish ahead of the slow one.
    await Promise.race([revocation, delay(250)])
    f.advance()
    slow.release()
    await Promise.all([approval, revocation])

    const sets = f.sets()
    expect(sets.at(-1)?.browser_keys).toEqual([])
    const versions = sets.map((set) => set.version)
    expect(versions).toEqual([...new Set(versions)].sort((a, b) => a - b))
    f.publisher.close()
  })

  it('keeps idle() pending until that refresh has been sent', async () => {
    const f = await fixture()
    const slow = f.hold()
    const change = f.publisher.notifyChange(TARGET)
    await slow.reading
    await f.crowd()

    let idle = false
    const drained = f.publisher.idle().then(() => void (idle = true))
    await delay(50)
    expect(idle).toBe(false)

    slow.release()
    await drained
    expect(f.sets()).toHaveLength(1)
    await change
    f.publisher.close()
  })
})

describe('trusted-key publisher failed refreshes', () => {
  it('refuses a key whose thumbprint belongs to another key', async () => {
    const f = await fixture()
    const approved = await browserRow(TARGET)
    f.rows.set(TARGET, [approved])
    await f.publisher.notifyChange(TARGET)

    const other = await browserRow(TARGET)
    f.rows.set(TARGET, [{ ...other, thumbprint: approved.thumbprint }])
    f.advance()
    await f.publisher.notifyChange(TARGET)

    expect(f.errors).toEqual([[TARGET, 'invalid']])
    expect(f.sets()).toHaveLength(1)
    f.publisher.close()
  })

  it('reports a failed send and survives a throwing observer', async () => {
    const f = await fixture()
    f.faults.send = true
    f.faults.observer = true
    await expect(f.publisher.notifyChange(TARGET)).resolves.toBeUndefined()
    expect(f.errors).toEqual([[TARGET, 'send']])

    f.faults.send = false
    f.rows.set(TARGET, [await browserRow(TARGET)])
    f.advance()
    await f.publisher.notifyChange(TARGET)
    expect(f.sets().map((set) => set.browser_keys.length)).toEqual([1])
    f.publisher.close()
  })
})
