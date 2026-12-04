import { describe, expect, it, vi } from 'vitest'
import { DriverRefusalError } from '../../packages/connector/src/control/driver-refusal.ts'
import {
  authorizePower,
  executePower,
  POWER_MARKER,
  POWER_METHOD,
  powerCommand,
  PowerRefused,
  readPowerDevices,
} from '../../packages/connector/src/moonraker/control-power.ts'

const objects = [POWER_MARKER, 'extruder']
const on = { device: 'lamp', on: true }
const off = { device: 'lamp', on: false }
const entry = { device: 'lamp', status: 'off', locked_while_printing: false }
const catalogue = { devices: [entry] }
const idle = {
  status: {
    print_stats: { state: 'standby' },
    extruder: { target: 0, power: 0 },
  },
}

/** In-process transport: answers reads by method and records every wire. */
function transport(replies: Record<string, unknown>) {
  return vi.fn(async (id: number, wire: string) => {
    const { method } = JSON.parse(wire) as { method: string }
    if (!(method in replies)) throw new Error(`Unexpected ${method} ${id}`)
    return replies[method]
  })
}

function run(args: unknown, request: ReturnType<typeof transport>) {
  const send = vi.fn(
    async (
      _wire: string,
      _command: string,
      _cap: number,
      _accepts: (result: unknown) => boolean,
    ) => 'sent',
  )
  const close = vi.fn(async () => {})
  const result = executePower(args, objects, 'command', request, send, close)
  return { result, send, close }
}

describe('power device catalogue', () => {
  it.each(['init', 'error', 'ON', ''])(
    'reports status %j as unknown and refuses to switch it',
    async (status) => {
      const read = vi.fn(async () => ({ devices: [{ ...entry, status }] }))
      await expect(readPowerDevices(read)).resolves.toEqual([
        { name: 'lamp', status: 'unknown', locked: false },
      ])
      await expect(authorizePower(on, objects, read)).rejects.toMatchObject({
        refusal: 'state',
      })
    },
  )

  it.each([
    ['no reply', undefined],
    ['a bare list', [entry]],
    ['no device list', {}],
    ['a non-list', { devices: { lamp: 'off' } }],
    ['an unnamed device', { devices: [{ ...entry, device: '' }] }],
    ['a long name', { devices: [{ ...entry, device: 'x'.repeat(129) }] }],
    ['no status', { devices: [{ ...entry, status: undefined }] }],
    [
      'a non-boolean lock',
      { devices: [{ ...entry, locked_while_printing: 0 }] },
    ],
    ['too many devices', { devices: Array.from({ length: 65 }, () => entry) }],
  ])('refuses %s after one read and writes nothing', async (_, reply) => {
    const request = transport({ [POWER_METHOD]: reply })
    const { result, send, close } = run(on, request)

    await expect(result).rejects.toBeInstanceOf(PowerRefused)
    await expect(result).rejects.toMatchObject({ refusal: 'state' })
    expect(request).toHaveBeenCalledTimes(1)
    expect(close).toHaveBeenCalledTimes(1)
    expect(send).not.toHaveBeenCalled()
  })
})

