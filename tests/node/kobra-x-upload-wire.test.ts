// SPDX-License-Identifier: AGPL-3.0-or-later
// Synthetic, reference-derived reports and requests (nothing here was captured).
// Wire facts: bloodf/OrcaSlicer@d0a76d08d3493352c6c575ee242e2d71356e400e
// src/slic3r/Utils/KobraXSession.cpp, `Session::upload`. Loopback only.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { connect } from 'mqtt'
import type { KobraXControlContext } from '../../packages/connector/src/kobra-x/context.ts'
import { createKobraXFacts } from '../../packages/connector/src/kobra-x/facts.ts'
import { createKobraXFiles } from '../../packages/connector/src/kobra-x/files.ts'
import { connectKobraX } from '../../packages/connector/src/kobra-x/index.ts'
import { parseKobraXReport } from '../../packages/connector/src/kobra-x/requests.ts'
import {
  installNetworkGuard,
  startKobraXMock,
  uninstallNetworkGuard,
} from '../../packages/sim-tools/src/mocks/index.ts'

const TOKEN = 'Ann0unced_token-1'
const LAN_TOKEN = 'lan-token-never-sent'
const signed = { beforeSend: () => true }
const HOST = '127.0.0.1'
const PORT = 18910
const announced = (token: string, origin = `http://${HOST}:${PORT}`) =>
  `${origin}/gcode_upload?s=${token}`

function tracker() {
  const facts = createKobraXFacts({ upload: { address: HOST, httpPort: PORT } })
  function send(
    data: unknown,
    {
      type = 'info',
      action = 'report',
      code = 200,
      state = 'done',
      infoQuery = false,
      omitCode = false,
    }: {
      type?: string
      action?: string
      code?: unknown
      state?: string
      infoQuery?: boolean
      /** Sends the report with no `code` field at all. */
      omitCode?: boolean
    } = {},
  ) {
    const message = omitCode
      ? { action, state, data }
      : { action, state, code, data }
    facts.report(parseKobraXReport(type, message)!, { infoQuery })
  }
  /** The reply to this session's open info query. */
  const announce = (url: unknown = announced(TOKEN)) =>
    send({ urls: { fileUploadurl: url } }, { infoQuery: true })
  return { facts, send, announce }
}

function uploader(
  facts: ReturnType<typeof createKobraXFacts>,
  overrides: Partial<KobraXControlContext> = {},
) {
  const sent: { url: URL; init: RequestInit }[] = []
  let claims = 0
  let releases = 0
  const files = createKobraXFiles({
    requests: {} as KobraXControlContext['requests'],
    facts,
    state: () => 'idle',
    address: HOST,
    httpPort: PORT,
    token: LAN_TOKEN,
    claim() {
      claims++
      return () => {
        releases++
      }
    },
    fetch: async (url, init) => {
      sent.push({ url: url as URL, init: init! })
      return Response.json({ code: 200, data: { gcode: 'part.gcode' } })
    },
    ...overrides,
  })
  return { files, sent, counts: () => ({ claims, releases }) }
}

const content = () => new Blob(['G28 ; peça\nG1 X10\n'])
const part = () => ({ filename: 'part.gcode', content: content() })

