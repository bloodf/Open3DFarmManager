import { describe, expect, it } from 'vitest'
import * as module from '../../packages/connector/src/control/printer-binding.ts'
import type { PrinterBinding } from '../../packages/connector/src/control/printer-binding.ts'

// The module only parses local provisioning input: no socket, file or printer.

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

const ORIGIN = 'http://192.168.1.10:7125'
const OTHER_ORIGIN = 'http://192.168.1.11:7125'

const scope = (overrides: Record<string, unknown> = {}) => ({
  assignment_id: uuid(1),
  farm_id: uuid(2),
  agent_id: uuid(3),
  printer_key: 'printer-a',
  ...overrides,
})
const moonraker = (overrides: Record<string, unknown> = {}) => ({
  ...scope(),
  moonraker_origin: ORIGIN,
  ...overrides,
})
const registry = () =>
  module.createPrinterBindingRegistry({
    allowedOrigins: [ORIGIN, OTHER_ORIGIN],
  })

type Driver = {
  name: string
  provision: (assignment: unknown, local: unknown) => PrinterBinding
  read: (binding: PrinterBinding) => unknown
  local: (printerKey: string) => Record<string, unknown>
}

const drivers: Driver[] = [
  {
    name: 'Flashforge',
    provision: module.provisionFlashforgePrinter,
    read: module.readFlashforgePrinterBinding,
    local: (printerKey) => ({
      family: 'flashforge',
      printerKey,
      origin: 'http://192.168.1.20:8898',
      credentialFile: '/nonexistent/flashforge.json',
      expect: { serialNumber: 'SERIAL-1', model: 'AD5X' },
      simulated: true,
    }),
  },
  {
    name: 'Anycubic resin',
    provision: module.provisionPhotonResinPrinter,
    read: module.readPhotonResinPrinterBinding,
    local: (printerKey) => ({ printerKey, model: 'Photon' }),
  },
  {
    name: 'SDCP',
    provision: module.provisionSdcpPrinter,
    read: module.readSdcpPrinterBinding,
    local: (printerKey) => ({
      printerKey,
      host: '192.168.1.21',
      mainboardId: 'board-1',
      model: 'Saturn 4 Ultra',
    }),
  },
  {
    name: 'Phrozen',
    provision: module.provisionPhrozenPrinter,
    read: module.readPhrozenPrinterBinding,
    local: (printerKey) => ({
      family: 'phrozen',
      printerKey,
      origin: 'ws://192.168.1.22:3030',
      discoveryPort: 3000,
      simulated: true,
      expect: {
        id: 'device-1',
        board: 'abcdef',
        model: 'Sonic Mighty Revo 14K',
        firmware: 'V153',
      },
    }),
  },
  {
    name: 'HALOT',
    provision: module.provisionHalotPrinter,
    read: module.readHalotPrinterBinding,
    local: (printerKey) => ({
      family: 'halot',
      printerKey,
      origin: 'ws://192.168.1.23:18188',
      passwordFile: '/nonexistent/halot.json',
      simulated: true,
      expect: { model: 'HALOT-X1' },
    }),
  },
  {
    name: 'Bambu',
    provision: module.provisionBambuPrinter,
    read: module.readBambuPrinterBinding,
    local: (printerKey) => ({
      printerKey,
      host: '192.168.1.24',
      serial: 'SERIAL2',
      credentialFile: '/nonexistent/bambu.json',
      pinSha256: 'a'.repeat(64),
      allowedEndpoints: [{ host: '192.168.1.24' }],
    }),
  },
  {
    name: 'Creality',
    provision: module.provisionCrealityPrinter,
    read: module.readCrealityPrinterBinding,
    local: (printerKey) => ({ printerKey, host: '192.168.1.25' }),
  },
  {
    name: 'Anycubic',
    provision: module.provisionAnycubicPrinter,
    read: module.readAnycubicPrinterBinding,
    local: (printerKey) => ({
      printerKey,
      host: '192.168.1.26',
      modelId: '20024',
      deviceId: 'device-2',
      username: 'user',
      passwordFile: '/nonexistent/anycubic',
    }),
  },
  {
    name: 'Kobra X',
    provision: module.provisionKobraXPrinter,
    read: module.readKobraXPrinterBinding,
    local: (printerKey) => ({
      printerKey,
      host: '192.168.1.27',
      modelId: '20030',
      deviceId: 'device-3',
      clientCertFile: '/nonexistent/kobra-x.pem',
      pinSha256: 'b'.repeat(64),
    }),
  },
  {
    name: 'KobraLink',
    provision: module.provisionKobraLinkPrinter,
    read: module.readKobraLinkPrinterBinding,
    local: (printerKey) => ({
      backend: 'kobralink',
      version: 2,
      bridgeInstance: 'bridge-1',
      origin: 'http://192.168.1.28:7126',
      deviceId: 'device-4',
      id: 'local-1',
      printerKey,
      revision: 1,
      credentialFile: '/nonexistent/kobralink.json',
    }),
  },
]

