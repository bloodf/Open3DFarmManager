// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest'
import {
  libraryReplayPrinters,
  libraryReplaySource,
  sendWithoutSession,
  type LibraryReplayAssignment,
} from '../../apps/farm/app/utils/library-replay'
import type { LibraryVersion } from '../../apps/farm/app/utils/library-view'
import {
  disabledReason,
  groupPrinters,
  sameReplaySource,
  type ReplaySource,
} from '../../apps/farm/app/utils/replay-view'

const AGENT = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const row = (
  printerKey: string,
  extra: Partial<LibraryReplayAssignment> = {},
): LibraryReplayAssignment => ({
  assignmentId: `${printerKey}-id`,
  agentId: AGENT,
  printerKey,
  status: 'active',
  connectorStatus: 'approved',
  ...extra,
})
const source: ReplaySource = {
  sha256: 'a'.repeat(64),
  name: 'vaso.gcode',
  kind: 'gcode',
  plateCount: 1,
  storageLocation: 'server',
  agentId: null,
  metadata: { tools: [{ nozzleDiameter: 0.4, filamentType: 'PLA' }] },
}

describe('libraryReplayPrinters', () => {
  it('lists active printers of approved Connectors with their profile', () => {
    const printers = libraryReplayPrinters(
      [
        row('voron', { displayName: 'Voron da bancada' }),
        row('antiga', { status: 'revoked' }),
        row('pendente', { connectorStatus: 'pending' }),
      ],
      [
        {
          assignmentId: 'voron-id',
          effective: {
            values: { model: 'Voron 2.4', nozzleDiameterMm: 0.4 },
            compatibleModels: ['Voron 2.4'],
          },
        },
      ],
    )
    expect(printers).toEqual([
      {
        key: 'voron',
        label: 'Voron da bancada',
        agentId: AGENT,
        model: 'Voron 2.4',
        compatibleModels: ['Voron 2.4'],
        nozzleDiameters: [0.4],
        connectorOnline: true,
        live: false,
        materials: [],
      },
    ])
  })

  it('keeps a printer without profile and never makes it pickable', () => {
    const printers = libraryReplayPrinters([row('ender')], [])
    expect(printers[0]).toMatchObject({
      label: 'ender',
      model: '',
      nozzleDiameters: [],
    })
    expect(disabledReason(source, printers[0]!)).toBe(
      'Não há conexão direta segura com o Connector. Nenhum comando pode ser enviado.',
    )
    const groups = groupPrinters(source, printers)
    expect([...groups.ok, ...groups.warn]).toEqual([])
    expect(groups.blocked).toHaveLength(1)
  })
})

describe('sendWithoutSession', () => {
  it('reports that nothing was sent', async () => {
    await expect(sendWithoutSession()).resolves.toEqual({
      outcome: 'not-sent',
    })
  })
})

it('uses the library item and version identities independently of the hash', () => {
  const version: LibraryVersion = {
    id: 'version-1',
    itemId: 'item-1',
    versionNumber: 1,
    sha256: 'b'.repeat(64),
    sizeBytes: 1,
    storageLocation: 'server',
    agentId: null,
    originalName: 'file.gcode',
    kind: 'gcode',
    plateCount: 1,
    metadata: {},
    hasThumbnail: false,
    notes: '',
    createdAt: 1,
    deletedAt: null,
    purgedAt: null,
  }
  expect(libraryReplaySource(version)).toMatchObject({
    itemId: 'item-1',
    versionId: 'version-1',
    sha256: 'b'.repeat(64),
  })
  expect(
    libraryReplaySource({ ...version, id: 'version-2', itemId: 'item-2' }),
  ).toMatchObject({
    itemId: 'item-2',
    versionId: 'version-2',
    sha256: 'b'.repeat(64),
  })
})

it('detects a changed selected item or version even when the file hash is unchanged', () => {
  const original = { ...source, itemId: 'item-1', versionId: 'version-1' }
  const captured = {
    itemId: original.itemId,
    versionId: original.versionId,
    sha256: original.sha256,
  }
  expect(sameReplaySource(original, captured)).toBe(true)
  expect(sameReplaySource({ ...original, itemId: 'item-2' }, captured)).toBe(
    false,
  )
  expect(
    sameReplaySource({ ...original, versionId: 'version-2' }, captured),
  ).toBe(false)
})