test('the request is the documented multipart upload to the configured address', async () => {
  const { facts, announce } = tracker()
  announce()
  const { files, sent, counts } = uploader(facts)
  const outcome = await files.upload(part(), signed)
  assert.equal(outcome.kind, 'confirmed')
  assert.equal(sent.length, 1)
  assert.deepEqual(counts(), { claims: 1, releases: 1 })
  const { url, init } = sent[0]!
  assert.equal(String(url), `http://127.0.0.1:18910/gcode_upload?s=${TOKEN}`)
  assert.equal(init.method, 'POST')
  assert.equal(init.redirect, 'error')
  assert.deepEqual(Object.fromEntries(new Headers(init.headers)), {
    'x-bbl-client-type': 'slicer',
    'x-file-length': String(content().size),
  })
  const request = new Request(url, init)
  assert.match(
    request.headers.get('content-type') ?? '',
    /^multipart\/form-data; boundary=/,
  )
  const wire = await request.clone().text()
  assert.deepEqual(
    [...wire.matchAll(/^Content-Disposition: (.*)\r$/gm)].map((m) => m[1]),
    [
      'form-data; name="filename"',
      'form-data; name="gcode"; filename="part.gcode"',
    ],
  )
  assert.equal(wire.includes(LAN_TOKEN), false)
  const form = await request.formData()
  assert.deepEqual([...form.keys()], ['filename', 'gcode'])
  assert.equal(form.get('filename'), 'part.gcode')
  const file = form.get('gcode') as File
  assert.equal(file.name, 'part.gcode')
  assert.equal(await file.text(), await content().text())
  // Neither the observed facts nor the outcome carries the token.
  assert.equal(JSON.stringify(facts.get()).includes(TOKEN), false)
  assert.equal(JSON.stringify(outcome).includes(TOKEN), false)
})

test('without an announced token nothing is claimed, authorized or sent', async () => {
  const { facts } = tracker()
  const { files, sent, counts } = uploader(facts)
  const outcome = await files.upload(part(), {
    beforeSend: () => assert.fail('no token, no authorization check'),
  })
  assert.deepEqual(outcome, {
    kind: 'refused',
    stage: 'local',
    reason: 'upload-not-announced',
  })
  assert.equal(sent.length, 0)
  assert.deepEqual(counts(), { claims: 0, releases: 0 })
})

test('an announced token does not bypass the other guards', async () => {
  const { facts, announce } = tracker()
  announce()
  const reason = async (
    overrides: Partial<KobraXControlContext>,
    input = part(),
    call = signed,
  ) => {
    const { files, sent } = uploader(facts, overrides)
    const outcome = await files.upload(input, call)
    assert.equal(sent.length, 0)
    return outcome.kind === 'refused' ? outcome.reason : outcome.kind
  }
  assert.equal(
    await reason({}, { ...part(), filename: 'a/b.gcode' }),
    'invalid-filename',
  )
  assert.equal(
    await reason({}, { ...part(), content: new Blob([]) }),
    'invalid-size',
  )
  assert.equal(await reason({ state: () => 'offline' }), 'printer-offline')
  assert.equal(await reason({ claim: () => undefined }), 'busy')
  assert.equal(
    await reason({}, part(), { beforeSend: () => false }),
    'not-authorized',
  )
})

test('a failed or refused upload is sent once and not retried', async () => {
  const { facts, announce } = tracker()
  announce()
  for (const [respond, kind] of [
    [
      async () => {
        throw new Error('network')
      },
      'unanswered',
    ],
    [async () => new Response('', { status: 401 }), 'refused'],
  ] as const) {
    let sends = 0
    const { files, counts } = uploader(facts, {
      fetch: async () => {
        sends++
        return respond()
      },
    })
    const outcome = await files.upload(part(), signed)
    assert.equal(outcome.kind, kind)
    assert.equal(sends, 1)
    assert.deepEqual(counts(), { claims: 1, releases: 1 })
  }
})

test('partial reports keep the token and a later announcement replaces it', () => {
  const { facts, send, announce } = tracker()
  announce()
  for (const data of [
    {},
    { state: 'free' },
    { urls: {} },
    { urls: { rtspUrl: 'http://127.0.0.1/live/x' } },
  ]) {
    for (const infoQuery of [true, false]) {
      send(data, { infoQuery })
      assert.equal(facts.uploadToken(), TOKEN, JSON.stringify(data))
    }
  }
  // The field applies to `info` reports only.
  for (const type of ['status', 'print', 'file', 'multiColorBox']) {
    send({ urls: { fileUploadurl: announced('foreign') } }, { type })
    send({ urls: null }, { type, infoQuery: true })
    assert.equal(facts.uploadToken(), TOKEN, type)
  }
  // Any other report repeating the same address keeps the token.
  send({ urls: { fileUploadurl: announced(TOKEN) } })
  assert.equal(facts.uploadToken(), TOKEN)
  announce(announced('next'))
  assert.equal(facts.uploadToken(), 'next')
  announce(announced('a'.repeat(256)))
  assert.equal(facts.uploadToken(), 'a'.repeat(256))
})

