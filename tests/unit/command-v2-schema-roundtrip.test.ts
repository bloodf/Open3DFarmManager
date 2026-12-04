// Every command the v2 schema lets a browser sign must decode again, and the
// parser limits must not accept anything beyond that (#576, #668).
import { beforeAll, describe, expect, test } from 'vitest'
import { randomBytes, randomUUID } from 'node:crypto'
import {
  MAX_COMMAND_V2_WIRE_BYTES,
  decodeCommandV2,
  encodeCommandV2,
  signCommandV2,
  verifyCommandV2,
} from '../../packages/farm-protocol/src/command-v2.ts'
import { canonicalize } from '../../packages/farm-protocol/src/canonical.ts'
import {
  ExtendedControlAction,
  GCODE_LINE_MAX_BYTES,
  MACRO_PARAM_MAX_KEYS,
  MACRO_PARAM_MAX_VALUE_CHARS,
  QUEUE_OP_MAX_ITEMS,
} from '../../packages/farm-protocol/src/control-actions.ts'
import {
  JsonReadError,
  parseBoundedJson,
  type JsonLimits,
} from '../../packages/farm-protocol/src/json.ts'

/** Root, 15 scalar fields, `args`, then three print keys and 64 AMS entries. */
const LARGEST_SHAPE_VALUES = 84

let privateKey: CryptoKey
let publicKey: unknown

beforeAll(async () => {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify'],
  )
  privateKey = pair.privateKey
  const { kty, crv, x, y } = await crypto.subtle.exportKey(
    'jwk',
    pair.publicKey,
  )
  publicKey = { kty, crv, x, y }
})

function command(action: string, args: object) {
  return {
    v: 2,
    purpose: action === 'pause' ? 'printer-pause' : 'printer-control',
    cmd_id: randomUUID(),
    farm_id: randomUUID(),
    agent_id: randomUUID(),
    account_id: 'a'.repeat(128),
    key_id: randomUUID(),
    transport_id: randomUUID(),
    capability_id: randomUUID(),
    assignment_id: randomUUID(),
    action,
    args,
    issued_at: Number.MAX_SAFE_INTEGER - 5000,
    expires_at: Number.MAX_SAFE_INTEGER,
    nonce: randomBytes(16).toString('base64url'),
  }
}

/** Signs any object, so refusals are never explained by a missing signature. */
async function signUnchecked(input: object) {
  const sig = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    privateKey,
    new TextEncoder().encode(
      'Open3DFarmManager/printer-command/v2\0' + canonicalize(input),
    ),
  )
  return { ...input, sig: Buffer.from(sig).toString('base64url') }
}

const items = (count: number, item: (index: string) => string) =>
  Array.from({ length: count }, (_, index) =>
    item(String(index).padStart(2, '0')),
  )
const named = (length: number) => (index: string) =>
  index + 'f'.repeat(length - index.length)
const params = (count: number) =>
  Object.fromEntries(
    items(count, (index) => 'P' + index + 'x'.repeat(29)).map((key) => [
      key,
      'v'.repeat(MACRO_PARAM_MAX_VALUE_CHARS),
    ]),
  )
const amsMapping = (count: number) => Array<number>(count).fill(255)
const sha = 'a'.repeat(64)
const printFile = 'f'.repeat(255)
const configPath = 'c'.repeat(191) + '.cfg'