const expectNoDriverMapping = (binding: PrinterBinding, except?: Driver) => {
  for (const driver of drivers)
    if (driver !== except) expect(driver.read(binding), driver.name).toBeNull()
}

describe('local Moonraker binding registry', () => {
  it('requires a bounded allowlist of canonical HTTP origins', () => {
    const create = (allowedOrigins: string[]) => () =>
      module.createPrinterBindingRegistry({ allowedOrigins })
    expect(create([])).toThrow('Invalid local origin allowlist')
    expect(create(Array<string>(129).fill(ORIGIN))).toThrow(
      'Invalid local origin allowlist',
    )
    for (const origin of [
      `${ORIGIN}/`,
      `${ORIGIN}/printer`,
      'ws://192.168.1.10:7125',
      'http://user:secret@192.168.1.10:7125',
      'http://PRINTER.local',
    ])
      expect(create([origin]), origin).toThrow(
        'Expected a canonical allowlisted Moonraker origin',
      )
    expect(create(['not a url'])).toThrow()
  })

  it('refuses an origin that is not locally allowed', () => {
    const local = module.createPrinterBindingRegistry({
      allowedOrigins: [ORIGIN],
    })
    expect(() =>
      local.provision(moonraker({ moonraker_origin: OTHER_ORIGIN })),
    ).toThrow('Moonraker origin is not locally allowed')
    // The refused attempt reserves neither the assignment nor the printer.
    expect(module.readPrinterBinding(local.provision(moonraker()))).toEqual(
      moonraker(),
    )
  })

  it('refuses a missing, malformed or extended assignment', () => {
    const local = registry()
    for (const key of Object.keys(moonraker())) {
      const input: Record<string, unknown> = moonraker()
      delete input[key]
      expect(() => local.provision(input), key).toThrow()
    }
    for (const overrides of [
      { assignment_id: 'not-a-uuid' },
      { farm_id: uuid(0xabc).toUpperCase() },
      { agent_id: uuid(0xabc).toUpperCase() },
      { printer_key: '' },
      { printer_key: 'a'.repeat(129) },
      { printer_key: 'a\0b' },
      { printer_key: 'a\ud800' },
      { backend: 'moonraker' },
    ])
      expect(
        () => local.provision(moonraker(overrides)),
        JSON.stringify(overrides),
      ).toThrow()
  })

  it('never rebinds an assignment to another printer or connector', () => {
    const local = registry()
    const binding = local.provision(moonraker())
    expect(local.provision(moonraker())).toBe(binding)
    for (const overrides of [
      { farm_id: uuid(20) },
      { agent_id: uuid(30) },
      { printer_key: 'printer-b' },
      { moonraker_origin: OTHER_ORIGIN },
    ])
      expect(
        () => local.provision(moonraker(overrides)),
        JSON.stringify(overrides),
      ).toThrow('cannot be rebound')
    expect(module.readPrinterBinding(binding)).toEqual(moonraker())
  })

  it('keeps one active assignment per farm and printer key', () => {
    const local = registry()
    local.provision(moonraker())
    expect(() =>
      local.provision(
        moonraker({
          assignment_id: uuid(4),
          agent_id: uuid(30),
          moonraker_origin: OTHER_ORIGIN,
        }),
      ),
    ).toThrow('Printer already has an active local assignment')
    const otherFarm = local.provision(
      moonraker({
        assignment_id: uuid(5),
        farm_id: uuid(20),
        moonraker_origin: OTHER_ORIGIN,
      }),
    )
    expect(module.readPrinterBinding(otherFarm)?.moonraker_origin).toBe(
      OTHER_ORIGIN,
    )
  })

  it('returns a snapshot that neither the caller nor a reader can repoint', () => {
    const input = moonraker()
    const binding = registry().provision(input)
    input.printer_key = 'printer-b'
    input.moonraker_origin = OTHER_ORIGIN
    const snapshot = module.readPrinterBinding(binding)!
    expect(snapshot).toEqual(moonraker())
    expect(Reflect.set(snapshot, 'moonraker_origin', OTHER_ORIGIN)).toBe(false)
    expect(Object.isFrozen(binding)).toBe(true)
    expect(() => JSON.stringify({ binding })).toThrow('cannot be serialized')
  })

  it('revokes a retired handle permanently and frees only the printer', () => {
    const local = registry()
    const binding = local.provision(moonraker())
    local.retire(binding)
    expect(module.readPrinterBinding(binding)).toBeNull()
    expect(module.readRuntimePrinterBinding(binding)).toBeNull()
    expect(() => local.provision(moonraker())).toThrow('cannot be rebound')
    const next = local.provision(moonraker({ assignment_id: uuid(4) }))
    expect(module.readPrinterBinding(next)?.assignment_id).toBe(uuid(4))
    expect(module.readPrinterBinding(binding)).toBeNull()
  })

  it('refuses to retire a handle from another registry', () => {
    const local = registry()
    const foreign = registry().provision(moonraker())
    const own = local.provision(moonraker())
    expect(() => local.retire(foreign)).toThrow('Unknown local printer binding')
    expect(() => local.retire({} as PrinterBinding)).toThrow(
      'Unknown local printer binding',
    )
    expect(module.readPrinterBinding(own)).toEqual(moonraker())
    expect(module.readPrinterBinding(foreign)).toEqual(moonraker())
  })

  it('grants nothing to a forged or copied handle', () => {
    const real = registry().provision(moonraker())
    for (const forged of [
      {},
      moonraker(),
      Object.create(real as object),
      Object.create(Object.getPrototypeOf(real) as object),
    ] as PrinterBinding[]) {
      expect(module.readPrinterBinding(forged)).toBeNull()
      expect(module.readRuntimePrinterBinding(forged)).toBeNull()
      expectNoDriverMapping(forged)
    }
  })

  it('refuses new assignments beyond the local capacity', () => {
    const local = registry()
    const input = (n: number) =>
      moonraker({ assignment_id: uuid(1000 + n), printer_key: `printer-${n}` })
    const first = local.provision(input(0))
    for (let n = 1; n < 1000; n++) local.provision(input(n))
    expect(() => local.provision(input(1000))).toThrow(
      'Local assignment capacity exhausted',
    )
    expect(local.provision(input(0))).toBe(first)
  })

  it('exposes a Moonraker handle to no other driver', () => {
    expectNoDriverMapping(registry().provision(moonraker()))
  })
})

