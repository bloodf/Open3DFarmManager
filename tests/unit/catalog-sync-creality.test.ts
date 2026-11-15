import { describe, expect, it } from 'vitest'
import { crealityCatalog } from '../../apps/farm/app/utils/compatibility/creality'

describe('sincronização do catálogo Creality', () => {
  it('identifica capacidades simuladas e mantém a limitação de hardware', () => {
    for (const product of crealityCatalog) {
      expect(product.capabilities).toMatchObject({
        telemetry: 'simulated',
        camera: 'simulated',
        pause: 'simulated',
        resume: 'simulated',
        cancel: 'simulated',
        materials: 'unknown',
      })
      expect(
        product.limitations.some((note) =>
          note.includes('não comprovado em hardware'),
        ),
      ).toBe(true)
      expect(
        product.firmwareNotes.every(
          (note) => note.firmware !== 'Desconhecido' && note.sources.length > 0,
        ),
      ).toBe(true)
    }
  })
})
