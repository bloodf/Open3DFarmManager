import { describe, expect, it } from 'vitest'
import { sectionLinks } from '../../../apps/farm/app/utils/orca-settings-page/sections'

describe('settings section navigation', () => {
  it('keeps section order and labels for navigation', () => {
    expect(
      sectionLinks([
        { id: 'conta', label: 'Conta' },
        { id: 'rede', label: ' Rede ' },
      ]),
    ).toEqual([
      { id: 'conta', label: 'Conta' },
      { id: 'rede', label: 'Rede' },
    ])
  })

  it('omits empty and duplicate targets', () => {
    expect(
      sectionLinks([
        { id: '', label: 'Sem destino' },
        { id: 'vazio', label: '  ' },
        { id: 'conta', label: 'Conta' },
        { id: 'conta', label: 'Outra conta' },
      ]),
    ).toEqual([{ id: 'conta', label: 'Conta' }])
    expect(sectionLinks([])).toEqual([])
  })
})
