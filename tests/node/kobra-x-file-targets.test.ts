// SPDX-License-Identifier: AGPL-3.0-or-later
// Synthetic, reference-derived reports (nothing here was captured). No LAN
// transport: the Kobra X session is in-memory.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { AgentRuntimeConfig } from '../../packages/connector/src/config/runtime.ts'
import {
  provisionKobraXPrinter,
  type PrinterBinding,
} from '../../packages/connector/src/control/printer-binding.ts'
import type { KobraXFileConnect } from '../../packages/connector/src/kobra-x/file-list.ts'
import {
  createFileList,
  readPrinterFiles,
  type FileListTarget,
} from '../../packages/connector/src/runtime/file-list.ts'
import { createFileTargets } from '../../packages/connector/src/runtime/file-targets.ts'
import { FileListResponse } from '../../packages/farm-protocol/src/file-list.ts'

const DEVICE = { deviceId: 'synthetic-device', modelId: '20030' }

function kobraBinding(assignmentId: string, printerKey: string) {
  return provisionKobraXPrinter(
    {
      assignment_id: assignmentId,
      farm_id: randomUUID(),
      agent_id: randomUUID(),
      printer_key: printerKey,
    },
    {
      printerKey,
      host: '192.0.2.10',
      ...DEVICE,
      clientCertFile: '/synthetic/client.json',
      pinSha256: 'a'.repeat(64),
    },
  )
}

/** Only the fields `createFileTargets` reads; no Moonraker printer is set up. */
function runtimeConfig(
  assignmentId: string,
  printerKey: string,
  bindings: Record<string, PrinterBinding>,
) {
  return {
    collection: { version: 1, printers: [] },
    assignments: [{ assignment_id: assignmentId, printer_key: printerKey }],
    bindingFor: (id: string) => bindings[id],
  } as unknown as AgentRuntimeConfig
}

function targets(config: AgentRuntimeConfig, assignmentId: string) {
  return createFileTargets({
    config,
    assignmentId,
    dataDirectory: '/synthetic-data',
  })
}

test('the exact controlled Kobra X assignment gets a list-only target', () => {
  const assignmentId = randomUUID()
  const binding = kobraBinding(assignmentId, 'kobra-1')
  const files = targets(
    runtimeConfig(assignmentId, 'kobra-1', { [assignmentId]: binding }),
    assignmentId,
  )
  const target = files.fileList.targetFor('kobra-1')
  assert.deepEqual(target, { backend: 'kobra-x', binding })
  assert.equal(target?.backend === 'kobra-x' && target.binding, binding)
  // Upload stays unresolved: there is no Kobra X upload target.
  assert.equal(files.fileTransfer.targetFor('kobra-1'), undefined)
  // Exact key matching; no other printer key reaches this binding.
  assert.equal(files.fileList.targetFor('kobra-2'), undefined)
  assert.equal(files.fileList.targetFor('KOBRA-1'), undefined)
})

test('a binding for another printer or assignment is never selected', () => {
  const assignmentId = randomUUID()
  const otherPrinter = kobraBinding(assignmentId, 'kobra-2')
  assert.equal(
    targets(
      runtimeConfig(assignmentId, 'kobra-1', { [assignmentId]: otherPrinter }),
      assignmentId,
    ).fileList.targetFor('kobra-1'),
    undefined,
  )
  const otherAssignment = kobraBinding(randomUUID(), 'kobra-1')
  assert.equal(
    targets(
      runtimeConfig(assignmentId, 'kobra-1', {
        [assignmentId]: otherAssignment,
      }),
      assignmentId,
    ).fileList.targetFor('kobra-1'),
    undefined,
  )
  // An assignment this Connector does not control has no target at all.
  const unknown = randomUUID()
  assert.equal(
    targets(
      runtimeConfig(assignmentId, 'kobra-1', {
        [assignmentId]: kobraBinding(assignmentId, 'kobra-1'),
      }),
      unknown,
    ).fileList.targetFor('kobra-1'),
    undefined,
  )
})

/** An in-memory session recording every call; it answers reads only. */
function fakeSession() {
  const calls: string[] = []
  const connects: Parameters<KobraXFileConnect>[0][] = []
  let closes = 0
  const connect: KobraXFileConnect = async (options) => {
    connects.push(options)
    const writes = {
      remove: () => calls.push('remove'),
      upload: () => calls.push('upload'),
      start: () => calls.push('start'),
    }
    return {
      control: {
        files: {
          ...writes,
          async list(call) {
            calls.push('list')
            if (!call?.beforeSend()) return { kind: 'unanswered' }
            return {
              kind: 'confirmed',
              correlated: true,
              report: {
                type: 'file',
                action: 'listLocal',
                msgid: 'm',
                state: 'done',
                code: 200,
                data: {},
              },
              data: [
                {
                  filename: 'sample.3mf',
                  sizeBytes: 1234,
                  modifiedAtMs: 1700000000,
                },
              ],
            }
          },
          async details(filename, call) {
            calls.push(`details:${filename}`)
            if (!call?.beforeSend()) return { kind: 'unanswered' }
            return {
              kind: 'confirmed',
              correlated: true,
              report: {
                type: 'file',
                action: 'fileDetails',
                msgid: 'd',
                state: 'done',
                code: 200,
                data: { filename },
              },
              data: { filename, layers: 218, printTimeSeconds: 3723 },
            }
          },
        },
      },
      identity: DEVICE,
      async close() {
        closes++
      },
    }
  }
  return {
    connect,
    calls,
    connects,
    closes: () => closes,
    readCertificate: () => ({
      ok: true as const,
      cert: {
        version: 1 as const,
        format: 'pem' as const,
        subject: 'CN=AnycubicSlicer',
        commonName: 'AnycubicSlicer',
        notBefore: 0,
        notAfter: Number.MAX_SAFE_INTEGER,
        notBeforeIso: '1970-01-01T00:00:00.000Z',
        notAfterIso: '2100-01-01T00:00:00.000Z',
        fingerprintSha256: 'b'.repeat(64),
        certificatePem: 'synthetic-certificate',
        keyPem: 'synthetic-key',
      },
    }),
  }
}

