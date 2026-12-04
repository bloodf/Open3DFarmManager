import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  MoonrakerReadError,
  parseMoonrakerHttpResult,
  parseMoonrakerServerInfo,
  parseMoonrakerSnapshot,
  type MoonrakerReadErrorCode,
} from '../../packages/connector/src/moonraker/parse.ts'

// Synthetic in-process frames only: no network, simulator or printer.
const context = { printerKey: 'synthetic', observedAt: 1000 }
const maxFrameBytes = 256 * 1024

function status(overrides: Record<string, unknown> = {}) {
  return {
    webhooks: { state: 'ready' },
    print_stats: { state: 'printing' },
    virtual_sdcard: { progress: 0.5 },
    ...overrides,
  }
}
function frame(value: unknown = status(), eventtime: unknown = 1) {
  return JSON.stringify({ result: { eventtime, status: value } })
}
/** The projection of a frame that carries nothing beyond the required fields. */
const requiredOnly = { ...context, state: 'printing', progress: 0.5 }

function rejects(read: () => unknown, code: MoonrakerReadErrorCode) {
  assert.throws(read, (error) => {
    assert.ok(error instanceof MoonrakerReadError, String(error))
    assert.equal(error.code, code)
    // Fixed text only: nothing the remote sent travels with the refusal.
    assert.equal(error.message, `Moonraker response rejected: ${code}`)
    assert.equal(error.cause, undefined)
    return true
  })
}

test('the frame byte limit is inclusive and counted in UTF-8', () => {
  // Trailing whitespace fills the frame without touching the other limits.
  const wire = '{"result":""}'
  const padded = (bytes: number) => wire + ' '.repeat(bytes - wire.length)
  assert.equal(parseMoonrakerHttpResult(padded(maxFrameBytes)), '')
  rejects(
    () => parseMoonrakerHttpResult(padded(maxFrameBytes + 1)),
    'frame-too-large',
  )
  // Fewer UTF-16 units than the limit, but more bytes.
  const multibyte = `{"result":"${'é'.repeat(maxFrameBytes / 2)}"}`
  assert.ok(multibyte.length < maxFrameBytes)
  rejects(() => parseMoonrakerHttpResult(multibyte), 'frame-too-large')
})

test('depth, value-count and string limits refuse the whole frame', () => {
  const nested = (arrays: number) =>
    `{"result":${'['.repeat(arrays)}${']'.repeat(arrays)}}`
  assert.doesNotThrow(() => parseMoonrakerHttpResult(nested(15)))
  rejects(() => parseMoonrakerHttpResult(nested(16)), 'invalid-frame')

  // The envelope and the array are two of the 8192 permitted values.
  const wide = (items: number) =>
    JSON.stringify({ result: Array<number>(items).fill(0) })
  assert.equal((parseMoonrakerHttpResult(wide(8190)) as unknown[]).length, 8190)
  rejects(() => parseMoonrakerHttpResult(wide(8191)), 'invalid-frame')

  const text = (units: number) => JSON.stringify({ result: 'a'.repeat(units) })
  assert.equal((parseMoonrakerHttpResult(text(16384)) as string).length, 16384)
  rejects(() => parseMoonrakerHttpResult(text(16385)), 'invalid-frame')
})

test('truncated, non-text and ambiguous frames are never decoded', () => {
  const valid = frame()
  for (let length = 0; length < valid.length; length++)
    rejects(
      () => parseMoonrakerSnapshot(valid.slice(0, length), context),
      'invalid-frame',
    )
  for (const wire of [
    undefined,
    null,
    { result: 'ok' },
    Buffer.from(valid),
    valid + valid,
    '"ok"',
    '{"result":NaN}',
    '{"result":"\\ud800"}',
    '{"result":"ok","extra":true}',
    '{"result":"ok","__proto__":{}}',
    '{"ok":true}',
  ])
    rejects(() => parseMoonrakerHttpResult(wire as string), 'invalid-frame')
})

test('an error member is a remote error even when it looks empty or successful', () => {
  for (const wire of [
    '{"error":null}',
    '{"error":false,"result":"ok"}',
    '{"result":"ok","error":{"code":200,"message":"REMOTE_PRIVATE_TEXT"}}',
  ]) {
    rejects(() => parseMoonrakerHttpResult(wire), 'remote-error')
    rejects(() => parseMoonrakerServerInfo(wire), 'remote-error')
    rejects(() => parseMoonrakerSnapshot(wire, context), 'remote-error')
  }
})

test('a bare "ok" or empty result is neither readiness nor a snapshot', () => {
  for (const result of ['ok', null, true, 0, [], {}]) {
    const wire = JSON.stringify({ result })
    rejects(() => parseMoonrakerServerInfo(wire), 'invalid-result')
    rejects(() => parseMoonrakerSnapshot(wire, context), 'invalid-result')
  }
})