describe.each(drivers)('$name command binding', (driver) => {
  const provision = (assignment: unknown = scope(), key = 'printer-a') =>
    driver.provision(assignment, driver.local(key))

  it('refuses a local printer other than the assigned one', () => {
    expect(() => provision(scope(), 'printer-b')).toThrow('assignment mismatch')
    expect(() => provision(scope({ printer_key: 'printer-b' }))).toThrow(
      'assignment mismatch',
    )
  })

  it('refuses a missing identity or a caller-chosen Moonraker endpoint', () => {
    for (const key of Object.keys(scope())) {
      const input: Record<string, unknown> = scope()
      delete input[key]
      expect(() => provision(input), key).toThrow()
    }
    expect(() => provision(moonraker())).toThrow()
    expect(() => driver.provision(scope(), undefined)).toThrow()
  })

  it('maps each handle to its own printer and driver only', () => {
    const first = provision()
    const second = provision(
      scope({ assignment_id: uuid(4), printer_key: 'printer-b' }),
      'printer-b',
    )
    expect(driver.read(first)).toMatchObject({ printerKey: 'printer-a' })
    expect(driver.read(second)).toMatchObject({ printerKey: 'printer-b' })
    expectNoDriverMapping(first, driver)
    expect(module.readPrinterBinding(first)).toEqual({
      ...scope(),
      moonraker_origin: '',
    })
    expect(module.readRuntimePrinterBinding(first)).toMatchObject(scope())
    expect(module.readRuntimePrinterBinding(second)).toMatchObject({
      assignment_id: uuid(4),
      printer_key: 'printer-b',
    })
  })

  it('ignores later changes to the caller input', () => {
    const assignment = scope()
    const local = driver.local('printer-a')
    const binding = driver.provision(assignment, local)
    assignment.agent_id = uuid(30)
    assignment.printer_key = 'printer-b'
    local.printerKey = 'printer-b'
    expect(module.readPrinterBinding(binding)).toMatchObject(scope())
    expect(driver.read(binding)).toMatchObject({ printerKey: 'printer-a' })
    expect(Reflect.set(driver.read(binding) as object, 'printerKey', 'x')).toBe(
      false,
    )
  })

  it('cannot be retired through an unrelated Moonraker registry', () => {
    const binding = provision()
    expect(() => registry().retire(binding)).toThrow(
      'Unknown local printer binding',
    )
    expect(driver.read(binding)).not.toBeNull()
  })
})

describe('model and backend restrictions', () => {
  it('refuses Kobra X control for another model', () => {
    const kobraX = drivers.find((driver) => driver.name === 'Kobra X')!
    expect(() =>
      module.provisionKobraXPrinter(scope(), {
        ...kobraX.local('printer-a'),
        modelId: '20024',
      }),
    ).toThrow('Kobra X assignment mismatch')
  })

  it.each([
    'sdcp',
    'formlabs',
    'prusa-link',
    'flashforge',
    'phrozen',
    'qidi',
    'anycubic-resin',
    'halot',
  ])('gives a read-only %s handle no command mapping', (backend) => {
    const binding = module.provisionReadonlyPrinter(scope({ backend }))
    expect(module.readRuntimePrinterBinding(binding)).toEqual(
      scope({ backend }),
    )
    expect(module.readPrinterBinding(binding)).toBeNull()
    expectNoDriverMapping(binding)
    expect(() => registry().retire(binding)).toThrow(
      'Unknown local printer binding',
    )
  })

  it('refuses an unknown or command-shaped read-only assignment', () => {
    expect(() =>
      module.provisionReadonlyPrinter(scope({ backend: 'moonraker' })),
    ).toThrow()
    expect(() =>
      module.provisionReadonlyPrinter(
        scope({ backend: 'sdcp', moonraker_origin: ORIGIN }),
      ),
    ).toThrow()
  })
})
