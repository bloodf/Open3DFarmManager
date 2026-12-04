/**
 * Limites de identidade e de recusa dos alvos de arquivo do runtime
 * (#576, #668). O alvo é a autoridade local: a impressora controlada é a
 * única que recebe alvo de listagem ou de envio, e só quando o binding
 * local provisionado é o dela. Um binding de outro tipo, de outra impressora
 * ou de outra origem não serve, e uma impressora que o Conector não
 * habilitou para controle não recebe alvo nenhum.
 *
 * Nada aqui abre socket, navegador, simulador ou impressora: as
 * credenciais sintéticas ficam num diretório temporário próprio, com
 * permissão privada, e nenhuma chave configurada é lida.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createFileTargets } from '../../packages/connector/src/runtime/file-targets.ts'
import {
  supportsFileUpload,
  type FileUploadTarget,
} from '../../packages/connector/src/runtime/file-upload.ts'
import { parseLocalCollectorConfig } from '../../packages/connector/src/config/local.ts'
import { parseCollectorConfig as parseAnycubic } from '../../packages/connector/src/config/anycubic.ts'
import { parseCollectorConfig as parseSdcp } from '../../packages/connector/src/config/sdcp.ts'
import { parseCollectorConfig as parsePrusa } from '../../packages/connector/src/prusa/config.ts'
import { parseRtcRuntimeConfig } from '../../packages/connector/src/config/rtc.ts'
import type { AgentRuntimeConfig } from '../../packages/connector/src/config/runtime.ts'
import {
  createPrinterBindingRegistry,
  provisionAnycubicPrinter,
  provisionKobraLinkPrinter,
  provisionPhrozenPrinter,
  provisionReadonlyPrinter,
  provisionSdcpPrinter,
} from '../../packages/connector/src/control/printer-binding.ts'

const IDS = {
  assignment_id: '11111111-1111-4111-8111-111111111111',
  farm_id: '22222222-2222-4222-8222-222222222222',
  agent_id: '33333333-3333-4333-8333-333333333333',
}
const KEY = 'printer-k'
const FOREIGN = 'printer-other'
const MOONRAKER_ORIGIN = 'http://127.0.0.1:7125'
const KOBRA_ORIGIN = 'http://127.0.0.1:9000'
const PHROZEN_ORIGIN = 'ws://127.0.0.1:7126'

/**
 * A forma sob teste é a que o Conector aceita: as coleções passam pelos
 * parsers reais de coletor e o runtime mantém as mesmas seções
 * opcionais/nulas que o Conector devolve.
 */
const runtimeFor = (
  collection: AgentRuntimeConfig['collection'],
  bindingFor: AgentRuntimeConfig['bindingFor'],
  assignments: AgentRuntimeConfig['assignments'],
): AgentRuntimeConfig =>
  ({
    camera: null,
    rtc: parseRtcRuntimeConfig(undefined),
    collection,
    telemetry: {
      endpoint: 'https://telemetry.invalid',
      audience: 'openfarm-connector',
      timeoutMs: 5000,
      retryMinMs: 1000,
      retryMaxMs: 30000,
      idleMs: 500,
    },
    discovery: { enabled: true, intervalMs: 600_000 },
    renewal: undefined,
    assignments,
    signalling: undefined,
    pause: null,
    bindingFor,
  }) satisfies AgentRuntimeConfig

let root: string
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'runtime-file-targets-'))
})
afterAll(async () => {
  await rm(root, { recursive: true, force: true })
})

/** Uma credencial privada inventada, pertencente só a esta tarefa. */
async function privateJson(name: string, value: unknown) {
  const path = join(root, name)
  await writeFile(path, JSON.stringify(value), { mode: 0o600 })
  return path
}

/** O binding local que um alvo carrega, nos backends que guardam um. */
const bindingOf = (target: FileUploadTarget | undefined): unknown => {
  if (!target) return undefined
  if (
    target.backend === 'sdcp' ||
    target.backend === 'phrozen' ||
    target.backend === 'anycubic'
  )
    return target.binding
  return undefined
}

const kobraBinding = {
  backend: 'kobralink' as const,
  version: 2 as const,
  bridgeInstance: 'bridge-probe',
  origin: KOBRA_ORIGIN,
  deviceId: 'device-probe',
  id: 'bridge-probe',
  printerKey: KEY,
  revision: 1,
  credentialFile: '',
}

