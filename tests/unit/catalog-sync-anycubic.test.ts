import { expect, it } from 'vitest'
import { anycubicCatalog } from '../../apps/farm/app/utils/compatibility/anycubic'

// The Anycubic LAN driver only accepts the model identifier 20024, so the
// base models keep every capability unknown. The Kobra X keeps the KobraLink
// bridge path and reports the capabilities its own tests exercise.
const unknownCapabilities = {
  telemetry: 'unknown',
  files: 'unknown',
  camera: 'unknown',
  materials: 'unknown',
  pause: 'unknown',
  resume: 'unknown',
  cancel: 'unknown',
} as const

it('registra capacidades desconhecidas nos modelos sem driver e simuladas na Kobra X', () => {
  for (const model of anycubicCatalog) {
    if (model.id === 'anycubic-kobra-x') {
      expect(model.capabilities).toEqual({
        telemetry: 'hardware',
        files: 'simulated',
        camera: 'unknown',
        materials: 'simulated',
        pause: 'simulated',
        resume: 'simulated',
        cancel: 'simulated',
      })
      expect(model.limitations.join(' ')).toContain('hardware')
    } else {
      expect(model.capabilities).toEqual(unknownCapabilities)
      expect(model.limitations.join(' ')).toContain('20024')
    }
    expect(model.limitations.length).toBeGreaterThan(0)
    expect(model.firmwareNotes?.[0]?.sources.length).toBeGreaterThan(0)
  }
})
