import { expect, it } from 'vitest'
import { anycubicCatalog } from '../../apps/farm/app/utils/compatibility/anycubic'

it('registra capacidades simuladas e limites de hardware para cada modelo', () => {
  for (const model of anycubicCatalog) {
    expect(model.capabilities).toEqual({
      telemetry: 'simulated',
      files: 'simulated',
      camera: 'simulated',
      materials: 'unknown',
      pause: 'simulated',
      resume: 'simulated',
      cancel: 'simulated',
    })
    expect(model.limitations.join(' ')).toContain('hardware')
    expect(model.firmwareNotes?.[0]?.sources.length).toBeGreaterThan(0)
  }
})
