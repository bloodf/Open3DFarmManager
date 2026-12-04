import { describe, expect, it } from 'vitest'
import {
  firmwareView,
  type FirmwareStatus,
} from '../../apps/farm/app/utils/farm-firmware-view'
import { printerIdentityView } from '../../apps/farm/app/utils/printer-identity-view'

const unknown = {
  current: 'não identificado',
  latest: undefined,
  updateAvailable: false,
  components: [],
}

describe('firmware view boundaries', () => {
  it('keeps missing and blank observations unidentified', () => {
    expect(firmwareView()).toStrictEqual(unknown)
    expect(firmwareView({}, null)).toStrictEqual(unknown)
    expect(
      firmwareView({ current: '  ', latest: '\t', components: [] }, ' \n '),
    ).toStrictEqual(unknown)
  })

  it('prefers the firmware report and falls back only to observed identity', () => {
    expect(firmwareView({ current: ' 2.0 ' }, '1.0').current).toBe('2.0')
    expect(firmwareView({ current: ' ' }, ' 1.0 ').current).toBe('1.0')
  })

  it('never promotes a latest or component version to the current one', () => {
    const components = [{ name: 'mcu', current: '0.9', latest: '1.0' }]
    expect(firmwareView({ latest: ' 2.0 ', components })).toStrictEqual({
      current: 'não identificado',
      latest: '2.0',
      updateAvailable: false,
      components,
    })
  })

  it('claims an update only from an explicit boolean report', () => {
    expect(
      firmwareView({ current: '1.0', latest: '2.0' }).updateAvailable,
    ).toBe(false)
    for (const value of ['true', 1, null]) {
      const report = { updateAvailable: value } as unknown as FirmwareStatus
      expect(firmwareView(report).updateAvailable).toBe(false)
    }
    expect(firmwareView({ updateAvailable: true })).toStrictEqual({
      ...unknown,
      updateAvailable: true,
    })
  })

  // Moonraker aggregates updateAvailable over every component, while the
  // top-level latest is Klipper's alone.
  it('does not offer the running version as the available update', () => {
    const report: FirmwareStatus = {
      current: 'v0.12.0',
      latest: ' v0.12.0 ',
      updateAvailable: true,
      components: [
        { name: 'klipper', current: 'v0.12.0', latest: 'v0.12.0' },
        { name: 'moonraker', current: 'v0.8.0', latest: 'v0.9.0' },
      ],
    }
    const original = structuredClone(report)

    expect(firmwareView(report)).toStrictEqual({
      current: 'v0.12.0',
      latest: undefined,
      updateAvailable: true,
      components: original.components,
    })
    expect(report).toStrictEqual(original)
  })

  it('keeps a matching latest when no update is claimed', () => {
    expect(
      firmwareView({ current: '1.0', latest: '1.0', updateAvailable: false })
        .latest,
    ).toBe('1.0')
  })
})

describe('firmware observations and catalog qualification', () => {
  it('gives a vendor-only identity no firmware or catalog evidence', () => {
    for (const vendor of ['Bambu Lab', 'Anycubic', 'Creality', 'Klipper']) {
      const identity = { vendor }
      expect(firmwareView(undefined, undefined)).toStrictEqual(unknown)
      expect(printerIdentityView(identity)).toStrictEqual({
        model: 'não identificado',
        firmware: 'não identificado',
        compatibility: null,
      })
    }
  })

  it('does not identify a product from a firmware string', () => {
    const identity = { vendor: 'Bambu Lab', firmware: 'P2S 01.02' }
    expect(firmwareView(undefined, identity.firmware).current).toBe('P2S 01.02')
    expect(printerIdentityView(identity).compatibility).toBeNull()
  })

  it('does not raise catalog support labels from observed firmware', () => {
    const identity = { vendor: 'Bambu Lab', model: 'P2S' }
    const without = printerIdentityView(identity).compatibility
    const observed = printerIdentityView({ ...identity, firmware: '99.0' })

    expect(without).not.toBeNull()
    expect(observed.compatibility).toStrictEqual(without)
  })
})
