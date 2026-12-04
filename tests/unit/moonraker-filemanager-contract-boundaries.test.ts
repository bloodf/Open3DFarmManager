// Boundary contract of the Moonraker file manager. Pure in-process doubles: the
// fake reader records requests and nothing is ever written or deleted.
import { describe, expect, it, vi } from 'vitest'
import { DriverRefusalError } from '../../packages/connector/src/control/driver-refusal.ts'
import {
  FileOperationRefused,
  fileOperationAcknowledged,
  prepareFileOperation,
  requireStoppedPrinter,
} from '../../packages/connector/src/moonraker/control-file-manager.ts'

const printerState = (
  print: unknown = 'standby',
  klippy: unknown = 'ready',
) => ({
  status: { webhooks: { state: klippy }, print_stats: { state: print } },
})
const reader = (reply: unknown = printerState()) =>
  vi.fn((_method: string, _params: object) => Promise.resolve(reply))
const stateQuery = [
  'printer.objects.query',
  { objects: { webhooks: ['state'], print_stats: ['state'] } },
]

async function expectRefusal(
  pending: Promise<unknown>,
  refusal: DriverRefusalError['refusal'],
) {
  const error = await pending.then(
    () => undefined,
    (reason: unknown) => reason,
  )
  expect(error).toBeInstanceOf(FileOperationRefused)
  expect(error).toBeInstanceOf(DriverRefusalError)
  expect(error).toMatchObject({ refusal })
}

const unsafePaths: [string, string][] = [
  ['empty', ''],
  ['absolute', '/part.gcode'],
  ['empty segment', 'parts//part.gcode'],
  ['trailing slash', 'parts/'],
  ['current directory', '.'],
  ['parent directory', '..'],
  ['inner current segment', 'parts/./part.gcode'],
  ['inner parent segment', 'parts/../part.gcode'],
  ['leading space', ' part.gcode'],
  ['trailing space', 'part.gcode '],
  ['padded segment', 'parts/ part.gcode'],
  ['backslash', 'parts\\part.gcode'],
  ['percent escape', '%2e%2e/printer.cfg'],
  ['root or drive prefix', 'config:printer.cfg'],
  ['NUL', 'part\u0000.gcode'],
  ['newline', 'part\n.gcode'],
  ['DEL', 'part\u007f.gcode'],
  ['C1 control', 'part\u0085.gcode'],
  ['over 255 characters', 'a'.repeat(256)],
]
const pathSlots: [string, (path: string) => object][] = [
  ['delete path', (path) => ({ op: 'delete', path })],
  ['mkdir path', (path) => ({ op: 'mkdir', path })],
  ['move source', (path) => ({ op: 'move', path, to: 'safe.gcode' })],
  ['move destination', (to) => ({ op: 'move', path: 'safe.gcode', to })],
]

describe.each(pathSlots)('unsafe %s', (_slot, build) => {
  it.each(unsafePaths)(
    'refuses %s without contacting the printer',
    async (_name, path) => {
      const read = reader()
      await expectRefusal(
        prepareFileOperation(build(path), read),
        'invalid-command',
      )
      expect(read).not.toHaveBeenCalled()
    },
  )
})

describe('malformed file operations', () => {
  it.each<[string, unknown]>([
    ['undefined', undefined],
    ['null', null],
    ['a string', 'delete part.gcode'],
    ['an array', [{ op: 'delete', path: 'part.gcode' }]],
    ['an empty object', {}],
    ['a missing op', { path: 'part.gcode' }],
    ['a missing path', { op: 'delete' }],
    ['a missing destination', { op: 'move', path: 'part.gcode' }],
    ['a numeric path', { op: 'delete', path: 1 }],
    ['a list of paths', { op: 'delete', path: ['a.gcode', 'b.gcode'] }],
    ['a copy', { op: 'copy', path: 'a.gcode', to: 'b.gcode' }],
    ['a directory removal', { op: 'delete_directory', path: 'parts' }],
    ['a forced delete', { op: 'delete', path: 'parts', force: true }],
    ['a chosen root', { op: 'delete', path: 'printer.cfg', root: 'config' }],
    ['a delete destination', { op: 'delete', path: 'a', to: 'b' }],
    ['a mkdir destination', { op: 'mkdir', path: 'a', to: 'b' }],
  ])('refuses %s without contacting the printer', async (_name, args) => {
    const read = reader()
    await expectRefusal(prepareFileOperation(args, read), 'invalid-command')
    expect(read).not.toHaveBeenCalled()
  })
})