test('only the reply to the open info query sets a token', () => {
  const { facts, send, announce } = tracker()
  const urls = { fileUploadurl: announced(TOKEN) }
  // Unsolicited, unknown, evicted or earlier-session replies are not query
  // replies; neither is an info reply with another action or another type.
  send({ urls })
  send({ urls }, { action: 'query', infoQuery: true })
  send({ urls }, { action: 'net', infoQuery: true })
  for (const type of ['status', 'print', 'file', 'multiColorBox'])
    send({ urls }, { type, infoQuery: true })
  assert.equal(facts.uploadToken(), undefined)
  announce()
  assert.equal(facts.uploadToken(), TOKEN)
  // Without a configured destination no address is ever usable.
  const unconfigured = createKobraXFacts()
  unconfigured.report(
    parseKobraXReport('info', {
      action: 'report',
      state: 'done',
      code: 200,
      data: { urls },
    })!,
    { infoQuery: true },
  )
  assert.equal(unconfigured.uploadToken(), undefined)
})

test('any other report can only withdraw the token, never set or restore it', () => {
  const { facts, send, announce } = tracker()
  for (const fileUploadurl of [
    announced('other'),
    '',
    `http://203.0.113.9:${PORT}/gcode_upload?s=${TOKEN}`,
  ]) {
    announce()
    send({ urls: { fileUploadurl } })
    assert.equal(facts.uploadToken(), undefined, fileUploadurl)
    // The earlier address repeated outside the query reply is no proof.
    send({ urls: { fileUploadurl: announced(TOKEN) } })
    send({ urls: { fileUploadurl: announced(TOKEN) } }, { action: 'query' })
    assert.equal(facts.uploadToken(), undefined, fileUploadurl)
  }
  announce()
  send({ urls: null })
  assert.equal(facts.uploadToken(), undefined)
})

test('an unusable announcement withdraws the earlier token', () => {
  const { facts, send, announce } = tracker()
  const fields: unknown[] = [
    '',
    null,
    0,
    {},
    [announced(TOKEN)],
    'not a url',
    `/gcode_upload?s=${TOKEN}`,
    `ftp://127.0.0.1/gcode_upload?s=${TOKEN}`,
    'http://127.0.0.1/gcode_upload',
    announced(''),
    announced(`${TOKEN}&s=${TOKEN}`),
    announced(`${TOKEN}&s=`),
    announced(`${TOKEN}&%73=other`),
    announced('a%20b'),
    announced('a+b'),
    announced('a%2Fb'),
    announced('ab\ncd'),
    announced('a'.repeat(257)),
    `${announced(TOKEN)}&pad=${'a'.repeat(2048)}`,
    // Only the configured host, HTTP port and upload path, over `http`.
    announced(TOKEN, `http://203.0.113.9:${PORT}`),
    announced(TOKEN, `http://localhost:${PORT}`),
    announced(TOKEN, `http://${HOST}:1234`),
    announced(TOKEN, `http://${HOST}`),
    announced(TOKEN, `https://${HOST}:${PORT}`),
    `http://${HOST}:${PORT}/elsewhere?s=${TOKEN}`,
    `http://${HOST}:${PORT}/gcode_upload/?s=${TOKEN}`,
    `http://${HOST}:${PORT}/GCODE_UPLOAD?s=${TOKEN}`,
    `http://${HOST}:${PORT}/gcode%5Fupload?s=${TOKEN}`,
    `http://${HOST}:${PORT}/gcode_upload?x=1&s=${TOKEN}`,
    `http://${HOST}:${PORT}/gcode_upload?S=${TOKEN}`,
    // No credentials, fragments or backslashes.
    announced(TOKEN, `http://user:pass@${HOST}:${PORT}`),
    announced(TOKEN, `http://user@${HOST}:${PORT}`),
    `${announced(TOKEN)}#`,
    `${announced(TOKEN)}#frag`,
    `http:\\\\${HOST}:${PORT}\\gcode_upload?s=${TOKEN}`,
  ]
  for (const data of [
    ...fields.map((fileUploadurl) => ({ urls: { fileUploadurl } })),
    { urls: null },
    { urls: '' },
    { urls: [] },
  ]) {
    for (const infoQuery of [true, false]) {
      announce()
      assert.equal(facts.uploadToken(), TOKEN)
      send(data, { infoQuery })
      assert.equal(facts.uploadToken(), undefined, JSON.stringify(data))
      // A withdrawal is not undone by a later report other than a query reply.
      send({ urls: { fileUploadurl: announced(TOKEN) } })
      assert.equal(facts.uploadToken(), undefined, JSON.stringify(data))
    }
  }
})

