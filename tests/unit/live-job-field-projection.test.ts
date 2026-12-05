import { test } from 'vitest'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { parseMoonrakerSnapshot } from '../../packages/connector/src/moonraker/parse.ts'
import { createFarmSnapshotSource } from '../../packages/connector/src/runtime/farm-snapshot-provider.ts'
import type {
  FarmSnapshotProvider,
  CompleteFarmSnapshot,
} from '../../packages/connector/src/webrtc/farm-status-sender.ts'

function fixture(keys = ['a', 'b']) {
  const agent = randomUUID()
  const refs = keys.map((printerKey) => ({
    assignmentId: randomUUID(),
    agentId: agent,
    printerKey,
  }))
  const now = 100
  const source = createFarmSnapshotSource({
    assignmentRefs: refs,
    nowMono: () => now,
  })
  const received: CompleteFarmSnapshot[] = []
  let unavailable = 0
  const binding: Parameters<FarmSnapshotProvider>[0]['binding'] = {
    v: 1,
    purpose: 'read-only-rtc',
    transport_id: randomUUID(),
    farm_id: randomUUID(),
    agent_id: agent,
    account_id: 'account',
    key_id: randomUUID(),
    browser_public_key: { kty: 'EC', crv: 'P-256', x: 'AA', y: 'AA' },
    browser_thumbprint: 'test',
    connector_public_key_spki: 'test',
    connector_fingerprint: 'test',
    credential_jti: randomUUID(),
    origin: 'https://farm.example',
    audience: 'test',
    browser_nonce: 'test',
    connector_nonce: 'test',
    issued_at: 0,
    expires_at: 10000,
    commands_enabled: false,
    offer_sha256: 'test',
    answer_sha256: 'test',
    browser_dtls: 'test',
    connector_dtls: 'test',
  }
  const controller = new AbortController()
  function open(deadlineMonoMs = 10000) {
    return source.open({
      binding,
      deadlineMonoMs,
      assignmentRefs: refs,
      signal: controller.signal,
      onComplete(value) {
        received.push(value)
      },
      onUnavailable() {
        unavailable++
      },
    })
  }
  return { source, received, open }
}

test('Moonraker current job fields survive the live provider without leaking terminal history', () => {
  const f = fixture(['a'])
  const observe = (
    state:
      'printing' | 'paused' | 'complete' | 'cancelled' | 'error' | 'standby',
    stats: Record<string, unknown>,
    epoch = 1,
  ) => {
    const status = {
      webhooks: { state: 'ready' as const },
      print_stats: { state, ...stats },
      virtual_sdcard: { progress: 0.25 },
    }
    const { printer } = parseMoonrakerSnapshot(
      JSON.stringify({ result: { eventtime: 1, status } }),
      { printerKey: 'a', observedAt: 10 },
    )
    f.source.observe({
      printerKey: 'a',
      epoch,
      printer,
      status,
      fieldObservedAtMonoMs: { webhooks: 100, printState: 100, progress: 100 },
      receivedAtMonoMs: 100,
    })
  }
  try {
    observe('printing', {
      print_duration: 120,
      total_duration: 180,
      info: { current_layer: 2, total_layer: 10 },
    })
    f.open()
    const current = f.received.at(-1)?.printers[0]
    assert.deepEqual(
      [
        current?.progress,
        current?.printDuration,
        current?.totalDuration,
        current?.currentLayer,
        current?.totalLayer,
        current?.estimatedRemainingSeconds,
      ],
      [0.25, 120, 180, 2, 10, 360],
    )
    observe('paused', {
      print_duration: 0,
      total_duration: 0,
      info: { current_layer: 0, total_layer: 0 },
    })
    const zero = f.received.at(-1)?.printers[0]
    assert.deepEqual(
      [
        zero?.printDuration,
        zero?.totalDuration,
        zero?.currentLayer,
        zero?.totalLayer,
      ],
      [0, 0, 0, 0],
    )
    assert.equal(zero?.estimatedRemainingSeconds, undefined)
    observe('printing', {})
    const absent = f.received.at(-1)?.printers[0]
    for (const field of [
      'printDuration',
      'totalDuration',
      'currentLayer',
      'totalLayer',
      'estimatedRemainingSeconds',
    ] as const)
      assert.equal(Object.hasOwn(absent!, field), false)
    observe('complete', {
      print_duration: 120,
      total_duration: 180,
      info: { current_layer: 2, total_layer: 10 },
    })
    const terminal = f.received.at(-1)?.printers[0]
    assert.equal(terminal?.state, 'idle')
    assert.equal(terminal?.lastJob?.outcome, 'completed')
    assert.equal(terminal?.lastJob?.printDuration, 120)
    assert.equal(terminal?.printDuration, undefined)
    assert.equal(terminal?.currentLayer, undefined)
    observe('printing', {}, 2)
    f.open()
    assert.equal(f.received.at(-1)?.printers[0]?.lastJob, undefined)
    assert.equal(f.received.at(-1)?.printers[0]?.printDuration, undefined)
  } finally {
    f.source.close()
  }
})
