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
const announced = (token: string) =>
  `http://203.0.113.9:1234/elsewhere?s=${token}`

function tracker() {
  const facts = createKobraXFacts()
  function send(
    data: unknown,
    {
      type = 'info',
      code = 200,
      state = 'done',
    }: { type?: string; code?: number; state?: string } = {},
  ) {
    facts.report(
      parseKobraXReport(type, { action: 'report', state, code, data })!,
    )
  }
  const announce = (url: unknown = announced(TOKEN)) =>
    send({ urls: { fileUploadurl: url } })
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
    address: '127.0.0.1',
    httpPort: 18910,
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
    send(data)
    assert.equal(facts.uploadToken(), TOKEN, JSON.stringify(data))
  }
  // The field applies to `info` reports only.
  for (const type of ['status', 'print', 'file', 'multiColorBox']) {
    send({ urls: { fileUploadurl: announced('foreign') } }, { type })
    send({ urls: null }, { type })
    assert.equal(facts.uploadToken(), TOKEN, type)
  }
  announce('https://127.0.0.1/gcode_upload?x=1&s=next')
  assert.equal(facts.uploadToken(), 'next')
  announce(announced('a'.repeat(256)))
  assert.equal(facts.uploadToken(), 'a'.repeat(256))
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
  ]
  for (const data of [
    ...fields.map((fileUploadurl) => ({ urls: { fileUploadurl } })),
    { urls: null },
    { urls: '' },
    { urls: [] },
  ]) {
    announce()
    assert.equal(facts.uploadToken(), TOKEN)
    send(data)
    assert.equal(facts.uploadToken(), undefined, JSON.stringify(data))
  }
})

test('refused reports neither set nor restore a token, and reset clears it', () => {
  const { facts, send, announce } = tracker()
  const urls = { fileUploadurl: announced(TOKEN) }
  const refused = () => {
    send({ urls }, { code: 500 })
    send({ urls }, { state: 'failed' })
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
  send({ state: 'free', urls: {} })
  assert.equal(facts.uploadToken(), undefined)
})

test(
  'retained, stale, refused and pre-disconnect announcements cannot authorize an upload',
  { timeout: 20000 },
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
      for (let attempt = 0; attempt < 200; attempt++) {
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
    const adapter = await connectKobraX({
      address: '127.0.0.1',
      printerKey: 'kobra-x-upload-wire',
      clientIdentity: { cert: mock.tls.clientCert, key: mock.tls.clientKey },
      httpPort: mock.httpPort,
      mqttPort: mock.mqttPort,
      pinSha256: mock.tls.serverFingerprintSha256!,
      reconnectMs: 500,
      onDisconnect: () => disconnects++,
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

    const urls = { fileUploadurl: announced(token) }
    const staleId = queryIds()[0]!
    adapter.refreshControlState()
    await until(() => queryIds().length > 1, 'newer info query')
    async function rejected(label: string) {
      publish({ urls }, {}, true)
      publish({ urls }, { msgid: staleId })
      publish({ urls }, { code: 500 })
      await settled()
      assert.equal(await held(), false, label)
    }

    await rejected('before any announcement')
    publish({ urls })
    await settled()
    assert.equal(await held(), true)
    const uploaded = await adapter.control.files.upload(part(), signed)
    assert.equal(uploaded.kind, 'confirmed')

    publish({ urls: { fileUploadurl: '' } })
    await settled()
    await rejected('after withdrawal')

    publish({ urls })
    await settled()
    assert.equal(await held(), true)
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
    // The earlier session's query ID is unknown now, so only the retained and
    // refused routes apply after a reconnect.
    publish({ urls }, {}, true)
    publish({ urls }, { code: 500 })
    await settled()
    assert.equal(await held(), false)
  },
)
