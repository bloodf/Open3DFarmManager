import { describe, expect, it } from 'vitest'
import {
  ExcludeObjectRefusal,
  excludeObjectProbe,
  excludeObjectWire,
} from '../../packages/connector/src/moonraker/control-print-status.ts'
import { DriverRefusalError } from '../../packages/connector/src/control/driver-refusal.ts'

const args = { name: 'part_1' }
const status = (overrides: Record<string, unknown> = {}) => ({
  eventtime: 1,
  status: {
    webhooks: { state: 'ready' },
    print_stats: { state: 'printing' },
    exclude_object: {
      objects: [{ name: 'part_1' }, { name: 'part_2' }],
      excluded_objects: [],
    },
    ...overrides,
  },
})

/** The typed refusal is what lets a dispatcher record "nothing was sent". */
function refusal(
  message: string,
  reason: DriverRefusalError['refusal'],
  commandArgs: unknown,
  result: unknown,
) {
  let thrown: unknown
  let wire: string | undefined
  try {
    wire = excludeObjectWire(commandArgs, result)
  } catch (error) {
    thrown = error
  }
  expect(wire).toBeUndefined()
  expect(thrown).toBeInstanceOf(ExcludeObjectRefusal)
  expect(thrown).toBeInstanceOf(DriverRefusalError)
  expect(thrown).toMatchObject({ message, refusal: reason })
}

describe('exclude-object preflight boundaries', () => {
  it.each(['printing', 'paused'])(
    'builds the exact command while %s',
    (state) => {
      expect(
        JSON.parse(excludeObjectWire(args, status({ print_stats: { state } }))),
      ).toEqual({
        jsonrpc: '2.0',
        id: 2,
        method: 'printer.gcode.script',
        params: { script: 'EXCLUDE_OBJECT NAME=part_1' },
      })
    },
  )

  it.each([
    ['no reply', undefined],
    ['a null reply', null],
    ['a text reply', 'ok'],
    ['an array reply', [status()]],
    ['an empty result', {}],
    ['a null status', { status: null }],
    ['an RPC error body', { error: { code: 400, message: 'Klippy Error' } }],
    ['an unparsed RPC envelope', { jsonrpc: '2.0', id: 11, result: status() }],
  ])('refuses %s without a command', (_, result) => {
    refusal('Object exclusion requires an active print', 'state', args, result)
  })

  it.each([
    ['missing print stats', { print_stats: undefined }],
    ['missing print state', { print_stats: {} }],
    ['a null print state', { print_stats: { state: null } }],
    ['a non-text print state', { print_stats: { state: ['printing'] } }],
    ['an unknown print state', { print_stats: { state: 'resuming' } }],
    ['a differently cased state', { print_stats: { state: 'PRINTING' } }],
    ['a standby printer', { print_stats: { state: 'standby' } }],
    ['a completed print', { print_stats: { state: 'complete' } }],
    ['a cancelled print', { print_stats: { state: 'cancelled' } }],
    ['a failed print', { print_stats: { state: 'error' } }],
    ['missing webhooks', { webhooks: undefined }],
    ['Klipper starting', { webhooks: { state: 'startup' } }],
    ['Klipper shut down', { webhooks: { state: 'shutdown' } }],
    ['Klipper in error', { webhooks: { state: 'error' } }],
  ])('refuses %s', (_, overrides) => {
    refusal(
      'Object exclusion requires an active print',
      'state',
      args,
      status(overrides),
    )
  })

  it.each([
    ['no exclude_object status', undefined],
    ['no object list', { excluded_objects: [] }],
    ['a non-list of objects', { objects: { name: 'part_1' } }],
    ['bare names as objects', { objects: ['part_1'], excluded_objects: [] }],
    ['only other objects', { objects: [null, { name: 'part_10' }] }],
  ])('refuses %s', (_, excludeObject) => {
    refusal(
      'Unknown print object',
      'state',
      args,
      status({ exclude_object: excludeObject }),
    )
  })

  it.each([
    ['a missing excluded list', undefined],
    ['a null excluded list', null],
    ['a text excluded list', 'part_2'],
    ['an already excluded object', ['part_1']],
    ['object entries in the excluded list', [{ name: 'part_1' }]],
    ['a null entry in the excluded list', [null]],
    ['a nested excluded list', [['part_1']]],
    ['a partly malformed excluded list', ['part_2', 7]],
  ])('refuses %s', (_, excluded) => {
    refusal(
      'Print object unavailable',
      'state',
      args,
      status({
        exclude_object: {
          objects: [{ name: 'part_1' }],
          excluded_objects: excluded,
        },
      }),
    )
  })

  it('still allows an object when only another one is excluded', () => {
    const result = status({
      exclude_object: {
        objects: [{ name: 'part_1' }],
        excluded_objects: ['part_2'],
      },
    })
    expect(excludeObjectWire(args, result)).toContain(
      'EXCLUDE_OBJECT NAME=part_1',
    )
  })

  it.each([
    ['no arguments', undefined],
    ['no name', {}],
    ['an empty name', { name: '' }],
    ['a non-text name', { name: 1 }],
    ['a second G-code line', { name: 'part_1\nM112' }],
    ['an extra parameter', { name: 'part_1 RESET=1' }],
    ['an extra argument', { name: 'part_1', reset: true }],
    ['an oversized name', { name: 'a'.repeat(129) }],
  ])('rejects %s as an invalid command', (_, commandArgs) => {
    refusal(
      'Invalid print object name',
      'invalid-command',
      commandArgs,
      status(),
    )
  })

  it('probes only the state the preflight reads, with the caller id', () => {
    expect(JSON.parse(excludeObjectProbe(11))).toEqual({
      jsonrpc: '2.0',
      id: 11,
      method: 'printer.objects.query',
      params: {
        objects: {
          print_stats: ['state'],
          webhooks: ['state'],
          exclude_object: ['objects', 'excluded_objects'],
        },
      },
    })
  })
})