/** A coleção KobraLink, com a credencial que a própria ponte lê. */
async function kobraCollection() {
  const credentialFile = await privateJson('kobra-credential.json', {
    version: 1,
    bridgeInstance: kobraBinding.bridgeInstance,
    origin: KOBRA_ORIGIN,
    deviceId: kobraBinding.deviceId,
    id: kobraBinding.id,
    printerKey: KEY,
    revision: kobraBinding.revision,
    name: 'probe',
    email: 'probe@example.invalid',
    password: 'probe-secret',
  })
  const binding = { ...kobraBinding, credentialFile }
  const collection = parseLocalCollectorConfig({
    version: 2,
    allowedOrigins: [],
    printers: [],
    kobralink: { allowedOrigins: [KOBRA_ORIGIN], printers: [binding] },
  })
  return { binding, collection }
}

/** The read-only handle the runtime provisions without a control opt-in. */
const readonlyKobra = {
  ...IDS,
  printer_key: KEY,
  backend: 'kobralink' as const,
  bridgeInstance: kobraBinding.bridgeInstance,
  origin: KOBRA_ORIGIN,
  deviceId: kobraBinding.deviceId,
  id: kobraBinding.id,
  revision: kobraBinding.revision,
}

const kobraAssignment = { ...readonlyKobra }

