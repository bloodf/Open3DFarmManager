import { describe, expect, it } from 'vitest'
import { bambuCatalog } from '../../apps/farm/app/utils/compatibility/bambu'
import { klipperCatalog } from '../../apps/farm/app/utils/compatibility/klipper'
import { selectBambuCamera } from '../../packages/connector/src/bambu/camera'

describe('catalog synchronization', () => {
  it('matches Bambu camera model support and simulated AMS telemetry', () => {
    for (const product of bambuCatalog) {
      expect(product.capabilities.materials).toBe('simulated')
      const source = {
        model: product.model,
        host: '127.0.0.1',
        accessCode: 'test',
      }
      if (['H2C', 'H2S', 'P2S'].includes(product.model)) {
        expect(selectBambuCamera(source).kind).toBe('rtsps')
        expect(product.capabilities.camera).toBe('simulated')
      } else {
        expect(() => selectBambuCamera(source)).toThrow(
          'Unsupported Bambu camera model',
        )
        expect(product.capabilities.camera).toBe('unknown')
      }
    }
  })
  it('marks Moonraker file upload and listing as simulated', () => {
    for (const product of klipperCatalog)
      expect(product.capabilities.files).toBe('simulated')
  })
})
