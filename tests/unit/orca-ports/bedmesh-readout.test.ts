// SPDX-License-Identifier: AGPL-3.0-or-later
// Ported from bloodf/orca-ui-foundation@f665bded26366b1ca5b23906f5d4b7ba83570723
import { describe, expect, it } from 'vitest'
import { renderFarmComponent } from '../../helpers/render-farm-component.ts'

const component = '../printer-detail/BedMeshPanel.vue'
const mesh = (rows: number[][]) => ({
  profile: null,
  min: [0, 0],
  max: [1, 1],
  rows,
})

describe('bed mesh readout', () => {
  it('keeps zero and measured values in millimeters', async () => {
    const html = await renderFarmComponent(component, {
      availability: {},
      mesh: mesh([
        [0, -0.125],
        [0.375, 0],
      ]),
    })
    expect(html).toContain('Mínimo: -0,125 mm')
    expect(html).toContain('Máximo: 0,375 mm')
    expect(html).toContain('Variação: 0,500 mm')
    const flat = await renderFarmComponent(component, {
      availability: {},
      mesh: mesh([
        [0, 0],
        [0, 0],
      ]),
    })
    expect(flat).toContain('Mínimo: 0,000 mm')
    expect(flat).toContain('Variação: 0,000 mm')
  })

  it('shows accessible unknown values without units when measurements are unavailable', async () => {
    for (const value of [undefined, mesh([]), mesh([[NaN, Infinity]])]) {
      const html = await renderFarmComponent(component, {
        availability: {},
        mesh: value,
      })
      expect(html.match(/aria-label="Não informado">—<\/span>/g)).toHaveLength(
        3,
      )
      expect(html).not.toContain('0,000 mm')
      expect(html).not.toContain('<canvas')
    }
  })
})
