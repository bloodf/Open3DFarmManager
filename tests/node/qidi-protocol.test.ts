import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createQidiAdapter } from '../../packages/connector/src/qidi/index.ts'
import { startQidiSimulator } from '../../packages/sim-tools/src/qidi-simulator.ts'
import fixture from '../fixtures/qidi/moonraker.json' with { type: 'json' }

// Marker-only payload exercises the adapter's framing check, not JPEG decoding.
const snapshot = Buffer.from([0xff, 0xd8, 0xff, 0xd9])
const apiKey = 'fixture-key'

test('Qidi Moonraker reads and upload over loopback', async (t) => {
  const simulator = await startQidiSimulator({ ...fixture, snapshot })
  t.after(() => simulator.close())
  const directory = await mkdtemp(join(tmpdir(), 'openfarm-qidi-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const filePath = join(directory, 'fixture.gcode')
  await writeFile(filePath, '; simulator fixture\n')

  const { origin } = simulator
  const adapter = createQidiAdapter({
    origin,
    auth: { apiKey: 'fixture-key' },
    snapshotPath: '/webcam/?action=snapshot',
  })
  assert.deepEqual(await adapter.discover(), {
    moonrakerVersion: 'v0.8.0',
    klippyConnected: true,
    klippyState: 'ready',
  })
  assert.deepEqual(await adapter.readState(), {
    webhooks: { state: 'ready', state_message: 'Printer is ready' },
    printStats: {
      state: 'printing',
      filename: 'fixture.gcode',
      filament_used: 123.4,
    },
    virtualSdcard: { progress: 0.25 },
    extruder: { temperature: 205.1, target: 210 },
    heaterBed: { temperature: 59.8, target: 60 },
    fan: { speed: 0.5 },
  })
  assert.deepEqual(await adapter.readHistory(), [
    {
      job_id: '000001',
      filename: 'older.gcode',
      status: 'completed',
      filament_used: 164,
    },
  ])
  assert.deepEqual(await adapter.readSnapshot(), snapshot)
  const file = {
    filePath,
    name: 'fixture.gcode',
    signal: new AbortController().signal,
  }
  await adapter.upload(file)
  assert.equal(simulator.uploads.length, 1)
  const [upload] = simulator.uploads
  assert.ok(typeof upload === 'string')
  assert.match(upload, /name="root"\r\n\r\ngcodes/)
  assert.match(upload, /filename="fixture.gcode"/)
  assert.match(upload, /; simulator fixture/)
  assert.doesNotMatch(upload, /name="print"/)

  const anonymous = createQidiAdapter({ origin })
  await assert.rejects(anonymous.discover(), { reason: 'unauthorized' })
  await assert.rejects(anonymous.upload(file), { reason: 'unauthorized' })
  await assert.rejects(anonymous.readSnapshot(), { reason: 'unsupported' })
  assert.throws(
    () => createQidiAdapter({ origin, snapshotPath: '//127.0.0.1:1/webcam' }),
    TypeError,
  )

  const bearer = createQidiAdapter({
    origin,
    auth: { bearerToken: 'fixture-token' },
  })
  assert.equal((await bearer.discover()).klippyConnected, true)
  assert.throws(() => bearer.upload(file), { reason: 'unsupported' })
  const postCount = () =>
    simulator.requests.filter((request) => request.startsWith('POST ')).length
  simulator.setFault('disconnect')
  const before = postCount()
  await assert.rejects(adapter.upload(file), { reason: 'offline' })
  assert.equal(postCount(), before + 1)
})

test('Qidi read failures and absent objects are surfaced', async (t) => {
  const simulator = await startQidiSimulator({
    ...fixture,
    state: { result: { status: { webhooks: { state: 'shutdown' } } } },
    history: undefined,
    snapshot,
  })
  t.after(() => simulator.close())
  const options = { origin: simulator.origin, auth: { apiKey: 'fixture-key' } }
  const adapter = createQidiAdapter(options)
  const state = await adapter.readState()
  assert.deepEqual(state.webhooks, { state: 'shutdown' })
  assert.equal(state.printStats, undefined)
  assert.equal(state.fan, undefined)
  await assert.rejects(adapter.readHistory(), { reason: 'unsupported' })
  simulator.setFault('malformed')
  await assert.rejects(adapter.readState(), { reason: 'invalid-response' })
  simulator.setFault('disconnect')
  await assert.rejects(adapter.discover(), { reason: 'offline' })
  simulator.setFault('timeout')
  await assert.rejects(
    createQidiAdapter({ ...options, timeoutMs: 150 }).discover(),
    { reason: 'timeout' },
  )
})

test('Qidi upload answers with the canonical Moonraker receipt', async (t) => {
  const simulator = await startQidiSimulator({ ...fixture, snapshot })
  t.after(() => simulator.close())
  const { origin } = simulator
  const content = Buffer.from('; receipt fixture\n')
  const digest = createHash('sha256').update(content).digest('hex')
  const upload = (name: string, fields: Record<string, string> = {}) => {
    const form = new FormData()
    form.set('root', 'gcodes')
    form.set(
      'file',
      new Blob([content], { type: 'application/octet-stream' }),
      name,
    )
    for (const [key, value] of Object.entries(fields)) form.set(key, value)
    return fetch(`${origin}/server/files/upload`, {
      method: 'POST',
      headers: { 'X-Api-Key': apiKey },
      body: form,
    })
  }
  const stored = async (name: string) => {
    const response = await fetch(
      `${origin}/server/files/gcodes/${encodeURIComponent(name)}`,
      { headers: { 'X-Api-Key': apiKey } },
    )
    return { status: response.status, body: await response.text() }
  }

  const receipt = await upload('receipt.gcode')
  assert.equal(receipt.status, 201)
  assert.equal(
    receipt.headers.get('content-type'),
    'application/json; charset=UTF-8',
  )
  assert.equal(
    receipt.headers.get('location'),
    `${origin}/server/files/gcodes/receipt.gcode`,
  )
  // Moonraker answers with the bare result, not a wrapper.
  assert.deepEqual(await receipt.json(), {
    item: { root: 'gcodes', path: 'receipt.gcode', size: content.byteLength },
    action: 'create_file',
    print_started: false,
    print_queued: false,
  })
  assert.deepEqual(await stored('receipt.gcode'), {
    status: 200,
    body: content.toString(),
  })

  const verified = await upload('verified.gcode', { checksum: digest })
  assert.equal(verified.status, 201)
  assert.deepEqual(await verified.json(), {
    item: { root: 'gcodes', path: 'verified.gcode', size: content.byteLength },
    action: 'create_file',
    print_started: false,
    print_queued: false,
  })
  assert.deepEqual(await stored('verified.gcode'), {
    status: 200,
    body: content.toString(),
  })

  const mismatch = await upload('rejected.gcode', { checksum: '0'.repeat(64) })
  assert.equal(mismatch.status, 422)
  await mismatch.text()
  // A mismatched checksum is refused before the file is committed.
  assert.deepEqual(await stored('rejected.gcode'), {
    status: 404,
    body: '',
  })
})

test('Qidi upload receipt loss is offline and leaves the file stored', async (t) => {
  const simulator = await startQidiSimulator({ ...fixture, snapshot })
  t.after(() => simulator.close())
  const directory = await mkdtemp(join(tmpdir(), 'openfarm-qidi-receipt-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const filePath = join(directory, 'lost.gcode')
  const content = '; receipt lost\n'
  await writeFile(filePath, content)
  const adapter = createQidiAdapter({
    origin: simulator.origin,
    auth: { apiKey },
  })
  const postCount = () =>
    simulator.requests.filter((request) => request.startsWith('POST ')).length

  simulator.setFault('incomplete-receipt')
  const before = postCount()
  await assert.rejects(
    adapter.upload({
      filePath,
      name: 'lost.gcode',
      signal: new AbortController().signal,
    }),
    { reason: 'offline' },
  )
  // The confirmation was lost, not the upload: one request, no retry.
  assert.equal(postCount(), before + 1)
  const stored = await fetch(
    `${simulator.origin}/server/files/gcodes/lost.gcode`,
    { headers: { 'X-Api-Key': apiKey } },
  )
  assert.equal(stored.status, 200)
  assert.equal(await stored.text(), content)
  simulator.setFault(undefined)
})