/** The widest legal arguments of every action, one entry per variant. */
const LARGEST: Record<ExtendedControlAction, object[]> = {
  pause: [{}],
  resume: [{}],
  cancel: [{}],
  emergency_stop: [{}],
  firmware_restart: [{}],
  unload_filament: [{}],
  motors_off: [{}],
  clear_hold: [{}],
  set_temperature: [{ heater: 'extruder', target_c: 300 }],
  set_tool_temperature: [{ tool: 3, target_c: 300 }],
  set_fan: [{ fan: 'f'.repeat(64), percent: 100 }],
  home: [{ axes: ['x', 'y', 'z'] }],
  set_light: [{ on: false }],
  set_speed: [{ level: 'ludicrous' }],
  start_print: [{ file: printFile, plate: 1000, ams_mapping: amsMapping(64) }],
  start_library_print: [
    { sha256: sha, plate: 1000, ams_mapping: amsMapping(64) },
  ],
  service: [{ op: 'moonraker_restart' }],
  power: [{ device: 'd'.repeat(128), on: false }],
  timelapse: [{ op: 'render' }, { op: 'delete', file: 't'.repeat(255) }],
  run_macro: [{ name: 'M'.repeat(64), params: params(MACRO_PARAM_MAX_KEYS) }],
  config_write: [
    { path: configPath, base_sha256: sha, sha256: sha, restart: false },
    {
      path: configPath,
      base_sha256: sha,
      backup: `${configPath}.openfarm-${'1'.repeat(13)}.bak`,
      restart: false,
    },
  ],
  load_filament: [{ tray: 135 }],
  jog: [{ axis: 'x', distance_mm: -99.99, feed: 18000 }],
  z_babystep: [{ delta_mm: -0.099 }],
  set_factor: [{ speed_pct: 300, flow_pct: 150 }],
  extrude: [{ tool: 15, length_mm: -49.5, feed: 6000 }],
  file_op: [
    { op: 'delete', path: 'p'.repeat(255) },
    { op: 'mkdir', path: 'p'.repeat(255) },
    { op: 'move', path: 'p'.repeat(255), to: 'q'.repeat(255) },
  ],
  exclude_object: [{ name: 'o'.repeat(128) }],
  set_led: [{ name: 'l'.repeat(64), r: 255, g: 255, b: 255, w: 255 }],
  set_pin: [{ name: 'p'.repeat(64), value: 0.123456789 }],
  queue_op: [
    { op: 'add', files: items(QUEUE_OP_MAX_ITEMS, named(200)) },
    { op: 'add', files: [named(255)('00')] },
    { op: 'remove', job_ids: items(QUEUE_OP_MAX_ITEMS, named(64)) },
    { op: 'jump', job_ids: [named(64)('00')] },
    { op: 'start' },
    { op: 'pause' },
  ],
  bed_mesh: [{ op: 'calibrate', profile: 'm'.repeat(32) }],
  gcode: [{ line: 'G'.repeat(GCODE_LINE_MAX_BYTES) }],
  confirm_collection: [{ attempt: '9'.repeat(16) }],
  set_camera_stream: [{ on: false }],
  set_filament_slot: [{ tray: 3, material: 'PETG-CF', color: '#FFFFFF' }],
}
const variants = Object.entries(LARGEST).flatMap(([action, list]) =>
  list.map((args, index) => [action, index, args] as const),
)

/** Smallest limit the real parser visitor accepts for this wire. */
function smallestLimit(wire: string, limit: keyof JsonLimits): number {
  for (let value = 1; value <= MAX_COMMAND_V2_WIRE_BYTES; value++)
    try {
      parseBoundedJson(wire, {
        maxBytes: MAX_COMMAND_V2_WIRE_BYTES,
        maxStringChars: MAX_COMMAND_V2_WIRE_BYTES,
        [limit]: value,
      })
      return value
    } catch {
      continue
    }
  throw new Error('No accepted limit')
}

function readErrorCode(wire: string): string | undefined {
  try {
    decodeCommandV2(wire)
  } catch (error) {
    return error instanceof JsonReadError ? error.code : undefined
  }
  return undefined
}

async function expectRoundTrip(action: string, args: object) {
  const signed = await signCommandV2(command(action, args), privateKey)
  const decoded = decodeCommandV2(encodeCommandV2(signed))
  expect(decoded).toEqual(signed)
  expect(await verifyCommandV2(decoded, publicKey)).toBe(true)
}

async function expectRefused(action: string, args: object) {
  const input = command(action, args)
  const signed = await signUnchecked(input)
  await expect(signCommandV2(input, privateKey)).rejects.toThrow()
  expect(() => encodeCommandV2(signed)).toThrow()
  expect(() => decodeCommandV2(canonicalize(signed))).toThrow()
  expect(await verifyCommandV2(signed, publicKey)).toBe(false)
}

test('the largest argument table covers every current action', () => {
  expect(Object.keys(LARGEST).sort()).toEqual(
    [...ExtendedControlAction.options].sort(),
  )
})

test.each(variants)(
  'the widest %s arguments (variant %i) are signed, encoded and decoded',
  async (action, _index, args) => {
    await expectRoundTrip(action, args)
  },
)

test('the parser visitor counts 84 values and 256 characters at most', async () => {
  const measured = await Promise.all(
    variants.map(async ([action, , args]) => {
      const wire = canonicalize(await signUnchecked(command(action, args)))
      return {
        values: smallestLimit(wire, 'maxValues'),
        chars: smallestLimit(wire, 'maxStringChars'),
        depth: smallestLimit(wire, 'maxDepth'),
      }
    }),
  )
  expect(Math.max(...measured.map((m) => m.values))).toBe(LARGEST_SHAPE_VALUES)
  expect(Math.max(...measured.map((m) => m.chars))).toBe(GCODE_LINE_MAX_BYTES)
  expect(Math.max(...measured.map((m) => m.depth))).toBe(4)
})