test('refused reports neither set nor restore a token, and reset clears it', () => {
  const { facts, send, announce } = tracker()
  const urls = { fileUploadurl: announced(TOKEN) }
  const refused = () => {
    send({ urls }, { code: 500, infoQuery: true })
    send({ urls }, { state: 'failed', infoQuery: true })
  }
  refused()
  assert.equal(facts.uploadToken(), undefined)
  announce()
  // A refused report cannot withdraw a token either.
  send({ urls: null }, { code: 500 })
  assert.equal(facts.uploadToken(), TOKEN)
  announce('')
  refused()
  assert.equal(facts.uploadToken(), undefined)
  announce()
  facts.reset()
  assert.equal(facts.uploadToken(), undefined)
  refused()
  send({ urls })
  send({ state: 'free', urls: {} })
  assert.equal(facts.uploadToken(), undefined)
})

test('only an explicit success code on the current query reply sets or restores a token', () => {
  const { facts, send, announce } = tracker()
  const urls = { fileUploadurl: announced(TOKEN) }
  // A reply to the open info query without an explicit success code is no
  // proof of the address: it neither sets nor restores the token.
  const unproven: { code?: unknown; state?: string; omitCode?: boolean }[] = [
    { omitCode: true },
    { omitCode: true, state: 'success' },
    { code: '200' },
    { code: '0' },
    { code: null },
    { code: true },
    { code: 200.5 },
    { code: -0.5 },
    { code: 201 },
    { code: 500 },
    { code: 10111 },
    { code: 200, state: 'failed' },
    { code: 0, state: 'failed' },
  ]
  for (const options of unproven) {
    const label = JSON.stringify(options)
    send({ urls }, { ...options, infoQuery: true })
    assert.equal(facts.uploadToken(), undefined, `sets: ${label}`)
    // A withdrawn token is not restored by the same address either.
    announce()
    send({ urls: null })
    assert.equal(facts.uploadToken(), undefined)
    send({ urls }, { ...options, infoQuery: true })
    assert.equal(facts.uploadToken(), undefined, `restores: ${label}`)
    // An applicable current reply without proof fails closed: a held token
    // is withdrawn, not kept, even when the address is the same.
    announce()
    assert.equal(facts.uploadToken(), TOKEN)
    send({ urls }, { ...options, infoQuery: true })
    assert.equal(facts.uploadToken(), undefined, `keeps: ${label}`)
  }
  // Explicit 0 and 200 set the token, but only on the current query reply.
  for (const code of [0, 200]) {
    send({ urls }, { code })
    send({ urls }, { code, action: 'query', infoQuery: true })
    send({ urls }, { code, type: 'status', infoQuery: true })
    assert.equal(facts.uploadToken(), undefined, `uncorrelated ${code}`)
    send({ urls }, { code, infoQuery: true })
    assert.equal(facts.uploadToken(), TOKEN, `current ${code}`)
    // An explicit success does not bypass address validation.
    send(
      {
        urls: {
          fileUploadurl: announced(TOKEN, `http://203.0.113.9:${PORT}`),
        },
      },
      { code, infoQuery: true },
    )
    assert.equal(facts.uploadToken(), undefined, `foreign ${code}`)
    send({ urls }, { code, infoQuery: true })
    facts.reset()
    assert.equal(facts.uploadToken(), undefined, `reset ${code}`)
  }
  // Partial current replies without the field still say nothing about it,
  // whatever their code.
  announce()
  for (const options of unproven)
    for (const data of [{}, { urls: {} }, { urls: { rtspUrl: 'x' } }]) {
      send(data, { ...options, infoQuery: true })
      assert.equal(facts.uploadToken(), TOKEN, JSON.stringify(options))
    }
  // Refused reports outside the current query reply carry no authority.
  send({ urls: null }, { code: 500 })
  send({ urls: null }, { omitCode: true, state: 'failed' })
  assert.equal(facts.uploadToken(), TOKEN)
})

