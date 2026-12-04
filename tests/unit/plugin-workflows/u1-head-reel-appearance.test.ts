// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee:ui/src/core/spool-level.ts
// HeadCard/headColours linked-spool precedence, adapted to existing farm inputs.
import { describe, expect, it, vi } from 'vitest'
import { renderFarmComponent } from '../../helpers/render-farm-component.ts'
import { u1MaterialViews } from '../../../apps/farm/app/utils/orca-u1-materials/view.ts'
import { ActiveSpool } from '../../../packages/farm-protocol/src/status.ts'
import { SpoolSummary } from '../../../packages/farm-protocol/src/inventory.ts'
import { readActiveSpoolAssignments } from '../../../apps/farm/app/utils/slot-spools.ts'

const component = '../printer-detail/PrinterDetailMaterials.vue'
const materials = [
  { slot: 'T0', materialType: 'PLA', colorHex: 'FF4400FF', active: true },
]

describe('U1 head reel appearance at the current public boundary', () => {
  it('reads assignments using both farm and printer identity, never the last viewed scope', () => {
    const stored = new Map([
      ['openfarm.active-spool.farm-a.printer-a', '{"T0":7}'],
      ['openfarm.active-spool.farm-b.printer-a', '{"T0":8}'],
      ['openfarm.active-spool.farm-a.printer-b', '{"T1":9}'],
    ])
    vi.stubGlobal('window', {
      localStorage: { getItem: (key: string) => stored.get(key) ?? null },
    })
    try {
      expect(readActiveSpoolAssignments('farm-a', 'printer-a')).toEqual({
        T0: 7,
      })
      expect(readActiveSpoolAssignments('farm-b', 'printer-a')).toEqual({
        T0: 8,
      })
      expect(readActiveSpoolAssignments('farm-a', 'printer-b')).toEqual({
        T1: 9,
      })
      expect(readActiveSpoolAssignments('farm-b', 'printer-b')).toEqual({})
    } finally {
      vi.unstubAllGlobals()
    }
  })
  it('uses linked spool paint even with verified weights, preserving slot and RFID', async () => {
    const html = await renderFarmComponent(component, {
      model: 'Snapmaker U1',
      materials: [{ ...materials[0], rfid: { tag: 'TAG-0', sku: 'SKU-0' } }],
      bindings: { T0: { remainingGrams: 250, initialGrams: 1000 } },
      activeSpools: [{ slot: 'T0', spoolId: 7, colorHex: '00aa55' }],
    })
    expect(html).toContain('--farm-spool-paint:#00aa55')
    expect(html).not.toContain('#FF4400')
    expect(html).toContain('aria-valuenow="25"')
    expect(html).toContain('Bobina vinculada')
    expect(html).toContain('RFID: TAG-0')
    expect(html).toContain('SKU: SKU-0')
    expect(html).not.toContain('<button')
  })

  it.each(['FF4400', 'FF4400FF'])(
    'keeps supported legacy RGB and RGBA paint %s',
    (colorHex) => {
      expect(u1MaterialViews([{ slot: 'T0', colorHex }])?.[0]?.color).toBe(
        '#FF4400',
      )
    },
  )

  it.each(['FF4400junk', 'FF4400F', '#FF4400', 'red', ''])(
    'shows unknown for malformed paint %s',
    async (colorHex) => {
      const html = await renderFarmComponent(component, {
        model: 'U1',
        materials: [{ slot: 'T0', materialType: 'PLA', colorHex }],
      })
      expect(html).toContain('Cor não informada')
      expect(html).toContain('data-color="missing"')
      expect(html).not.toContain('--farm-spool-paint:#FF4400')
    },
  )

  it('falls back to reported printer paint only when linked paint is missing', () => {
    expect(
      u1MaterialViews(materials, undefined, [{ slot: 'T0', spoolId: 7 }])?.[0]
        ?.color,
    ).toBe('#FF4400')
    expect(
      u1MaterialViews(materials, undefined, [
        { slot: 'T0', spoolId: 7, colorHex: 'invalid' },
      ])?.[0]?.color,
    ).toBeNull()
    expect(u1MaterialViews([{ slot: 'T0' }])?.[0]?.color).toBeNull()
  })

  it('renders supported linked-only slots and never confuses another slot', async () => {
    const html = await renderFarmComponent(component, {
      model: 'U1',
      activeSpools: [
        { slot: 'T1', spoolId: 8, material: 'PETG', colorHex: '112233' },
      ],
    })
    expect(html).toContain('--farm-spool-paint:#112233')
    expect(html).toContain('PETG')
    expect(
      u1MaterialViews(materials, undefined, [
        { slot: 'T1', colorHex: '112233' },
      ])?.map(({ key, color }) => ({ key, color })),
    ).toEqual([
      { key: 'T0', color: '#FF4400' },
      { key: 'T1', color: '#112233' },
    ])
  })

  it('does not retain previous farm/printer props or bindings between renders', async () => {
    const first = await renderFarmComponent(component, {
      model: 'U1',
      materials,
      activeSpools: [{ slot: 'T0', spoolId: 7, colorHex: '00aa55' }],
      bindings: { T0: { remainingGrams: 250, initialGrams: 1000 } },
    })
    expect(first).toContain('--farm-spool-paint:#00aa55')
    const switched = await renderFarmComponent(component, {
      model: 'U1',
      materials: [{ slot: 'T0', materialType: 'ABS' }],
      activeSpools: [],
      bindings: {},
    })
    expect(switched).toContain('ABS')
    expect(switched).toContain('Cor não informada')
    expect(switched).toContain('Quantidade desconhecida')
    expect(switched).toContain('Nenhuma bobina vinculada')
    expect(switched).not.toContain('#00aa55')
    expect(switched).not.toContain('aria-valuenow="25"')
  })

  it('keeps historical linked-only slots stale without revealing paint or identity', async () => {
    const html = await renderFarmComponent(component, {
      model: 'U1',
      historical: true,
      activeSpools: [
        { slot: 'T0', spoolId: 7, material: 'SECRET-PLA', colorHex: '00aa55' },
      ],
    })
    expect(html).toContain(
      'Materiais indisponíveis: os dados estão desatualizados.',
    )
    expect(html).not.toContain('SECRET-PLA')
    expect(html).not.toContain('00aa55')
    expect(html).not.toContain('farm-spool')
  })

  it('documents the existing strict payload boundary without inventing multicolor fields', () => {
    expect(
      ActiveSpool.safeParse({ slot: 'T0', colorHex: '112233' }).success,
    ).toBe(true)
    expect(
      ActiveSpool.safeParse({
        slot: 'T0',
        colors: ['112233', '445566'],
        direction: 'coaxial',
      }).success,
    ).toBe(false)
    const summary = {
      name: null,
      material: null,
      colorHex: null,
      remainingGrams: null,
      location: null,
      archived: false,
    }
    expect(SpoolSummary.safeParse(summary).success).toBe(true)
    expect(
      SpoolSummary.safeParse({
        ...summary,
        multi_color_hexes: '112233,445566',
        multi_color_direction: 'longitudinal',
      }).success,
    ).toBe(false)
  })
})
