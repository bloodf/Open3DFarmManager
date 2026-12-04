import { expect, it } from 'vitest'
import { discoveryPrefill } from '../../apps/farm/app/utils/printer-discovery-view.ts'

it('prefills each discovered vendor', () => {
  expect(
    discoveryPrefill({ vendor: 'bambu', host: '1.2.3.4', serial: 'abc' }),
  ).toEqual({ family: 'bambu-lan', ip: '1.2.3.4', serial: 'abc', label: '' })
  expect(
    discoveryPrefill({ vendor: 'moonraker', host: '1.2.3.4', port: 7125 }),
  ).toEqual({
    family: 'klipper-moonraker',
    origin: 'http://1.2.3.4:7125',
    label: '',
  })
  expect(
    discoveryPrefill({ vendor: 'creality', host: '1.2.3.4', name: 'K1' }),
  ).toEqual({ family: 'creality-native', host: '1.2.3.4', label: 'K1' })
  expect(
    discoveryPrefill({
      vendor: 'anycubic',
      host: '1.2.3.4',
      port: 1234,
      model: 'Kobra',
      serial: 'xyz',
    }),
  ).toEqual({
    family: 'anycubic-lan',
    host: '1.2.3.4',
    port: 1234,
    modelId: 'Kobra',
    deviceId: 'xyz',
    label: '',
  })
})
