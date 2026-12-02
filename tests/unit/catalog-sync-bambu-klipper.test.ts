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
      } else {
        expect(() => selectBambuCamera(source)).toThrow(
          'Unsupported Bambu camera model',
        )
      }
      // The camera transport exists in the Connector, but no product exposes
      // it as a capability yet.
      expect(product.capabilities.camera).toBe('unknown')
    }
  })
  it('keeps Moonraker files unknown because no Moonraker file target exists', () => {
    for (const product of klipperCatalog) {
      expect(product.capabilities.files).toBe('unknown')
      // Materials follow the configured Spoolman mirror.
      expect(product.capabilities.materials).toBe('simulated')
    }
  })
})
