// SPDX-License-Identifier: AGPL-3.0-or-later
// Lifecycle of createAnycubicLanClient with the policy ported from
// bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570:src/kobracontrol/connection.py.
// Every printer, serial, credential and packet here is made up: a fake
// in-process MQTT client and fake timers, no socket, no network, no hardware.
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fakes: FakeMqtt[] = []
const published: { topic: string; payload: string; qos: unknown }[] = []

class FakeMqtt extends EventEmitter {
  connected = false
  connects = 0
  reconnects = 0
  ended = false
  grant = 0
  constructor(..._args: unknown[]) {
    super()
    fakes.push(this)
  }
  connect() {
    this.connects++
    return this
  }
  reconnect() {
    this.reconnects++
    return this
  }
  subscribe(
    topic: string,
    _options: unknown,
    callback: (error: Error | null, grants: unknown[]) => void,
  ) {
    callback(null, [{ topic, qos: this.grant }])
    return this
  }
  publish(topic: string, payload: string, options: { qos: unknown }) {
    if (!this.connected) throw new Error('fake: publish while disconnected')
    published.push({ topic, payload, qos: options.qos })
    return this
  }
  end(_force: boolean, _options: unknown, callback: () => void) {
    this.ended = true
    this.connected = false
    callback()
    return this
  }
  // Test helpers: the broker accepts the login, or the session ends.
  open() {
    this.connected = true
    this.emit('connect', {})
  }
  drop() {
    this.connected = false
    this.emit('close')
  }
  refuse(code = 5) {
    this.emit('error', Object.assign(new Error('refused'), { code }))
    this.drop()
  }
}

vi.mock('mqtt', () => ({ MqttClient: FakeMqtt }))
vi.mock('../../packages/connector/src/anycubic/tls-trust.ts', () => ({
  connectAnycubicTls: () => {
    throw new Error('no socket in unit tests')
  },
  anycubicTlsTrustError: (error: Error & { trust?: boolean }) =>
    error.trust ? { kind: 'pin-mismatch' } : undefined,
}))

const { createAnycubicLanClient } =
  await import('../../packages/connector/src/anycubic/transport.ts')
const policy =
  await import('../../packages/connector/src/anycubic/orca-connection-policy.ts')

type State = 'connected' | 'disconnected' | 'closed'

function start(
  modelId: string,
  limits: Partial<{ reconnectDelayMs: number; maxReconnects: number }> = {},
) {
  const controller = new AbortController()
  const states: State[] = []
  const trust: unknown[] = []
  const client = createAnycubicLanClient({
    host: 'printer.invalid',
    port: 9883,
    serial: `${modelId}/synthetic-device`,
    credentials: { username: 'synthetic-user', password: 'synthetic-pass' },
    limits: {
      maxFrameBytes: 65536,
      connectTimeoutMs: 5000,
      maxInflight: 16,
      reconnectDelayMs: limits.reconnectDelayMs ?? 1000,
      maxReconnects: limits.maxReconnects ?? 100,
    },
    signal: controller.signal,
    onReport() {},
    onConnection: (state) => states.push(state),
    onTrustError: (error) => trust.push(error),
  })
  const mqtt = fakes.at(-1)!
  return { client, controller, states, trust, mqtt }
}

