import { describe, expect, it } from 'vitest'
import { crealityCatalog } from '../../apps/farm/app/utils/compatibility/creality'

describe('sincronização do catálogo Creality', () => {
  it('identifica capacidades simuladas e mantém a limitação de hardware', () => {
    for (const product of crealityCatalog) {
      expect(product.capabilities).toMatchObject({
        telemetry: 'simulated',
        camera: 'unknown',
        pause: 'simulated',
        resume: 'simulated',
        cancel: 'simulated',
      })
      // O driver recusa os comandos de filamento, então materiais ficam não
      // suportados em vez de desconhecidos.
      expect(product.capabilities.materials).toBe('unsupported')
      // O fabricante documenta a transferência do Ender-3 V3 Mega.
      expect(product.capabilities.files).toBe(
        product.model === 'Ender-3 V3 Mega' ? 'documented' : 'simulated',
      )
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
