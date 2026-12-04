// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest'
import type { FarmSpoolObservation } from '../../../apps/farm/app/utils/farm-view.ts'
import {
  inventoryAt,
  summarizeSpoolman,
} from '../../../packages/connector/src/runtime/spool-inventory.ts'
import { parseSpoolmanSpoolInventory } from '../../../packages/connector/src/spoolman/read.ts'
import { parseStatusMessageTolerant } from '../../../packages/farm-protocol/src/channel.ts'
import { renderFarmComponent } from '../../helpers/render-farm-component.ts'

const farmId = '00000000-0000-4000-8000-000000000001'
const firstService = '00000000-0000-4000-8000-000000000002'
const secondService = '00000000-0000-4000-8000-000000000003'

function inventoryObservation(
  appearance: Record<string, unknown>,
  serviceId = firstService,
  initialWeight: number | null = 1000,
): FarmSpoolObservation {
  const wire = JSON.stringify([
    {
      id: 7,
      filament: { id: 1, name: 'PLA', material: 'PLA', ...appearance },
      initial_weight: initialWeight,
      remaining_weight: 400,
      archived: false,
    },
  ])
  const inventory = parseSpoolmanSpoolInventory(
    [{ offset: 0, observedAt: 1000, wire }],
    { farmId, serviceId, limit: 2 },
  )
  const state = summarizeSpoolman({ kind: 'observed', ageMs: 0, inventory })
  if (!state) throw new Error('Inventário ausente')
  const message = parseStatusMessageTolerant(
    JSON.parse(
      JSON.stringify({
        t: 'snapshot',
        seq: 1,
        printers: [],
        inventory: inventoryAt(state, 0, 1000),
      }),
    ),
  )
  if (!message.success) throw message.error
  if (!message.data.inventory) throw new Error('Inventário ausente')
  return {
    agentId: 'connector',
    received: { wall: 1000, mono: 1000 },
    historical: false,
    inventory: message.data.inventory,
  }
}

function renderInventory(items: FarmSpoolObservation[], now = 1001) {
  return renderFarmComponent('../SpoolInventory.vue', {
    items,
    now: { wall: now, mono: now },
    connected: true,
    rows: [],
  })
}

describe('live Spoolman inventory reels', () => {
  it.each([
    ['coaxial', 'conic-gradient(#00ff00 0deg 180deg, #0000ff88 180deg 360deg)'],
    ['longitudinal', 'linear-gradient(135deg, #00ff00, #0000ff88)'],
    [undefined, 'linear-gradient(90deg, #00ff00 0% 50%, #0000ff88 50% 100%)'],
  ])(
    'renders source winding %s and readable colors',
    async (direction, paint) => {
      const html = await renderInventory([
        inventoryObservation({
          multi_color_hexes: '00FF00,0000FF88',
          multi_color_direction: direction,
        }),
      ])
      expect(html).toContain(`--farm-spool-paint:${paint}`)
      expect(html).toContain('#00ff00, #0000ff88</td>')
      expect(html).toContain('/spool-art/n5-fio.webp')
      expect(html).toContain('aria-label="Nível restante: 40')
    },
  )

  it.each(['00FF00,invalid', Array<string>(9).fill('00FF00').join(',')])(
    'preserves legacy color and unknown amount for an invalid palette (%s)',
    async (palette) => {
      const html = await renderInventory([
        inventoryObservation(
          {
            color_hex: '2463EB',
            multi_color_hexes: palette,
            multi_color_direction: ['coaxial'],
          },
          firstService,
          null,
        ),
      ])
      expect(html).toContain('--farm-spool-paint:#2463eb')
      expect(html).toContain('#2463eb</td>')
      expect(html).toContain('aria-label="Nível restante desconhecido"')
      expect(html).toContain('/spool-art/n1-fio.webp')
      expect(html).not.toContain('#00ff00')
    },
  )

  it('keeps missing color neutral and ignores a malformed winding direction', async () => {
    const neutral = await renderInventory([inventoryObservation({})])
    expect(neutral).toContain('data-color="missing"')
    expect(neutral).toContain('--farm-spool-paint:var(--ops-idle)')
    expect(neutral).toContain('Indisponível</td>')
    const multicolor = await renderInventory([
      inventoryObservation({
        multi_color_hexes: '00FF00,0000FF',
        multi_color_direction: 'diagonal',
      }),
    ])
    expect(multicolor).toContain(
      '--farm-spool-paint:linear-gradient(90deg, #00ff00 0% 50%, #0000ff 50% 100%)',
    )
  })

  it('hides stale appearance and scopes the same spool ID to its current source', async () => {
    const first = inventoryObservation({
      multi_color_hexes: '00FF00,0000FF',
      multi_color_direction: 'coaxial',
    })
    const second = inventoryObservation({ color_hex: 'AA3300' }, secondService)
    expect(await renderInventory([first])).toContain('conic-gradient(')

    const stale = await renderInventory([first], 31000)
    expect(stale).toContain('Desatualizado.')
    expect(stale).not.toContain('farm-spool-paint')

    const switched = await renderInventory([second])
    expect(switched).toContain('--farm-spool-paint:#aa3300')
    expect(switched).not.toContain('#00ff00')
  })
})
