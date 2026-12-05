import { describe, expect, it } from 'vitest'
import { createKobraLinkClient } from '../../packages/connector/src/kobralink/client.ts'
import { KobraLinkExtendedCommand } from '../../packages/connector/src/kobralink/extended-control.ts'
import { createControlFixture } from '../fixtures/kobralink-integration/control.ts'

async function ready() {
  const fixture = createControlFixture()
  const origin = 'http://127.0.0.1:7100'
  const client = createKobraLinkClient({
    origin,
    allowedOrigins: [origin],
    fetch: fixture.fetch,
  })
  await client.authenticate({
    ownership: 'fresh_owned',
    mode: 'signin',
    name: 'Connector',
    email: 'c@example.test',
    password: 'synthetic-password',
  })
  return { client, ...fixture }
}
describe('KobraLink print control', () => {
  it.each(['pause', 'resume', 'cancel'] as const)(
    'accepts %s through the pinned CoreController route',
    async (action) => {
      const f = await ready()
      f.state.printState = action === 'resume' ? 'paused' : 'printing'
      expect(await f.client.controlPrinter('printer-1', action)).toEqual({
        accepted: true,
        confirmed: false,
      })
      expect(f.commands).toEqual([action])
    },
  )
  it.each([
    ['pause', 'paused'],
    ['resume', 'printing'],
    ['resume', 'pausing'],
  ] as const)('rejects %s while %s', async (action, state) => {
    const f = await ready()
    f.state.printState = state
    await expect(
      f.client.controlPrinter('printer-1', action),
    ).rejects.toMatchObject({ code: 'unsupported_state' })
    expect(f.commands).toEqual([])
  })
  it.each(['paused', 'pausing'])('allows cancel while %s', async (state) => {
    const f = await ready()
    f.state.printState = state
    expect(await f.client.controlPrinter('printer-1', 'cancel')).toEqual({
      accepted: true,
      confirmed: false,
    })
    expect(f.commands).toEqual(['cancel'])
  })
  it('validates printer identifiers before transport', async () => {
    const f = await ready()
    await expect(
      f.client.controlPrinter('../other', 'pause'),
    ).rejects.toMatchObject({ code: 'invalid' })
    expect(f.commands).toEqual([])
  })
  it.each(['standby', 'complete', 'error', 'unknown'])(
    'rejects unsupported state %s without a write',
    async (state) => {
      const f = await ready()
      f.state.printState = state
      await expect(
        f.client.controlPrinter('printer-1', 'cancel'),
      ).rejects.toMatchObject({ code: 'unsupported_state' })
      expect(f.commands).toEqual([])
    },
  )
  it.each([400, 502, 503])(
    'sanitizes bridge error %s without retry',
    async (status) => {
      const f = await ready()
      f.state.status = status
      try {
        await f.client.controlPrinter('printer-1', 'pause')
        expect.fail('must reject')
      } catch (error) {
        expect(error).toMatchObject({
          code: status === 400 ? 'invalid' : 'unavailable',
        })
        expect(String(error)).not.toContain(f.token)
        expect(JSON.stringify(error)).not.toContain(f.token)
      }
      expect(f.commands).toEqual(['pause'])
    },
  )
  it('clears an expired session and never sends a control write', async () => {
    const f = await ready()
    f.state.expired = true
    await expect(f.client.controlPrinter('printer-1', 'pause')).rejects.toThrow(
      'KobraLink: unauthorized',
    )
    f.state.expired = false
    await expect(f.client.controlPrinter('printer-1', 'pause')).rejects.toThrow(
      'KobraLink: unauthorized',
    )
    expect(f.commands).toEqual([])
  })
  it('handles expiry on the write without retry or token disclosure', async () => {
    const f = await ready()
    f.state.status = 401
    await expect(f.client.controlPrinter('printer-1', 'pause')).rejects.toThrow(
      'KobraLink: unauthorized',
    )
    await expect(f.client.controlPrinter('printer-1', 'pause')).rejects.toThrow(
      'KobraLink: unauthorized',
    )
    expect(f.commands).toEqual(['pause'])
  })
  it('rejects stale and disconnected observations', async () => {
    const f = await ready()
    f.state.updatedAt = 0
    await expect(
      f.client.controlPrinter('printer-1', 'pause'),
    ).rejects.toMatchObject({ code: 'unavailable' })
    f.state.updatedAt = Date.now()
    f.state.connected = false
    await expect(
      f.client.controlPrinter('printer-1', 'pause'),
    ).rejects.toMatchObject({ code: 'unavailable' })
    expect(f.commands).toEqual([])
  })
  it('rejects mismatched identity and malformed acceptance', async () => {
    const f = await ready()
    f.state.id = 'other'
    await expect(
      f.client.controlPrinter('printer-1', 'pause'),
    ).rejects.toMatchObject({ code: 'identity_changed' })
    expect(f.commands).toEqual([])
    f.state.id = 'printer-1'
    f.state.malformed = true
    await expect(
      f.client.controlPrinter('printer-1', 'pause'),
    ).rejects.toMatchObject({ code: 'invalid' })
  })
  it.each([
    [
      {
        action: 'set_temperature',
        args: { heater: 'extruder', target_c: 215 },
      },
      'temperature',
      { nozzle: 215 },
    ],
    [
      { action: 'set_temperature', args: { heater: 'bed', target_c: 60 } },
      'temperature',
      { bed: 60 },
    ],
    [
      { action: 'set_fan', args: { fan: 'part', percent: 45 } },
      'fan',
      { speed: 45 },
    ],
    [{ action: 'set_light', args: { on: true } }, 'light', { on: true }],
    [{ action: 'set_speed', args: { level: 'silent' } }, 'speed', { mode: 1 }],
    [
      { action: 'set_speed', args: { level: 'standard' } },
      'speed',
      { mode: 2 },
    ],
    [{ action: 'set_speed', args: { level: 'sport' } }, 'speed', { mode: 3 }],
    [
      { action: 'home', args: { axes: ['y'] } },
      'axis',
      { axis: 2, moveType: 2, distance: 0 },
    ],
    [
      { action: 'home', args: { axes: ['x', 'y', 'z'] } },
      'axis',
      { axis: 4, moveType: 2, distance: 0 },
    ],
    [
      { action: 'start_print', args: { file: 'job.gcode' } },
      'printer-files/print',
      { filename: 'job.gcode', sizeBytes: 0 },
    ],
  ] as const)(
    'prepares one guarded %j request',
    async (command, path, body) => {
      const f = await ready()
      f.state.printState = 'standby'
      const prepared = await f.client.prepareGuardedControl(
        { id: 'printer-1', deviceId: 'synthetic-device' },
        { kind: 'extended', command: KobraLinkExtendedCommand.parse(command) },
        new AbortController().signal,
      )
      expect(f.extended).toEqual([])
      expect(prepared.send()).toBeUndefined()
      expect(f.extended).toEqual([
        { path: `/api/v1/printers/printer-1/${path}`, body },
      ])
      expect(await prepared.waitForAcknowledgement()).toEqual({
        acknowledged: true,
      })
    },
  )
})