describe('power refusal before the write', () => {
  it.each([
    ['an extra argument', { ...on, force: true }],
    ['a toggle', { device: 'lamp', action: 'toggle' }],
    ['a text state', { device: 'lamp', on: 'off' }],
    ['no device', { on: true }],
    ['an empty device', { device: '', on: true }],
  ])('refuses %s without reading the printer', async (_, args) => {
    const request = transport({})
    const { result, send, close } = run(args, request)

    await expect(result).rejects.toMatchObject({ refusal: 'invalid-command' })
    expect(request).not.toHaveBeenCalled()
    expect(close).toHaveBeenCalledTimes(1)
    expect(send).not.toHaveBeenCalled()
  })

  it.each([
    ['an unlisted device', 'other', [entry]],
    ['a name differing in case', 'Lamp', [entry]],
    ['a duplicated name', 'lamp', [entry, entry]],
  ])('refuses %s as unsupported', async (_, device, devices) => {
    const request = transport({ [POWER_METHOD]: { devices } })
    const { result, send } = run({ device, on: true }, request)

    await expect(result).rejects.toMatchObject({
      refusal: 'unsupported-action',
    })
    expect(request).toHaveBeenCalledTimes(1)
    expect(send).not.toHaveBeenCalled()
  })

  it.each([
    ['no reply', undefined],
    ['no status', {}],
    ['no heater report', { status: { print_stats: { state: 'standby' } } }],
    [
      'textual zeroes',
      {
        status: {
          print_stats: { state: 'standby' },
          extruder: { target: '0', power: '0' },
        },
      },
    ],
  ])('keeps a relay on when the printer query returns %s', async (_, reply) => {
    const request = transport({
      [POWER_METHOD]: catalogue,
      'printer.objects.query': reply,
    })
    const { result, send } = run(off, request)

    await expect(result).rejects.toMatchObject({ refusal: 'state' })
    expect(request).toHaveBeenCalledTimes(2)
    expect(send).not.toHaveBeenCalled()
  })

  it('keeps a relay on when no heater can be checked', async () => {
    const read = vi.fn(async () => catalogue)
    await expect(
      authorizePower(off, [POWER_MARKER, 'heater_fan hotend'], read),
    ).rejects.toMatchObject({ refusal: 'state' })
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('does not retry a failed read', async () => {
    const request = transport({})
    const { result, send, close } = run(off, request)

    await expect(result).rejects.toMatchObject({ refusal: 'state' })
    expect(request).toHaveBeenCalledTimes(1)
    expect(close).toHaveBeenCalledTimes(1)
    expect(send).not.toHaveBeenCalled()
  })

  it('refuses to build a command the printer does not advertise', () => {
    expect(() => powerCommand(on, ['extruder'])).toThrow(DriverRefusalError)
  })
})

describe('the single power write', () => {
  it.each([
    { args: on, action: 'on', opposite: 'off', reads: 1 },
    { args: off, action: 'off', opposite: 'on', reads: 2 },
  ])(
    'sends $action once and acknowledges only the matching reply',
    async ({ args, action, opposite, reads }) => {
      const request = transport({
        [POWER_METHOD]: catalogue,
        'printer.objects.query': idle,
      })
      const { result, send, close } = run(args, request)

      await expect(result).resolves.toBe('sent')
      expect(request).toHaveBeenCalledTimes(reads)
      expect(close).not.toHaveBeenCalled()
      expect(send).toHaveBeenCalledTimes(1)
      const [wire, command, cap, accepts] = send.mock.calls[0]!
      expect(JSON.parse(wire)).toEqual({
        jsonrpc: '2.0',
        id: 2,
        method: 'machine.device_power.post_device',
        params: { device: 'lamp', action },
      })
      expect([command, cap]).toEqual(['command', 5000])

      // Moonraker answers the single-device request as { <name>: <state> }.
      expect(accepts({ lamp: action })).toBe(true)
      for (const reply of [
        undefined,
        null,
        'ok',
        [action],
        {},
        { lamp: opposite },
        { lamp: 'error' },
        { lamp: 'init' },
        { other: action },
        { device: 'other', status: action },
        { device: 'lamp', status: opposite },
      ])
        expect(accepts(reply), JSON.stringify(reply)).toBe(false)
    },
  )

  it('surfaces an uncertain write without sending it again', async () => {
    const failure = new Error('outcome unknown')
    const send = vi.fn(async () => {
      throw failure
    })
    await expect(
      executePower(
        on,
        objects,
        'command',
        transport({ [POWER_METHOD]: catalogue }),
        send,
        async () => {},
      ),
    ).rejects.toBe(failure)
    expect(send).toHaveBeenCalledTimes(1)
  })
})