test(
  'only the current info query reply authorizes an upload; stale, unknown, evicted and earlier-session replies cannot',
  { timeout: 30000 },
  async (t) => {
    installNetworkGuard()
    t.after(uninstallNetworkGuard)
    const mock = await startKobraXMock({
      ssdp: false,
      camera: false,
      reportIntervalMs: 0,
    })
    t.after(() => mock.close())
    const { modeId, deviceId, username, password, token } = mock.credentials
    const reports = `anycubic/anycubicCloud/v1/printer/public/${modeId}/${deviceId}/`
    const queries = `anycubic/anycubicCloud/v1/slicer/printer/${modeId}/${deviceId}/info`

    async function until(check: () => boolean, label: string) {
      for (let attempt = 0; attempt < 250; attempt++) {
        if (check()) return
        await delay(20)
      }
      assert.fail(`Timed out waiting for ${label}`)
    }

    const publisher = connect({
      host: '127.0.0.1',
      port: mock.mqttPort,
      protocol: 'mqtts',
      protocolVersion: 4,
      username,
      password,
      cert: mock.tls.clientCert,
      key: mock.tls.clientKey,
      rejectUnauthorized: false,
      reconnectPeriod: 100,
      connectTimeout: 3000,
    })
    t.after(
      () =>
        new Promise<void>((resolve) => {
          publisher.end(true, {}, () => resolve())
        }),
    )
    publisher.on('error', () => {})
    let connections = 0
    publisher.on('connect', () => {
      connections++
    })
    await until(() => connections === 1, 'publisher connection')
    // The Connector's info queries, as the broker received them. The mock
    // grants no subscription to the query topic, and a relayed copy would be
    // lost if the Connector reconnected before the subscriber did.
    const queryIds = () =>
      mock.calls.all
        .filter((message) => message.topic === queries)
        .map((message) => {
          return JSON.parse(message.payload.toString()).msgid as string
        })

    let disconnects = 0
    // Reports the adapter handed on, by ID. A delayed reply to a query it
    // still remembers is dropped before this point.
    const observed = new Map<string, string>()
    // An assertion here would only reach `onError`; the flag is checked below.
    let leaked = false
    const adapter = await connectKobraX({
      address: '127.0.0.1',
      printerKey: 'kobra-x-upload-wire',
      clientIdentity: { cert: mock.tls.clientCert, key: mock.tls.clientKey },
      httpPort: mock.httpPort,
      mqttPort: mock.mqttPort,
      pinSha256: mock.tls.serverFingerprintSha256!,
      reconnectMs: 500,
      onDisconnect: () => disconnects++,
      onReport: (report, _snapshot, facts, source) => {
        if (report.type === 'info') observed.set(report.msgid, source)
        // Observers never see the credential.
        if (JSON.stringify(facts).includes(token)) leaked = true
      },
    })
    t.after(() => adapter.close())
    await until(
      () => queryIds().length > 0 && adapter.facts().infoState === 'free',
      'first info reply',
    )

    let fence = 150
    function publish(
      data: unknown,
      extra: { msgid?: string; code?: number } = {},
      retain = false,
    ) {
      publisher.publish(
        `${reports}info/report`,
        JSON.stringify({
          type: 'info',
          action: 'report',
          msgid: 'synthetic',
          state: 'done',
          code: 200,
          data,
          ...extra,
        }),
        { retain },
      )
    }
    /** Returns once everything published before it was handled. */
    async function settled() {
      const temperature = ++fence
      publisher.publish(
        `${reports}tempature/report`,
        JSON.stringify({
          type: 'tempature',
          action: 'report',
          msgid: `fence-${temperature}`,
          state: 'done',
          code: 200,
          data: { curr_nozzle_temp: temperature },
        }),
      )
      await until(
        () => adapter.snapshot().toolTemperatureCelsius === temperature,
        'fence report',
      )
    }
    // Authorization is refused, so nothing is sent either way: the reason
    // shows whether a token is held.
    async function held() {
      const outcome = await adapter.control.files.upload(part(), {
        beforeSend: () => false,
      })
      assert.equal(outcome.kind, 'refused')
      const reason = outcome.kind === 'refused' ? outcome.reason : ''
      // Any other refusal would say nothing about the token.
      assert.match(reason, /^(?:not-authorized|upload-not-announced)$/)
      return reason === 'not-authorized'
    }
    async function refresh() {
      const before = queryIds().length
      adapter.refreshControlState()
      await until(() => queryIds().length > before, 'newer info query')
      return queryIds().at(-1)!
    }

    // The mock announces its own upload address in the reply to the
    // Connector's first info query, and the upload goes through with it.
    assert.equal(await held(), true)
    const uploaded = await adapter.control.files.upload(part(), signed)
    assert.equal(uploaded.kind, 'confirmed')
    assert.equal(mock.control.getFiles().at(-1)?.filename, 'part.gcode')

    // From here the test answers the info queries itself.
    mock.control.faults.addFault({
      fault: { type: 'refuse' },
      topic: /\/info\/report$/,
      method: 'REPORT',
    })
    const urls = {
      fileUploadurl: announced(token, `http://127.0.0.1:${mock.httpPort}`),
    }
    const consumedId = queryIds()[0]!
    publish({ urls: { fileUploadurl: '' } })
    await settled()
    assert.equal(await held(), false, 'withdrawn by an unsolicited report')

    async function rejected(label: string, ...ids: string[]) {
      publish({ urls }, {}, true)
      publish({ urls })
      publish({ urls }, { msgid: consumedId })
      for (const msgid of ids) publish({ urls }, { msgid })
      await settled()
      assert.equal(await held(), false, label)
    }
    await rejected('after withdrawal')

    // A refused reply consumes the open query; repeating its ID is stale.
    const refusedId = await refresh()
    publish({ urls }, { msgid: refusedId, code: 500 })
    await settled()
    await rejected('after a refused query reply', refusedId)

    // The remembered IDs are bounded: after many queries the oldest is
    // forgotten and its late reply counts as unsolicited, which still
    // cannot set a token.
    const evictedId = await refresh()
    const target = queryIds().length + 70
    for (let index = 0; index < 70; index++) adapter.refreshControlState()
    await until(() => queryIds().length >= target, 'many info queries')
    const currentId = queryIds().at(-1)!
    const staleId = queryIds().at(-2)!
    await rejected('after many queries', evictedId, staleId)
    assert.equal(observed.get(evictedId), 'other', 'the oldest ID is forgotten')
    assert.equal(observed.has(staleId), false, 'a recent ID is still stale')

    // The reply carrying the open query's ID sets the token.
    publish({ urls }, { msgid: currentId })
    await settled()
    assert.equal(observed.get(currentId), 'query')
    assert.equal(await held(), true)
    publish({ urls: null })
    await settled()
    assert.equal(await held(), false)
    await rejected('after the current reply was used', currentId)

    // An earlier session's open query cannot restore the token after a
    // reconnect, even though the new session holds one.
    const priorId = await refresh()
    mock.control.faults.clearFaults()
    const queried = queryIds().length
    await mock.control.disconnectClients()
    await until(
      () =>
        disconnects > 0 &&
        connections > 1 &&
        queryIds().length > queried &&
        adapter.snapshot().state === 'idle',
      'reconnect',
    )
    await settled()
    assert.equal(await held(), true, 'the new session reply announces it')
    publish({ urls: null })
    await settled()
    assert.equal(await held(), false)
    await rejected('after a reconnect', priorId, currentId, evictedId)
    assert.equal(leaked, false)
  },
)
