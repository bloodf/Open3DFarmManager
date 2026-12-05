import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { SignallingRuntime } from '../../apps/farm/server/services/signalling-runtime.ts'
import { fixture, flush } from '../helpers/signalling-runtime-fixture.ts'
import {
  base64url,
  decodeBase64url,
} from '../../packages/farm-protocol/src/encoding.ts'
import {
  EXPANDED_INVENTORY_PURPOSE,
  decodeExpandedInventoryAttestation,
} from '../../packages/farm-protocol/src/expanded-inventory-attestation.ts'
import { EXPANDED_INVENTORY_KEY_METADATA_SCHEMA } from '../../packages/farm-protocol/src/expanded-inventory-key-metadata.ts'
import {
  decodeExpandedInventoryServiceChallenge,
  signExpandedInventoryServiceProof,
} from '../../packages/farm-protocol/src/expanded-inventory-service.ts'

const sdp = (fingerprint: string) =>
  `v=0\r\na=fingerprint:sha-256 ${Array(32).fill(fingerprint).join(':')}\r\n`
async function purpose(directory: string) {
  const key = await crypto.subtle.generateKey('Ed25519', true, [
    'sign',
    'verify',
  ])
  const spki = base64url(
    new Uint8Array(await crypto.subtle.exportKey('spki', key.publicKey)),
  )
  const fingerprint =
    'SHA256:' +
    base64url(
      new Uint8Array(
        await crypto.subtle.digest(
          'SHA-256',
          new Uint8Array(decodeBase64url(spki, 44)),
        ),
      ),
    )
  const path = join(directory, 'purpose-key.json')
  writeFileSync(
    path,
    JSON.stringify({
      version: 1,
      purpose: EXPANDED_INVENTORY_PURPOSE,
      issuer: 'issuer_text',
      kid: 'kid_text',
      privateKeyPkcs8: base64url(
        new Uint8Array(await crypto.subtle.exportKey('pkcs8', key.privateKey)),
      ),
    }),
    { mode: 0o600 },
  )
  chmodSync(path, 0o600)
  return {
    enabled: true,
    keyConfig: {
      enabled: true,
      purpose: EXPANDED_INVENTORY_PURPOSE,
      path,
      issuer: 'issuer_text',
      keyId: 'kid_text',
      publicKeySpki: spki,
      publicFingerprint: fingerprint,
    },
    metadata: {
      schema: EXPANDED_INVENTORY_KEY_METADATA_SCHEMA,
      v: 1,
      purpose: EXPANDED_INVENTORY_PURPOSE,
      issuer: 'issuer_text',
      key_id: 'kid_text',
      public_key_spki: spki,
      not_before: 99000,
      not_after: 200000,
    },
  }
}

test('runtime dispatches browser intent through current service proof and final role observation', async () => {
  const directory = mkdtempSync(join(process.env.ORQ_TMP!, 'runtime-carrier-'))
  let f: Awaited<ReturnType<typeof fixture>> | undefined
  try {
    const config = await purpose(directory)
    let reads = 0
    f = await fixture(
      (base) =>
        new SignallingRuntime({
          ...base,
          inventoryPurpose: {
            config,
            reader: {
              async observeInventoryIssuance() {
                assert.ok(f)
                reads++
                return {
                  ok: true,
                  farmRole: 'operator',
                  scope: {
                    sessionRecordId: 'session_text',
                    farmId: f.farm,
                    agentId: f.agent,
                    keyId: f.keyId,
                  },
                  assignments: f.assignmentRefs,
                  selectedAssignment: f.assignmentRefs[0]!,
                  authority: f.authority,
                  finalObservedAt: 100000,
                  aggregateAuthorityBudget: {
                    observedAt: 100000,
                    validUntil: 200000,
                    monotonicDeadline: 101000,
                  },
                }
              },
            },
          },
        }),
      true,
    )
    const machine = await f.inbox()
    const browser = await f.browserContext()
    await f.attach(machine)
    const ready = browser.wires.find((frame) => frame.t === 'rtc.ready')
    assert.ok(ready?.t === 'rtc.ready')
    await f.send(machine, {
      v: 1,
      t: 'rtc.offer',
      transport_id: ready.transport_id,
      seq: 0,
      p: { sdp: sdp('AB') },
    })
    await f.send(browser, {
      v: 1,
      t: 'rtc.answer',
      transport_id: ready.transport_id,
      seq: 0,
      p: { sdp: sdp('CD') },
    })
    await f.waitFor(browser, 'rtc.binding')
    const serviceId = randomUUID()
    const send = (peer: typeof browser, frame: unknown) => {
      const raw = Buffer.from(JSON.stringify(frame))
      peer.native.emit('message', raw, false)
      f!.runtime.message(peer, { rawData: raw })
    }
    const waitInventory = async (peer: typeof browser, type: string) => {
      for (let i = 0; i < 1000; i++) {
        const found = peer.inventoryWires.find((frame) => frame.t === type)
        if (found) return found
        await flush()
      }
      throw Error('Missing inventory control: ' + type)
    }
    await waitInventory(browser, 'rtc.inventory-support')
    send(browser, {
      v: 1,
      t: 'browser.inventory-request',
      transport_id: ready.transport_id,
      assignment_id: f.assignmentRefs[0]!.assignmentId,
      printer_key: f.assignmentRefs[0]!.printerKey,
      service_id: serviceId,
    })
    const challenge = await waitInventory(
      machine,
      'connector.inventory-service-challenge',
    )
    assert.equal(challenge.t, 'connector.inventory-service-challenge')
    if (challenge.t !== 'connector.inventory-service-challenge')
      throw Error('Unexpected control')
    const wire = await signExpandedInventoryServiceProof(
      {
        ...decodeExpandedInventoryServiceChallenge(challenge.wire),
        current_service_id: serviceId,
        service_epoch: randomUUID(),
        configuration_revision: 1,
      },
      f.connectorKey.privateKey,
    )
    send(machine, {
      v: 1,
      t: 'connector.inventory-service-proof',
      transport_id: ready.transport_id,
      wire,
    })
    const result = await waitInventory(
      browser,
      'browser.inventory-role-observation',
    )
    const peerResult = await waitInventory(
      machine,
      'connector.inventory-role-observation',
    )
    assert.equal(result.t, 'browser.inventory-role-observation')
    assert.equal(peerResult.t, 'connector.inventory-role-observation')
    if (
      result.t !== 'browser.inventory-role-observation' ||
      peerResult.t !== 'connector.inventory-role-observation'
    )
      throw Error('Unexpected observation')
    assert.equal(result.wire, peerResult.wire)
    assert.equal(
      decodeExpandedInventoryAttestation(result.wire).claims.farm_role,
      'operator',
    )
    assert.equal(result.context.statement.current_service_id, serviceId)
    assert.equal(result.context.provenance, 'connector-assertion')
    assert.equal(reads, 2)
  } finally {
    f?.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