function channel(
  target: FileListTarget,
  actions: string[],
  handle: { current: object } = {
    current: { printer_key: 'kobra-1', actions, role: 'operator' },
  },
) {
  const sent: unknown[] = []
  const list = createFileList({
    targetFor: (key) => (key === 'kobra-1' ? target : undefined),
    admittedHandle: () => handle as never,
    send: (wire) => sent.push(FileListResponse.parse(JSON.parse(wire))),
  })
  return { list, sent, handle }
}

async function ask(
  value: ReturnType<typeof channel>,
  extra: Record<string, unknown> = {},
) {
  assert.equal(
    value.list.receive(
      JSON.stringify({
        type: 'files.list',
        request_id: 'request_1',
        printer_key: 'kobra-1',
        ...extra,
      }),
    ),
    true,
  )
  await value.list.settled()
  return value.sent.at(-1)
}

function kobraTarget(session: ReturnType<typeof fakeSession>) {
  return {
    backend: 'kobra-x' as const,
    binding: kobraBinding(randomUUID(), 'kobra-1'),
    connect: session.connect,
    readCertificate: session.readCertificate,
  }
}

test('an RTC listing with start_print returns enriched generic rows', async () => {
  const session = fakeSession()
  const reply = await ask(channel(kobraTarget(session), ['start_print']))
  assert.deepEqual(reply, {
    type: 'files.list.result',
    request_id: 'request_1',
    printer_key: 'kobra-1',
    ok: true,
    files: [
      {
        name: 'sample.3mf',
        size: 1234,
        modified: 1700000,
        estimatedTime: 3723,
        layers: 218,
      },
    ],
  })
  assert.deepEqual(session.calls, ['list', 'details:sample.3mf'])
  assert.equal(session.connects[0]?.reconnectMs, 0)
  assert.equal(session.closes(), 1)
})

test('a listing without start_print is unauthorized and never connects', async () => {
  const session = fakeSession()
  const reply = await ask(channel(kobraTarget(session), ['file_op', 'pause']))
  assert.deepEqual(reply, {
    type: 'files.list.result',
    request_id: 'request_1',
    printer_key: 'kobra-1',
    ok: false,
    reason: 'unauthorized',
  })
  assert.equal(session.connects.length, 0)
})

for (const [label, extra] of [
  ['directory', { directory: 'models' }],
  ['empty directory', { directory: '' }],
  ['download', { download: 'sample.3mf' }],
  ['config', { config: true }],
  ['timelapse', { timelapse: true, download: 'clip.mp4' }],
] as const) {
  test(`${label} reads are unsupported before connecting`, async () => {
    const session = fakeSession()
    const reply = await ask(
      channel(
        kobraTarget(session),
        ['start_print', 'file_op', 'timelapse', 'config_write'],
        {
          current: {
            printer_key: 'kobra-1',
            actions: ['start_print', 'file_op', 'timelapse', 'config_write'],
            role: 'owner',
          },
        },
      ),
      extra,
    )
    assert.deepEqual(reply, {
      type: 'files.list.result',
      request_id: 'request_1',
      printer_key: 'kobra-1',
      ok: false,
      reason: 'unsupported',
    })
    assert.equal(session.connects.length, 0)
    assert.deepEqual(session.calls, [])
  })
}

test('revocation before a details send fails the listing and closes', async () => {
  const session = fakeSession()
  const handle = {
    current: {
      printer_key: 'kobra-1',
      actions: ['start_print'],
      role: 'operator',
    } as object,
  }
  const revoking: KobraXFileConnect = async (options) => {
    const opened = await session.connect(options)
    const { list } = opened.control.files
    return {
      ...opened,
      control: {
        files: {
          ...opened.control.files,
          async list(call) {
            const result = await list(call)
            // The admitted capability loses start_print after the list reply.
            handle.current = {
              printer_key: 'kobra-1',
              actions: [],
              role: 'operator',
            }
            return result
          },
        },
      },
    }
  }
  const reply = await ask(
    channel({ ...kobraTarget(session), connect: revoking }, [], handle),
  )
  assert.deepEqual(reply, {
    type: 'files.list.result',
    request_id: 'request_1',
    printer_key: 'kobra-1',
    ok: false,
    reason: 'unauthorized',
  })
  assert.deepEqual(session.calls, ['list'])
  assert.equal(session.closes(), 1)
})

test('readPrinterFiles rejects a directory before connecting', async () => {
  const session = fakeSession()
  await assert.rejects(
    readPrinterFiles(kobraTarget(session), {
      signal: new AbortController().signal,
      authorized: () => true,
      previews: false,
      directory: '',
    }),
    /unsupported/,
  )
  assert.equal(session.connects.length, 0)
})