test('server info with missing or mistyped fields is refused, not defaulted', () => {
  for (const result of [
    { klippy_state: 'ready' },
    { klippy_connected: 'true', klippy_state: 'ready' },
    { klippy_connected: 1, klippy_state: 'ready' },
    { klippy_connected: true, klippy_state: null },
    { klippy_connected: true, klippy_state: 'READY' },
  ])
    rejects(
      () => parseMoonrakerServerInfo(JSON.stringify({ result })),
      'invalid-result',
    )
})

test('a snapshot without a required object or field is refused', () => {
  for (const key of ['webhooks', 'print_stats', 'virtual_sdcard'] as const)
    for (const replacement of [undefined, null, [], {}])
      rejects(
        () =>
          parseMoonrakerSnapshot(
            frame(status({ [key]: replacement })),
            context,
          ),
        'invalid-result',
      )
  for (const eventtime of [undefined, null, '1', -1])
    rejects(
      () =>
        parseMoonrakerSnapshot(
          JSON.stringify({ result: { eventtime, status: status() } }),
          context,
        ),
      'invalid-result',
    )
})

test('absent or malformed optional fields stay unknown', () => {
  assert.deepEqual(
    parseMoonrakerSnapshot(frame(), context).printer,
    requiredOnly,
  )
  for (const bad of [null, '5', -1, true, [], {}]) {
    const { printer } = parseMoonrakerSnapshot(
      frame(
        status({
          print_stats: {
            state: 'printing',
            filename: typeof bad === 'string' ? 5 : bad,
            print_duration: bad,
            total_duration: bad,
            info: { current_layer: bad, total_layer: bad },
          },
          fan: { speed: typeof bad === 'number' ? null : bad },
          'output_pin caselight': {
            value: typeof bad === 'number' ? null : bad,
          },
        }),
      ),
      context,
    )
    assert.deepEqual(printer, requiredOnly, JSON.stringify(bad))
  }
  for (const info of [null, 'info', [1, 2], { current_layer: 1.5 }])
    assert.deepEqual(
      parseMoonrakerSnapshot(
        frame(status({ print_stats: { state: 'printing', info } })),
        context,
      ).printer,
      requiredOnly,
    )
  // Nothing printable is left of this name.
  assert.deepEqual(
    parseMoonrakerSnapshot(
      frame(
        status({
          print_stats: { state: 'printing', filename: '\u0000\n\u009f' },
        }),
      ),
      context,
    ).printer,
    requiredOnly,
  )
})

test('numbers too large to project are omitted or refused with a typed error', () => {
  const { printer } = parseMoonrakerSnapshot(
    frame(
      status({
        print_stats: {
          state: 'printing',
          print_duration: 1e308,
          info: { current_layer: 2 ** 53, total_layer: 1e308 },
        },
        virtual_sdcard: { progress: 1e-9 },
      }),
    ),
    context,
  )
  // The remaining-time estimate overflows, so there is none.
  assert.deepEqual(printer, {
    ...context,
    state: 'printing',
    progress: 1e-9,
    printDuration: 1e308,
  })
})

test('a finished or complete-looking snapshot reports no job outcome', () => {
  for (const state of ['complete', 'cancelled', 'error', 'standby']) {
    const { printer } = parseMoonrakerSnapshot(
      frame(
        status({
          print_stats: { state, filename: 'part.gcode', print_duration: 60 },
          virtual_sdcard: { progress: 1 },
        }),
      ),
      context,
    )
    assert.equal(printer.lastJob, undefined, state)
    assert.equal(printer.estimatedRemainingSeconds, undefined, state)
  }
})

test('an unusable observation context is a typed refusal before the frame is read', () => {
  for (const printerKey of [
    '',
    'a'.repeat(129),
    // Lone surrogates are not telemetry text.
    '\ud800',
    'printer-\udc00',
  ]) {
    rejects(
      () => parseMoonrakerSnapshot(frame(), { ...context, printerKey }),
      'invalid-context',
    )
    rejects(
      () => parseMoonrakerSnapshot('{', { ...context, printerKey }),
      'invalid-context',
    )
  }
  for (const observedAt of [1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53])
    rejects(
      () => parseMoonrakerSnapshot(frame(), { ...context, observedAt }),
      'invalid-context',
    )
  // The longest key, ending in a complete surrogate pair, is accepted.
  const longest = 'a'.repeat(126) + '🚀'
  assert.equal(
    parseMoonrakerSnapshot(frame(), { ...context, printerKey: longest }).printer
      .printerKey,
    longest,
  )
})