describe('one step past a schema maximum is still refused', () => {
  test.each<[string, string, object]>([
    [
      'AMS entry on a print',
      'start_print',
      { file: printFile, plate: 1000, ams_mapping: amsMapping(65) },
    ],
    [
      'AMS entry on a library print',
      'start_library_print',
      { sha256: sha, plate: 1000, ams_mapping: amsMapping(65) },
    ],
    [
      'queue file',
      'queue_op',
      { op: 'add', files: items(QUEUE_OP_MAX_ITEMS + 1, named(8)) },
    ],
    [
      'queue job',
      'queue_op',
      { op: 'remove', job_ids: items(QUEUE_OP_MAX_ITEMS + 1, named(8)) },
    ],
    [
      'macro parameter',
      'run_macro',
      { name: 'M', params: params(MACRO_PARAM_MAX_KEYS + 1) },
    ],
    [
      'G-code character',
      'gcode',
      { line: 'G'.repeat(GCODE_LINE_MAX_BYTES + 1) },
    ],
    // These fit the wider parser string limit; only the schema refuses them.
    ['print file character', 'start_print', { file: 'f'.repeat(256) }],
    [
      'queue file character',
      'queue_op',
      { op: 'add', files: [named(256)('0')] },
    ],
    ['file path character', 'file_op', { op: 'delete', path: 'p'.repeat(256) }],
    [
      'timelapse file character',
      'timelapse',
      { op: 'delete', file: 't'.repeat(256) },
    ],
  ])('%s', async (_name, action, args) => {
    await expectRefused(action, args)
  })

  test('the parser stops an 85th value and a 257th character', async () => {
    const values = await signUnchecked(
      command('start_library_print', {
        sha256: sha,
        plate: 1,
        ams_mapping: amsMapping(65),
      }),
    )
    expect(readErrorCode(canonicalize(values))).toBe('value-limit')
    const chars = await signUnchecked(
      command('gcode', { line: 'G'.repeat(GCODE_LINE_MAX_BYTES + 1) }),
    )
    expect(readErrorCode(canonicalize(chars))).toBe('string-limit')
  })

  test('arguments nested past depth four are stopped by the parser', async () => {
    const deep = await signUnchecked(
      command('start_print', { file: 'a.gcode', ams_mapping: [[0]] }),
    )
    expect(readErrorCode(canonicalize(deep))).toBe('depth-limit')
  })

  test('the largest shape stays canonical, unique-keyed and signed', async () => {
    const signed = await signCommandV2(
      command('start_library_print', LARGEST.start_library_print[0]!),
      privateKey,
    )
    const wire = encodeCommandV2(signed)
    expect(() => decodeCommandV2(' ' + wire)).toThrow()
    expect(() => decodeCommandV2(wire.replace('{', '{"v":2,'))).toThrow()
    expect(
      await verifyCommandV2(
        {
          ...signed,
          args: { ...signed.args, ams_mapping: amsMapping(63) },
        },
        publicKey,
      ),
    ).toBe(false)
  })
})

describe('the 8192 byte ceiling', () => {
  /** A full queue whose signed wire is exactly `bytes` long. */
  async function queueOfBytes(bytes: number) {
    const files = items(QUEUE_OP_MAX_ITEMS, named(2))
    const input = command('queue_op', { op: 'add', files })
    let missing =
      bytes - Buffer.byteLength(canonicalize(await signUnchecked(input)))
    for (let index = 0; index < files.length && missing > 0; index++) {
      const added = Math.min(missing, 255 - files[index]!.length)
      files[index] += 'f'.repeat(added)
      missing -= added
    }
    expect(missing).toBe(0)
    return input
  }

  test('a wire of exactly the ceiling round trips', async () => {
    const signed = await signCommandV2(
      await queueOfBytes(MAX_COMMAND_V2_WIRE_BYTES),
      privateKey,
    )
    const wire = encodeCommandV2(signed)
    expect(Buffer.byteLength(wire)).toBe(MAX_COMMAND_V2_WIRE_BYTES)
    expect(decodeCommandV2(wire)).toEqual(signed)
  })

  test('one byte more is refused by signer, encoder and decoder', async () => {
    const input = await queueOfBytes(MAX_COMMAND_V2_WIRE_BYTES + 1)
    const signed = await signUnchecked(input)
    await expect(signCommandV2(input, privateKey)).rejects.toThrow(
      'Command v2 byte limit exceeded',
    )
    expect(() => encodeCommandV2(signed)).toThrow(
      'Command v2 byte limit exceeded',
    )
    expect(() => decodeCommandV2(canonicalize(signed))).toThrow(
      'Invalid command v2 frame',
    )
  })

  test.each([
    ['ASCII', 'f'],
    ['multibyte', 'é'],
  ])(
    'a schema-legal full queue of %s 255 character names never gets a wire',
    async (_name, unit) => {
      const input = command('queue_op', {
        op: 'add',
        files: items(QUEUE_OP_MAX_ITEMS, (index) => index + unit.repeat(253)),
      })
      const signed = await signUnchecked(input)
      await expect(signCommandV2(input, privateKey)).rejects.toThrow(
        'Command v2 byte limit exceeded',
      )
      expect(() => encodeCommandV2(signed)).toThrow(
        'Command v2 byte limit exceeded',
      )
      expect(() => decodeCommandV2(canonicalize(signed))).toThrow()
    },
  )
})
