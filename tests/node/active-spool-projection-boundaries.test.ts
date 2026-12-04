import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ActiveSpools,
  PrinterState,
  activeSpoolsFromMaterials,
} from '@open3dfarmmanager/farm-protocol'
import type {
  IntegrationPrincipal,
  IntegrationPrinterRow,
} from '../../apps/farm/server/utils/integration-auth.ts'
import { getIntegrationPrinterStatus } from '../../apps/farm/server/utils/integration-printers.ts'

const farmId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const printerId = '11111111-1111-4111-8111-111111111111'
const now = 1_700_000_000_000

type Materials = NonNullable<PrinterState['materials']>

/** Returns the materials only after the whole state passes `PrinterState`. */
function validated(materials?: Materials) {
  const state = {
    printerKey: 'printer',
    state: 'printing',
    progress: 0.5,
    observedAt: now,
    ...(materials ? { materials } : {}),
  }
  const parsed = PrinterState.safeParse(state)
  assert.ok(parsed.success, 'fixture must be schema-valid printer state')
  return { state, materials: parsed.data.materials }
}

async function singleStatus(state: unknown) {
  const principal: IntegrationPrincipal = {
    appId: 'app',
    scopes: ['printers:read'],
    grants: [
      {
        id: 'grant',
        appId: 'app',
        farmId,
        printerAssignmentId: null,
        scopes: ['printers:read'],
        requiresApproval: false,
        createdAt: now,
        disabledAt: null,
        disabledReason: null,
      },
    ],
  }
  const row: IntegrationPrinterRow = {
    id: printerId,
    farmId,
    printerKey: 'printer',
    sandbox: false,
    state,
    observedAt: now,
  }
  return getIntegrationPrinterStatus(
    principal,
    { readPrinter: async () => row },
    printerId,
  )
}

const publishedStatus = {
  printerId,
  farmId,
  printerKey: 'printer',
  state: 'printing',
  progress: 0.5,
  observedAt: now,
}

test('only unnamed slots project to no active spools', async () => {
  const { state, materials } = validated([
    { slot: '' },
    {
      slot: '',
      materialType: 'PLA',
      colorHex: 'AABBCCFF',
      remainingPercent: 50,
      active: true,
    },
  ])
  assert.equal(activeSpoolsFromMaterials(materials), undefined)
  assert.deepEqual(await singleStatus(state), publishedStatus)
})

test('identified slots survive unnamed neighbours in their own order', async () => {
  const { state, materials } = validated([
    { slot: '', materialType: 'ABS', active: true },
    {
      slot: 'ams:0:0',
      materialType: 'PLA',
      colorHex: 'AABBCCFF',
      remainingPercent: 0,
    },
    { slot: '' },
    { slot: 'external', materialType: 'PETG' },
  ])
  const expected = [
    {
      slot: 'ams:0:0',
      material: 'PLA',
      colorHex: 'aabbcc',
      remainingPercent: 0,
    },
    { slot: 'external', material: 'PETG' },
  ]
  assert.deepEqual(activeSpoolsFromMaterials(materials), expected)
  assert.deepEqual(await singleStatus(state), {
    ...publishedStatus,
    activeSpools: expected,
  })
})

test('absent or empty materials publish no active spools', async () => {
  for (const input of [undefined, []]) {
    const { state, materials } = validated(input)
    assert.equal(activeSpoolsFromMaterials(materials), undefined)
    assert.deepEqual(await singleStatus(state), publishedStatus)
  }
})

test('boundary-length values in all seventeen slots are published', async () => {
  const { state, materials } = validated(
    Array.from({ length: 17 }, (_, index) => ({
      slot: index === 0 ? 'x' : String(index).padStart(32, 's'),
      materialType: 'm'.repeat(64),
      remainingPercent: 100,
    })),
  )
  const expected = materials!.map(({ slot }) => ({
    slot,
    material: 'm'.repeat(64),
    remainingPercent: 100,
  }))
  assert.deepEqual(activeSpoolsFromMaterials(materials), expected)
  assert.deepEqual(ActiveSpools.parse(expected), expected)
  assert.deepEqual(await singleStatus(state), {
    ...publishedStatus,
    activeSpools: expected,
  })
})

test('invalid data other than an unnamed slot is still refused', () => {
  const named = { slot: 'external' }
  for (const invalid of [
    [{ slot: 's'.repeat(33) }],
    [{ slot: 'external', materialType: 'm'.repeat(65) }],
    [{ slot: 'external', remainingPercent: 101 }],
    Array.from({ length: 18 }, () => named),
  ])
    assert.throws(
      () => activeSpoolsFromMaterials([{ slot: '' }, ...invalid]),
      { name: 'ZodError' },
      JSON.stringify(invalid),
    )
})
