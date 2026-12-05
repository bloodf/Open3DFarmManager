// SPDX-License-Identifier: AGPL-3.0-or-later
import { expect, it } from 'vitest'
import {
  buildArgs,
  chosenReplaySlot,
  confirmationError,
  slotValue,
  suggestMapping,
  type ReplayPrinter,
  type ReplaySource,
} from '../../apps/farm/app/utils/replay-view.ts'

const source: ReplaySource = {
  sha256: 'a'.repeat(64),
  name: 'peca.3mf',
  kind: '3mf',
  plateCount: 1,
  metadata: { tools: [{ filamentType: 'PLA', filamentColour: '#ff0000' }] },
  storageLocation: 'connector',
  agentId: 'agent',
}
const printer: ReplayPrinter = {
  key: 'printer',
  label: 'Impressora',
  agentId: 'agent',
  model: 'X1C',
  nozzleDiameters: [0.4],
  backend: 'bambu',
  connectorOnline: true,
  live: true,
  materials: [],
}

it('selects sparse reordered AMS rows by physical identity through replay and arguments', () => {
  for (const materials of [
    [
      { slot: 'ams:1:0', materialType: 'PLA', colorHex: 'FF0000FF' },
      { slot: 'ams:0:2', materialType: 'PETG', colorHex: '0000FFFF' },
    ],
    [
      { slot: 'ams:0:2', materialType: 'PETG', colorHex: '0000FFFF' },
      { slot: 'external', materialType: 'PLA', colorHex: 'FF0000FF' },
      { slot: 'ams:1:0', materialType: 'PLA', colorHex: 'FF0000FF' },
    ],
  ]) {
    const selected = { ...printer, materials }
    const mapping = suggestMapping(source, selected)
    expect(mapping).toEqual([4])
    expect(chosenReplaySlot(selected, mapping, 0)).toMatchObject({
      label: 'Slot ams:1:0',
      materialType: 'PLA',
      colorHex: 'FF0000FF',
    })
    expect(chosenReplaySlot(selected, [1], 0)).toBeNull()
    const choice = {
      source,
      printer: selected,
      mapping,
      plate: 1,
      bedClear: true,
    }
    expect(confirmationError(choice)).toBeUndefined()
    expect(buildArgs(choice)).toEqual({
      sha256: 'a'.repeat(64),
      plate: 1,
      ams_mapping: [4],
    })
  }
})

it.each(['0', '4', '15', '128', '135'])(
  'preserves supported numeric legacy tray %s',
  (slot) => {
    const selected = { ...printer, materials: [{ slot, materialType: 'PLA' }] }
    const mapping = suggestMapping(source, selected)
    expect(mapping).toEqual([Number(slot)])
    expect(chosenReplaySlot(selected, mapping, 0)?.label).toBe(`Slot ${slot}`)
    expect(
      buildArgs({
        source,
        printer: selected,
        mapping,
        plate: 1,
        bedClear: true,
      }).ams_mapping,
    ).toEqual([Number(slot)])
  },
)

// ams.ts documents virtual status IDs 255/254 and tray_now's distinct meaning.
// Neither establishes an external sentinel for project_file. Refuse it here.
it.each([
  'external',
  'external:254',
  '254',
  '255',
  '16',
  '127',
  '136',
  '256',
  '999',
  '01',
  '-1',
  '1.5',
  'ams:4:0',
  'ams:1:4',
  'ams:128:1',
  'ams:136:0',
  'garbage',
])(
  'refuses unsupported identity %s without selecting a physical tray',
  (slot) => {
    const selected = { ...printer, materials: [{ slot, materialType: 'PLA' }] }
    expect(slotValue(selected.materials[0]!, 1)).toBe(-1)
    expect(suggestMapping(source, selected)).toEqual([-1])
    expect(chosenReplaySlot(selected, [-1], 0)).toBeNull()
    for (const mapping of [[-1], [1], [254], [255], [NaN], [1.5]]) {
      const choice = {
        source,
        printer: selected,
        mapping,
        plate: 1,
        bedClear: true,
      }
      expect(confirmationError(choice)).toBe(
        'Associe cada filamento do arquivo a um slot carregado.',
      )
      expect(() => buildArgs(choice)).toThrow(
        'Associe cada filamento do arquivo a um slot carregado.',
      )
    }
  },
)

it('supports the connector AMS HT identity without using its row position', () => {
  const selected = {
    ...printer,
    materials: [{ slot: 'ams:128:0', materialType: 'PLA' }],
  }
  expect(suggestMapping(source, selected)).toEqual([128])
  expect(
    buildArgs({
      source,
      printer: selected,
      mapping: [128],
      plate: 1,
      bedClear: true,
    }).ams_mapping,
  ).toEqual([128])
})