function asked() {
  return published.map(({ topic, payload, qos }) => {
    const body = JSON.parse(payload)
    return { topic, type: body.type, action: body.action, data: body.data, qos }
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  fakes.length = 0
  published.length = 0
})
afterEach(() => {
  vi.useRealTimers()
})

describe('read-only snapshot and poll (connection.py _poll)', () => {
  it('asks the login snapshot, then info and multiColorBox every 5 s, all reads', async () => {
    const { mqtt, controller, states } = start('20030')
    expect(mqtt.connects).toBe(1)
    mqtt.open()
    expect(states).toEqual(['connected'])
    const prefix =
      'anycubic/anycubicCloud/v1/slicer/printer/20030/synthetic-device/'
    expect(asked()).toEqual([
      {
        topic: prefix + 'info',
        type: 'info',
        action: 'query',
        data: null,
        qos: 0,
      },
      {
        topic: prefix + 'print',
        type: 'print',
        action: 'query',
        data: null,
        qos: 0,
      },
      {
        topic: prefix + 'multiColorBox',
        type: 'multiColorBox',
        action: 'getInfo',
        data: null,
        qos: 0,
      },
    ])
    const ids = published.map(({ payload }) => JSON.parse(payload).msgid)
    expect(new Set(ids).size).toBe(3)
    published.length = 0
    await vi.advanceTimersByTimeAsync(4999)
    expect(published).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(asked().map(({ type, action }) => `${type}/${action}`)).toEqual([
      'info/query',
      'multiColorBox/getInfo',
    ])
    await vi.advanceTimersByTimeAsync(5000)
    expect(published).toHaveLength(4)
    // Only read actions ever leave this transport.
    for (const { action } of asked())
      expect(['query', 'getInfo']).toContain(action)
    controller.abort()
  })

  it('stops polling when the session drops and never publishes while down', async () => {
    const { mqtt, controller } = start('20030')
    mqtt.open()
    published.length = 0
    mqtt.drop()
    await vi.advanceTimersByTimeAsync(20000)
    expect(published).toHaveLength(0)
    controller.abort()
  })

  it('keeps the slicer poll off for models.ts models (web-topic reference)', async () => {
    const { mqtt, controller, states } = start('20029')
    mqtt.open()
    await vi.advanceTimersByTimeAsync(30000)
    expect(states).toEqual(['connected'])
    expect(published).toHaveLength(0)
    controller.abort()
  })

  it('publishes nothing when the owner closes on connected (provisioning probe)', async () => {
    const controller = new AbortController()
    createAnycubicLanClient({
      host: 'printer.invalid',
      port: 9883,
      serial: '20024/synthetic-device',
      credentials: { username: 'synthetic-user', password: 'synthetic-pass' },
      limits: {
        maxFrameBytes: 65536,
        connectTimeoutMs: 5000,
        maxInflight: 16,
        reconnectDelayMs: 1000,
        maxReconnects: 0,
      },
      signal: controller.signal,
      onReport() {},
      onConnection: (state) => {
        if (state === 'connected') controller.abort()
      },
    })
    fakes.at(-1)!.open()
    await vi.advanceTimersByTimeAsync(10000)
    expect(published).toHaveLength(0)
    expect(fakes.at(-1)!.ended).toBe(true)
  })
})

describe('bounded reconnect with a growing delay (connection.py _backoff/_step)', () => {
  async function reconnectsAfter(mqtt: FakeMqtt, ms: number) {
    const before = mqtt.reconnects
    await vi.advanceTimersByTimeAsync(ms - 1)
    expect(mqtt.reconnects).toBe(before)
    await vi.advanceTimersByTimeAsync(1)
    expect(mqtt.reconnects).toBe(before + 1)
  }

  it('doubles after each failed attempt and stops at RETRY_MAX', async () => {
    const { mqtt, controller } = start('20030')
    for (const wait of [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000]) {
      mqtt.drop()
      await reconnectsAfter(mqtt, wait)
    }
    expect(policy.KOBRA_RETRY_MAX_MS).toBe(60000)
    controller.abort()
  })

  it('restarts the delay only after a session that stayed up 30 s', async () => {
    const { mqtt, controller } = start('20030')
    mqtt.drop()
    await reconnectsAfter(mqtt, 1000)
    mqtt.drop()
    await reconnectsAfter(mqtt, 2000)
    // A short session keeps the grown delay.
    mqtt.open()
    await vi.advanceTimersByTimeAsync(29999)
    mqtt.drop()
    await reconnectsAfter(mqtt, 4000)
    // A stable session starts it again from the first delay.
    mqtt.open()
    await vi.advanceTimersByTimeAsync(30000)
    mqtt.drop()
    await reconnectsAfter(mqtt, 1000)
    controller.abort()
  })

  it('keeps the Connector reconnect bound and closes once it is spent', async () => {
    const { mqtt, states, client } = start('20030', { maxReconnects: 2 })
    mqtt.drop()
    await vi.advanceTimersByTimeAsync(1000)
    mqtt.drop()
    await vi.advanceTimersByTimeAsync(2000)
    expect(mqtt.reconnects).toBe(2)
    mqtt.drop()
    await client.done
    expect(states.at(-1)).toBe('closed')
    await vi.advanceTimersByTimeAsync(120000)
    expect(mqtt.reconnects).toBe(2)
  })

  it('closes on a trust error without any reconnect', async () => {
    const { mqtt, client, trust, states } = start('20030')
    mqtt.emit('error', Object.assign(new Error('pin'), { trust: true }))
    mqtt.drop()
    await client.done
    expect(trust).toHaveLength(1)
    expect(states).toEqual(['closed'])
    await vi.advanceTimersByTimeAsync(120000)
    expect(mqtt.reconnects).toBe(0)
  })
})

describe('one-client contention hold (connection.py _one_client_refused/retry)', () => {
  it('holds a one-client printer after three failed logins in a row until retry()', async () => {
    const { mqtt, client, controller } = start('20024')
    mqtt.refuse()
    await vi.advanceTimersByTimeAsync(1000)
    mqtt.refuse()
    await vi.advanceTimersByTimeAsync(2000)
    expect(mqtt.reconnects).toBe(2)
    expect(client.held!()).toBe(false)
    mqtt.refuse()
    expect(client.held!()).toBe(true)
    await vi.advanceTimersByTimeAsync(3_600_000)
    expect(mqtt.reconnects).toBe(2)
    // The operator's Retry connects at once with the delay started over.
    expect(client.retry!()).toBe(true)
    expect(client.held!()).toBe(false)
    await vi.advanceTimersByTimeAsync(0)
    expect(mqtt.reconnects).toBe(3)
    mqtt.refuse()
    await reconnectsAfterFirst(mqtt)
    controller.abort()
  })

  async function reconnectsAfterFirst(mqtt: FakeMqtt) {
    const before = mqtt.reconnects
    await vi.advanceTimersByTimeAsync(999)
    expect(mqtt.reconnects).toBe(before)
    await vi.advanceTimersByTimeAsync(1)
    expect(mqtt.reconnects).toBe(before + 1)
  }

  it('resets the refusal count after a session opens', async () => {
    const { mqtt, client, controller } = start('20024')
    mqtt.refuse()
    await vi.advanceTimersByTimeAsync(1000)
    mqtt.refuse()
    await vi.advanceTimersByTimeAsync(2000)
    mqtt.open()
    mqtt.drop()
    await vi.advanceTimersByTimeAsync(4000)
    mqtt.refuse()
    await vi.advanceTimersByTimeAsync(8000)
    mqtt.refuse()
    expect(client.held!()).toBe(false)
    controller.abort()
  })

  it('never holds a printer that takes several LAN clients', async () => {
    const { mqtt, client, controller } = start('20030')
    for (const wait of [1000, 2000, 4000, 8000]) {
      mqtt.refuse()
      expect(client.held!()).toBe(false)
      await vi.advanceTimersByTimeAsync(wait)
    }
    expect(mqtt.reconnects).toBe(4)
    controller.abort()
  })

  it('retry() does nothing while connected or after stop', async () => {
    const { mqtt, client, controller } = start('20024')
    mqtt.open()
    expect(client.retry!()).toBe(false)
    controller.abort()
    await client.done
    expect(client.retry!()).toBe(false)
    expect(mqtt.reconnects).toBe(0)
  })
})

describe('stop cleanup (connection.py stop)', () => {
  it('abort while held, waiting or polling clears every timer and reports closed once', async () => {
    const held = start('20024')
    for (const wait of [1000, 2000, 0]) {
      held.mqtt.refuse()
      await vi.advanceTimersByTimeAsync(wait)
    }
    expect(held.client.held!()).toBe(true)
    held.controller.abort()
    await held.client.done
    expect(held.client.held!()).toBe(false)
    expect(held.states.filter((s) => s === 'closed')).toHaveLength(1)

    const waiting = start('20030')
    waiting.mqtt.drop()
    waiting.controller.abort()
    await waiting.client.done

    const polling = start('20030')
    polling.mqtt.open()
    published.length = 0
    await polling.client.close()
    await polling.client.close()
    expect(polling.states.filter((s) => s === 'closed')).toHaveLength(1)

    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(120000)
    expect(published).toHaveLength(0)
    expect(waiting.mqtt.reconnects).toBe(0)
    expect(held.mqtt.reconnects).toBe(2)
  })
})

describe('ported policy helpers', () => {
  it('flags exactly the one-client profiles and keeps reads only', () => {
    for (const id of ['20024', '20025', '20026', '20027', '20028', '20029'])
      expect(policy.kobraSingleClient(id)).toBe(true)
    for (const id of ['20030', '20021', '', 'unknown'])
      expect(policy.kobraSingleClient(id)).toBe(false)
    expect(policy.kobraPollQueries(false, true)).toEqual([
      ['info', 'query'],
      ['print', 'query'],
      ['multiColorBox', 'getInfo'],
    ])
    expect(policy.kobraCountRefusal('20030', 9)).toEqual({
      refusals: 9,
      held: false,
    })
    expect(policy.kobraCountRefusal('20024', 2)).toEqual({
      refusals: 3,
      held: true,
    })
  })
})