describe('prepared calls', () => {
  it.each([
    [
      { op: 'delete', path: 'parts/part.gcode' },
      'server.files.delete_file',
      { path: 'gcodes/parts/part.gcode' },
    ],
    [
      { op: 'mkdir', path: 'config' },
      'server.files.post_directory',
      { path: 'gcodes/config' },
    ],
    [
      { op: 'move', path: 'part.gcode', to: 'config/printer.cfg' },
      'server.files.move',
      { source: 'gcodes/part.gcode', dest: 'gcodes/config/printer.cfg' },
    ],
    [
      { op: 'delete', path: 'a'.repeat(255) },
      'server.files.delete_file',
      { path: `gcodes/${'a'.repeat(255)}` },
    ],
  ])(
    'keeps %j under gcodes and only reads the printer state',
    async (args, method, params) => {
      const read = reader()
      await expect(prepareFileOperation(args, read)).resolves.toStrictEqual({
        method,
        params,
      })
      expect(read.mock.calls).toEqual([stateQuery])
    },
  )
})

describe('printer state gate', () => {
  it.each(['standby', 'complete', 'cancelled'])(
    'accepts a ready printer in %s',
    async (state) => {
      await expect(
        requireStoppedPrinter(reader(printerState(state))),
      ).resolves.toBeUndefined()
    },
  )

  it.each<[string, unknown]>([
    ['printing', printerState('printing')],
    ['paused', printerState('paused')],
    ['print error', printerState('error')],
    [
      'unreported print state',
      { status: { webhooks: { state: 'ready' }, print_stats: {} } },
    ],
    ['unknown print state', printerState('resuming')],
    ['Klippy starting', printerState('standby', 'startup')],
    ['Klippy shutdown', printerState('standby', 'shutdown')],
    ['Klippy error', printerState('standby', 'error')],
    ['missing webhooks', { status: { print_stats: { state: 'standby' } } }],
    ['missing print_stats', { status: { webhooks: { state: 'ready' } } }],
    ['empty status', { status: {} }],
    ['null reply', null],
    ['no reply', undefined],
  ])('refuses %s after one read and no retry', async (_name, reply) => {
    // `reader(undefined)` would take the default reply, so build it directly.
    const read = vi.fn(() => Promise.resolve(reply))
    await expectRefusal(
      prepareFileOperation({ op: 'delete', path: 'part.gcode' }, read),
      'state',
    )
    expect(read.mock.calls).toEqual([stateQuery])
  })

  it('reports a failed read as a state refusal without retrying', async () => {
    const read = vi.fn(() => Promise.reject(new Error('socket closed')))
    await expectRefusal(
      prepareFileOperation({ op: 'delete', path: 'part.gcode' }, read),
      'state',
    )
    expect(read).toHaveBeenCalledTimes(1)
  })
})

const reply = (action: string, path: string, root = 'gcodes') => ({
  action,
  item: { root, path },
})

describe('acknowledgement', () => {
  const remove = { op: 'delete', path: 'part.gcode' }
  const mkdir = { op: 'mkdir', path: 'parts' }
  const move = { op: 'move', path: 'part.gcode', to: 'parts/part.gcode' }

  it.each([
    [remove, reply('delete_file', 'part.gcode')],
    [mkdir, reply('create_dir', 'parts')],
    [move, reply('move_file', 'parts/part.gcode')],
  ])('accepts the matching reply to %j', (args, result) => {
    expect(fileOperationAcknowledged(result, args)).toBe(true)
  })

  it.each<[string, object, unknown]>([
    ['another action', remove, reply('create_dir', 'part.gcode')],
    ['a removed directory', remove, reply('delete_dir', 'part.gcode')],
    ['another root', remove, reply('delete_file', 'part.gcode', 'config')],
    ['another file', remove, reply('delete_file', 'other.gcode')],
    ['a prefixed path', remove, reply('delete_file', 'gcodes/part.gcode')],
    ['the move source', move, reply('move_file', 'part.gcode')],
    ['a created file', mkdir, reply('create_file', 'parts')],
    ['no item', remove, { action: 'delete_file' }],
    ['no action', remove, { item: { root: 'gcodes', path: 'part.gcode' } }],
    ['a bare ok', remove, 'ok'],
    ['null', remove, null],
  ])('does not accept %s', (_name, args, result) => {
    expect(fileOperationAcknowledged(result, args)).toBe(false)
  })

  it('does not accept any reply for invalid arguments', () => {
    expect(
      fileOperationAcknowledged(reply('delete_file', '../printer.cfg'), {
        op: 'delete',
        path: '../printer.cfg',
      }),
    ).toBe(false)
  })
})