describe('alvos de arquivo do runtime', () => {
  it('recusa a impressora KobraLink que o Conector não habilitou para controle', async () => {
    // O runtime provisiona KobraLink como handle somente-leitura quando a
    // lista de controle não traz a atribuição. Essa impressora não tem
    //.binding local de controle, então não recebe alvo de arquivo nenhum.
    const { collection } = await kobraCollection()
    const readonly = provisionReadonlyPrinter(readonlyKobra)
    const targets = createFileTargets({
      config: runtimeFor(collection, () => readonly, [kobraAssignment]),
      assignmentId: IDS.assignment_id,
      dataDirectory: root,
    })
    expect(targets.fileTransfer.targetFor(KEY)).toBeUndefined()
    expect(targets.fileList.targetFor(KEY)).toBeUndefined()
    expect(targets.fileTransfer.targetFor(FOREIGN)).toBeUndefined()
  })

  it('entrega o alvo da impressora KobraLink habilitada para controle', async () => {
    const { binding, collection } = await kobraCollection()
    const handle = provisionKobraLinkPrinter(
      { ...IDS, printer_key: KEY },
      binding,
    )
    const targets = createFileTargets({
      config: runtimeFor(collection, () => handle, [kobraAssignment]),
      assignmentId: IDS.assignment_id,
      dataDirectory: root,
    })
    expect(targets.fileTransfer.targetFor(KEY)).toMatchObject({
      backend: 'kobralink',
      binding: { id: 'bridge-probe', deviceId: 'device-probe' },
    })
    expect(targets.fileList.targetFor(KEY)).toMatchObject({
      backend: 'kobralink',
      binding: { id: 'bridge-probe', deviceId: 'device-probe' },
    })
    // A identidade do alvo é a impressora controlada: outra chave não pega.
    expect(targets.fileTransfer.targetFor(FOREIGN)).toBeUndefined()
    expect(targets.fileList.targetFor(FOREIGN)).toBeUndefined()
  })

  it('recusa a impressora Moonraker cujo binding local é de outra impressora', () => {
    const collection = parseLocalCollectorConfig({
      version: 1,
      allowedOrigins: [MOONRAKER_ORIGIN],
      printers: [{ printerKey: KEY, origin: MOONRAKER_ORIGIN }],
    })
    const registry = createPrinterBindingRegistry({
      allowedOrigins: [MOONRAKER_ORIGIN],
    })
    const other = registry.provision({
      ...IDS,
      printer_key: FOREIGN,
      moonraker_origin: MOONRAKER_ORIGIN,
    })
    const targets = createFileTargets({
      config: runtimeFor(collection, () => other, [
        { ...IDS, printer_key: KEY, moonraker_origin: MOONRAKER_ORIGIN },
      ]),
      assignmentId: IDS.assignment_id,
      dataDirectory: root,
    })
    expect(targets.fileTransfer.targetFor(KEY)).toBeUndefined()
    expect(targets.fileList.targetFor(KEY)).toBeUndefined()
  })

  it('recusa a impressora Moonraker cuja origem do binding não é a da coleção', () => {
    const otherOrigin = 'http://127.0.0.1:7126'
    const collection = parseLocalCollectorConfig({
      version: 1,
      allowedOrigins: [MOONRAKER_ORIGIN, otherOrigin],
      printers: [{ printerKey: KEY, origin: MOONRAKER_ORIGIN }],
    })
    const registry = createPrinterBindingRegistry({
      allowedOrigins: [MOONRAKER_ORIGIN, otherOrigin],
    })
    const mismatched = registry.provision({
      ...IDS,
      printer_key: KEY,
      moonraker_origin: otherOrigin,
    })
    const targets = createFileTargets({
      config: runtimeFor(collection, () => mismatched, [
        { ...IDS, printer_key: KEY, moonraker_origin: MOONRAKER_ORIGIN },
      ]),
      assignmentId: IDS.assignment_id,
      dataDirectory: root,
    })
    expect(targets.fileTransfer.targetFor(KEY)).toBeUndefined()
    expect(targets.fileList.targetFor(KEY)).toBeUndefined()
  })

  it('dá ao SDCP um alvo de envio com binding e nenhuma listagem', () => {
    const local = {
      printerKey: KEY,
      host: '127.0.0.1',
      mainboardId: 'board-probe',
      model: 'ELEGOO Saturn 4 Ultra',
    }
    const collection = parseSdcp({
      version: 6,
      allowedOrigins: [],
      printers: [],
      sdcp: { printers: [local] },
    })
    const handle = provisionSdcpPrinter({ ...IDS, printer_key: KEY }, local)
    const targets = createFileTargets({
      config: runtimeFor(collection, () => handle, [
        { ...IDS, printer_key: KEY, backend: 'sdcp' },
      ]),
      assignmentId: IDS.assignment_id,
      dataDirectory: root,
    })
    expect(targets.fileTransfer.targetFor(KEY)?.backend).toBe('sdcp')
    expect(bindingOf(targets.fileTransfer.targetFor(KEY))).toBe(handle)
    // A listagem SDCP não está ligada: o alvo de listagem não existe.
    expect(targets.fileList.targetFor(KEY)).toBeUndefined()
    expect(targets.fileTransfer.targetFor(FOREIGN)).toBeUndefined()
  })

  it('recusa o envio SDCP sem binding local de controle', () => {
    const local = {
      printerKey: KEY,
      host: '127.0.0.1',
      mainboardId: 'board-probe',
      model: 'ELEGOO Saturn 4 Ultra',
    }
    const collection = parseSdcp({
      version: 6,
      allowedOrigins: [],
      printers: [],
      sdcp: { printers: [local] },
    })
    const readonly = provisionReadonlyPrinter({
      ...IDS,
      printer_key: KEY,
      backend: 'sdcp',
    })
    const targets = createFileTargets({
      config: runtimeFor(collection, () => readonly, [
        { ...IDS, printer_key: KEY, backend: 'sdcp' },
      ]),
      assignmentId: IDS.assignment_id,
      dataDirectory: root,
    })
    expect(targets.fileTransfer.targetFor(KEY)).toBeUndefined()
    expect(targets.fileList.targetFor(KEY)).toBeUndefined()
  })

  it('dá ao Phrozen um alvo de envio com binding e nenhuma listagem', () => {
    const driver = {
      family: 'phrozen' as const,
      printerKey: KEY,
      origin: PHROZEN_ORIGIN,
      discoveryPort: 7126,
      simulated: false,
      expect: {
        id: 'probe-id',
        board: 'abcdef',
        model: 'Sonic Mighty Revo 14K',
        firmware: 'V153' as const,
      },
    }
    const collection = parsePrusa({
      version: 8,
      allowedOrigins: [PHROZEN_ORIGIN],
      printers: [],
      drivers: [driver],
    })
    const handle = provisionPhrozenPrinter({ ...IDS, printer_key: KEY }, driver)
    const qualifiedWrites = [
      { model: 'Sonic Mighty Revo 14K', firmwareVersion: 'V153' },
    ]
    const targets = createFileTargets({
      config: runtimeFor(collection, () => handle, [
        { ...IDS, printer_key: KEY, backend: 'phrozen' },
      ]),
      assignmentId: IDS.assignment_id,
      dataDirectory: root,
      phrozenQualifiedWrites: qualifiedWrites,
    })
    expect(targets.fileTransfer.targetFor(KEY)?.backend).toBe('phrozen')
    expect(bindingOf(targets.fileTransfer.targetFor(KEY))).toBe(handle)
    // O alvo carrega a lista de qualificação que o chamador forneceu: a
    // habilitação do par é decidida pelo runtime, não pelo alvo.
    expect(targets.fileTransfer.targetFor(KEY)).toMatchObject({
      qualifiedWrites,
    })
    // A listagem Phrozen não está ligada: o alvo de listagem não existe.
    expect(targets.fileList.targetFor(KEY)).toBeUndefined()
    expect(targets.fileTransfer.targetFor(FOREIGN)).toBeUndefined()
  })

  it('não confunde o alvo Anycubic de LAN com um alvo de envio', () => {
    const lan = {
      printerKey: KEY,
      host: '127.0.0.1',
      port: 9883,
      modelId: '20030',
      deviceId: 'device-probe',
      username: 'probe',
      passwordFile: join(root, 'anycubic-password.txt'),
    }
    const collection = parseAnycubic({
      version: 5,
      allowedOrigins: [],
      printers: [],
      anycubic: { printers: [lan] },
    })
    const handle = provisionAnycubicPrinter({ ...IDS, printer_key: KEY }, lan)
    const targets = createFileTargets({
      config: runtimeFor(collection, () => handle, [
        { ...IDS, printer_key: KEY, moonraker_origin: '' },
      ]),
      assignmentId: IDS.assignment_id,
      dataDirectory: root,
    })
    const target = targets.fileTransfer.targetFor(KEY)
    expect(target?.backend).toBe('anycubic')
    // O alvo de LAN não tem binding, então o envio é recusado como
    // não suportado: nenhum arquivo chega a uma impressora sem controle.
    expect(bindingOf(target)).toBeUndefined()
    if (!target) throw new Error('o alvo Anycubic de LAN deve existir')
    expect(supportsFileUpload(target, 'parte.gcode.3mf', true)).toBe(false)
  })

  it('dá ao Anycubic de modelo de arquivo um alvo de envio com binding', () => {
    const file = {
      printerKey: KEY,
      host: '127.0.0.1',
      port: 9883,
      modelId: '20024',
      deviceId: 'device-probe',
      username: 'probe',
      passwordFile: join(root, 'anycubic-password.txt'),
    }
    const collection = parseAnycubic({
      version: 5,
      allowedOrigins: [],
      printers: [],
      anycubic: { printers: [file] },
    })
    const handle = provisionAnycubicPrinter({ ...IDS, printer_key: KEY }, file)
    const targets = createFileTargets({
      config: runtimeFor(collection, () => handle, [
        { ...IDS, printer_key: KEY, moonraker_origin: '' },
      ]),
      assignmentId: IDS.assignment_id,
      dataDirectory: root,
    })
    const target = targets.fileTransfer.targetFor(KEY)
    expect(target?.backend).toBe('anycubic')
    expect(bindingOf(target)).toBe(handle)
    if (!target) throw new Error('o alvo Anycubic de arquivo deve existir')
    expect(supportsFileUpload(target, 'parte.gcode.3mf', true)).toBe(true)
    // Uma lista que não é do modelo de arquivo continua recusada.
    expect(supportsFileUpload(target, 'parte.gcode', true)).toBe(false)
  })

  it('não entrega alvo a uma atribuição que o runtime não conhece', async () => {
    const { binding, collection } = await kobraCollection()
    const handle = provisionKobraLinkPrinter(
      { ...IDS, printer_key: KEY },
      binding,
    )
    const targets = createFileTargets({
      config: runtimeFor(collection, () => handle, [kobraAssignment]),
      assignmentId: '22222222-2222-4222-8222-222222222222',
      dataDirectory: root,
    })
    expect(targets.fileTransfer.targetFor(KEY)).toBeUndefined()
    expect(targets.fileList.targetFor(KEY)).toBeUndefined()
  })
})
