import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  parseIdentifyResult,
  parseServerInfoResult,
  parseToolStatus,
  parseWebcamsResult,
  selectActiveTool,
  selectToolObjects,
} from '../../packages/connector/src/moonraker/discovery-parse.ts'

// Synthetic in-process inputs only: no socket, simulator or printer is used.
const origin = 'http://camera.example.invalid'

test('absent or malformed identity is rejected, never defaulted', () => {
  for (const result of [
    undefined,
    null,
    'ok',
    [],
    [7],
    {},
    { connectionId: 7 },
    { connection_id: null },
    { connection_id: '7' },
    { connection_id: true },
    { connection_id: 1.5 },
    { connection_id: -1 },
    { connection_id: Number.NaN },
    { connection_id: Number.POSITIVE_INFINITY },
    { connection_id: Number.MAX_SAFE_INTEGER + 1 },
  ])
    assert.throws(() => parseIdentifyResult(result), String(result))
})

test('readiness requires explicit, well-typed Klippy evidence', () => {
  for (const result of [
    null,
    {},
    { klippy_state: 'ready' },
    { klippy_connected: true },
    { klippy_connected: 'true', klippy_state: 'ready' },
    { klippy_connected: 1, klippy_state: 'ready' },
    { klippy_connected: true, klippy_state: 'READY' },
  ])
    assert.throws(() => parseServerInfoResult(result), JSON.stringify(result))

  assert.equal(
    parseServerInfoResult({ klippy_connected: false, klippy_state: 'ready' })
      .ready,
    false,
  )
  const info = parseServerInfoResult({
    klippy_connected: true,
    klippy_state: 'error',
    moonraker_version: 'v'.repeat(129),
    api_version: [1, -1, 0],
  })
  assert.equal(info.ready, false)
  assert.equal(info.moonrakerVersion, null)
  assert.equal(info.apiVersion, null)
})

test('malformed object lists reject and non-canonical names are not tools', () => {
  for (const list of [null, [], {}, { objects: null }, { objects: {} }])
    assert.throws(() => selectToolObjects(list), TypeError)

  assert.deepEqual(
    selectToolObjects({
      objects: [
        null,
        ['extruder'],
        { name: 'extruder' },
        'Extruder',
        ' extruder',
        'extruder ',
        'extruder_stepper belted',
        'extruder-1',
        'extruder1000',
      ],
    }),
    [],
  )
})

test('extruder0 is not an alias that can shadow the primary extruder', () => {
  assert.deepEqual(selectToolObjects({ objects: ['extruder', 'extruder0'] }), [
    'extruder',
  ])
  assert.deepEqual(selectToolObjects({ objects: ['extruder0'] }), [])
  assert.equal(selectActiveTool({ toolhead: { extruder: 'extruder0' } }), null)

  const status = parseToolStatus({
    toolhead: { extruder: 'extruder0' },
    extruder: { temperature: 25, target: 0 },
    extruder0: { temperature: 200, target: 210 },
  })
  assert.equal(status.activeObject, null)
  assert.deepEqual(status.tools, [
    {
      index: 0,
      object: 'extruder',
      active: false,
      celsius: 25,
      targetCelsius: 0,
    },
  ])
})

test('malformed tool status creates no active tool or reading', () => {
  for (const status of [null, undefined, 5, 'ready', []])
    assert.throws(() => parseToolStatus(status), TypeError)

  for (const toolhead of [
    undefined,
    null,
    'extruder',
    {},
    { extruder: 0 },
    { extruder: '' },
    { extruder: 'heater_bed' },
  ]) {
    const status = parseToolStatus({ toolhead, extruder: {} })
    assert.equal(status.activeObject, null, JSON.stringify(toolhead))
    assert.deepEqual(status.tools, [
      {
        index: 0,
        object: 'extruder',
        active: false,
        celsius: null,
        targetCelsius: null,
      },
    ])
  }

  assert.deepEqual(
    parseToolStatus({ extruder: null, extruder1: 'hot', extruder2: 210 }).tools,
    [],
  )
  const [tool] = parseToolStatus({
    extruder: { temperature: '210', target: Number.POSITIVE_INFINITY },
  }).tools
  assert.equal(tool?.celsius, null)
  assert.equal(tool?.targetCelsius, null)
})

test('malformed webcam envelopes reject and nameless entries are dropped', () => {
  for (const result of [
    null,
    [],
    {},
    { webcams: {} },
    { webcams: Array.from({ length: 257 }, () => ({ name: 'c' })) },
  ])
    assert.throws(() => parseWebcamsResult(result, origin))

  assert.deepEqual(
    parseWebcamsResult(
      {
        webcams: [
          null,
          'camera',
          [],
          { uid: 'a', stream_url: '/s' },
          { uid: 'b', name: 7 },
          { uid: 'c', name: 'n'.repeat(129) },
        ],
      },
      origin,
    ),
    [],
  )
})

test('invalid webcam addresses never become a path or URL', () => {
  for (const address of [
    null,
    { href: '/webcam' },
    ['/webcam'],
    'http://',
    'http://[invalid/x',
    'http://camera.example.invalid.other.invalid/x',
    `blob:${origin}/id`,
    'file:///webcam',
    '/webcam\n',
    '/webcam\u007f',
    '\\\\other.invalid\\x',
  ]) {
    for (const webcamOrigin of [origin, null]) {
      const [camera] = parseWebcamsResult(
        {
          webcams: [{ name: 'c', stream_url: address, snapshot_url: address }],
        },
        webcamOrigin,
      )
      assert.deepEqual(
        [
          camera?.streamPath,
          camera?.streamUrl,
          camera?.snapshotPath,
          camera?.snapshotUrl,
        ],
        [null, null, null, null],
        JSON.stringify(address),
      )
    }
  }
})

test('an absent webcam identity stays null', () => {
  const cameras = parseWebcamsResult(
    {
      webcams: [
        { name: 'absent' },
        { name: 'empty', uid: '' },
        { name: 'number', uid: 7 },
        { name: 'null', uid: null },
        { name: 'long', uid: 'u'.repeat(129) },
      ],
    },
    null,
  )
  assert.deepEqual(
    cameras.map((camera) => camera.uid),
    [null, null, null, null, null],
  )
})

test('a malformed enabled flag never enables a webcam', () => {
  const cameras = parseWebcamsResult(
    {
      webcams: [
        { name: 'string-false', enabled: 'false' },
        { name: 'string-true', enabled: 'true' },
        { name: 'zero', enabled: 0 },
        { name: 'null', enabled: null },
        { name: 'object', enabled: {} },
        { name: 'off', enabled: false },
        { name: 'on', enabled: true },
        // Moonraker's documented default applies only when the field is absent.
        { name: 'absent' },
      ],
    },
    null,
  )
  assert.deepEqual(
    cameras.map((camera) => camera.enabled),
    [false, false, false, false, false, false, true, true],
  )
})
