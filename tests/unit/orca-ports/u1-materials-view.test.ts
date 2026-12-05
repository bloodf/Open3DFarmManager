// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee
// Synthetic cases adapted from ui/tests/unit/spool-level.test.ts.
import { describe, expect, it } from 'vitest'
import { renderFarmComponent } from '../../helpers/render-farm-component.ts'
import { farmSlotViews } from '../../../apps/farm/app/utils/slot-spools.ts'
import { u1MaterialViews } from '../../../apps/farm/app/utils/orca-u1-materials/view.ts'

describe('U1 source spool level parity through the farm view', () => {
  it('shows a known zero, clamps an overfilled spool, and leaves missing weights unknown', () => {
    const materials = [{ slot: 'T1', materialType: 'PLA' }]
    const view = (remainingGrams: number | null, initialGrams: number | null) =>
      farmSlotViews(materials, { T1: { remainingGrams, initialGrams } })?.[0]
        ?.level

    expect(view(250, 1000)).toEqual({
      kind: 'known',
      fraction: 0.25,
      source: 'spoolman',
    })
    expect(view(1200, 1000)).toEqual({
      kind: 'known',
      fraction: 1,
      source: 'spoolman',
    })
    expect(view(0, 1000)).toEqual({
      kind: 'known',
      fraction: 0,
      source: 'spoolman',
    })
    expect(view(250, null)).toEqual({ kind: 'unknown' })
    expect(view(null, 1000)).toEqual({ kind: 'unknown' })
    expect(view(250, 0)).toEqual({ kind: 'unknown' })
  })
})

describe('U1 materials detail', () => {
  it('distinguishes an unlinked spool, zero remaining, RFID unknown and stale data', async () => {
    const materials = [
      { slot: 'T0', active: true },
      { slot: 'T1', materialType: 'PLA', rfid: { tag: 'TAG-1' } },
    ]
    const html = await renderFarmComponent(
      '../printer-detail/PrinterDetailMaterials.vue',
      {
        model: 'Snapmaker U1',
        materials,
        activeSpools: [{ slot: 'T1', spoolId: 1, remainingPercent: 0 }],
      },
    )
    expect(html).toContain('Nenhuma bobina vinculada')
    expect(html).toContain('Bobina vinculada')
    expect(html).toContain('RFID desconhecido')
    expect(html).toContain('RFID: TAG-1')
    expect(html).toContain('aria-valuenow="0"')
    const stale = await renderFarmComponent(
      '../printer-detail/PrinterDetailMaterials.vue',
      {
        model: 'Snapmaker U1',
        materials,
        historical: true,
      },
    )
    expect(stale).toContain(
      'Materiais indisponíveis: os dados estão desatualizados.',
    )
    expect(stale).not.toContain('TAG-1')
  })

  it('shows the feeder inlet note only for a reported true', async () => {
    const materials = [
      { slot: 'T0', active: true, filamentInlet: true },
      { slot: 'T1', active: false, filamentInlet: false },
      { slot: 'T2', active: false },
      { slot: 'T3', active: false },
    ]
    expect(
      u1MaterialViews(materials)?.map((tray) => tray.filamentInlet),
    ).toEqual([true, false, false, false])
    const html = await renderFarmComponent(
      '../printer-detail/PrinterDetailMaterials.vue',
      { model: 'Snapmaker U1', materials },
    )
    expect(html.match(/Filamento na entrada da bandeja/g)).toHaveLength(1)
    const none = await renderFarmComponent(
      '../printer-detail/PrinterDetailMaterials.vue',
      {
        model: 'Snapmaker U1',
        materials: [{ slot: 'T0', filamentInlet: false }, { slot: 'T1' }],
      },
    )
    expect(none).not.toContain('Filamento na entrada da bandeja')
    const generic = await renderFarmComponent(
      '../printer-detail/PrinterDetailMaterials.vue',
      { model: 'Generic', materials: [{ slot: 'T0', filamentInlet: true }] },
    )
    expect(generic).not.toContain('Filamento na entrada da bandeja')
  })

  it('preserves the generic printer view', async () => {
    const html = await renderFarmComponent(
      '../printer-detail/PrinterDetailMaterials.vue',
      {
        model: 'Generic',
        materials: [{ slot: 'T0', materialType: 'PLA' }],
      },
    )
    expect(html).toContain('PLA')
    expect(html).not.toContain('RFID desconhecido')
  })
})
