// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee
import { describe, expect, it } from 'vitest'
import {
  checkRequirements,
  extendedFirmware,
  printerAgents,
  spooler,
  spoolman,
} from '../../../packages/shared/src/orca-u1/u1-requirements.ts'

describe('U1 requirements', () => {
  it('reports agent observation without declaring it missing', () => {
    expect(printerAgents(true)).toEqual({
      id: 'printer_agents',
      status: 'ok',
      details: {},
    })
    expect(printerAgents(false)).toEqual({
      id: 'printer_agents',
      status: 'unknown',
      details: {},
    })
    expect(printerAgents(null)).toEqual({
      id: 'printer_agents',
      status: 'unknown',
      details: {},
    })
  })

  it('reports known firmware and omits empty or unknown versions', () => {
    expect(extendedFirmware({ kind: 'extended', version: '1.2' })).toEqual({
      id: 'extended_firmware',
      status: 'ok',
      details: { version: '1.2' },
    })
    expect(extendedFirmware({ kind: 'stock', version: '0' })).toEqual({
      id: 'extended_firmware',
      status: 'missing',
      details: { version: '0' },
    })
    expect(extendedFirmware({ kind: 'stock', version: '' })).toEqual({
      id: 'extended_firmware',
      status: 'missing',
      details: {},
    })
    expect(extendedFirmware({ kind: 'other', version: '1' })).toEqual({
      id: 'extended_firmware',
      status: 'unknown',
      details: {},
    })
    expect(extendedFirmware(null)).toEqual({
      id: 'extended_firmware',
      status: 'unknown',
      details: {},
    })
  })

  it('prefers a configured URL and distinguishes printer, missing and untried links', () => {
    expect(spoolman('http://example', 'none')).toEqual({
      id: 'spoolman',
      status: 'ok',
      details: { url: 'http://example', via: 'direct' },
    })
    expect(spoolman('', 'moonraker')).toEqual({
      id: 'spoolman',
      status: 'ok',
      details: { via: 'printer' },
    })
    expect(spoolman(null, 'none')).toEqual({
      id: 'spoolman',
      status: 'missing',
      details: {},
    })
    expect(spoolman('', 'direct')).toEqual({
      id: 'spoolman',
      status: 'unknown',
      details: {},
    })
    expect(spoolman('', '')).toEqual({
      id: 'spoolman',
      status: 'unknown',
      details: {},
    })
    expect(spoolman('', 'invalid')).toEqual({
      id: 'spoolman',
      status: 'unknown',
      details: {},
    })
  })

  it('reports spooler installation independently of its URL', () => {
    expect(spooler({ installed: true, url: '' })).toEqual({
      id: 'spooler',
      status: 'ok',
      details: {},
    })
    expect(spooler({ installed: false, url: 'http://example' })).toEqual({
      id: 'spooler',
      status: 'missing',
      details: { url: 'http://example' },
    })
    expect(spooler(null)).toEqual({
      id: 'spooler',
      status: 'missing',
      details: {},
    })
  })

  it('returns all four requirements in upstream order with the default spooler state', () => {
    expect(
      checkRequirements(
        true,
        { kind: 'extended', version: '2' },
        '',
        'moonraker',
      ),
    ).toEqual([
      { id: 'printer_agents', status: 'ok', details: {} },
      { id: 'extended_firmware', status: 'ok', details: { version: '2' } },
      { id: 'spoolman', status: 'ok', details: { via: 'printer' } },
      { id: 'spooler', status: 'missing', details: {} },
    ])
  })
})
