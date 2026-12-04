import { describe, expect, it } from 'vitest'
import { catalogEntry } from '../../../apps/farm/app/utils/compatibility/catalog-models/snapmaker-u1'
import type { FleetModel } from '../../../apps/farm/app/utils/compatibility/fleet-catalog'

// Official Snapmaker sources, repeated here as literals so the expectations
// never depend on the module under test.
const specs = 'https://www.snapmaker.com/snapmaker-u1/specs'
const klipper = 'https://github.com/Snapmaker/u1-klipper'
const moonraker = 'https://github.com/Snapmaker/u1-moonraker'
const moonrakerConfig =
  'https://github.com/Snapmaker/u1-moonraker/blob/ed7b3752a9a938c87ee086f3b7b21a9352a2a0c9/lava/moonraker.conf'
const fluidd = 'https://github.com/Snapmaker/u1-fluidd'

describe('registro de catálogo Snapmaker U1', () => {
  it('mantém a identidade do modelo e as especificações publicadas', () => {
    const entry: FleetModel = catalogEntry
    expect(entry.brand).toBe('Snapmaker')
    expect(entry.model).toBe('U1')
    expect(entry.kind).toBe('fdm')
    expect(entry.specifications).toBe('270 × 270 × 270')
    expect(entry.temperatures).toBe('300 / 100')
  })

  it('mantém o protocolo e os graus de evidência do baseline revisado', () => {
    expect(catalogEntry.protocol).toBe(
      'Klipper firmware; official u1-moonraker config sets Moonraker HTTP/WebSocket 7125 (S1); u1-fluidd exists',
    )
    expect(catalogEntry.grade).toBe('documented')
    expect(catalogEntry.protocolGrade).toBe('spec-derived')
  })

  it('cita apenas fontes oficiais da Snapmaker para o registro', () => {
    expect(catalogEntry.sources).toEqual([
      specs,
      klipper,
      moonraker,
      moonrakerConfig,
      fluidd,
    ])
  })

  it('registra as capacidades documentadas com graus conservadores', () => {
    expect(catalogEntry.capabilities).toEqual([
      { name: 'Klipper firmware', grade: 'documented', sources: [klipper] },
      {
        name: 'Moonraker API on TCP port 7125',
        grade: 'spec-derived',
        sources: [moonraker, moonrakerConfig],
      },
      { name: 'Fluidd web interface', grade: 'documented', sources: [fluidd] },
      { name: 'Four toolheads', grade: 'documented', sources: [specs] },
      {
        name: 'Built-in chamber camera',
        grade: 'documented',
        sources: [specs],
      },
    ])
  })

  it('não afirma qualificação em hardware e exige fonte para cada capacidade', () => {
    expect(catalogEntry.grade).not.toBe('hardware-qualified')
    expect(catalogEntry.protocolGrade).not.toBe('hardware-qualified')
    for (const capability of catalogEntry.capabilities) {
      expect(capability.grade).not.toBe('hardware-qualified')
      expect(capability.sources.length).toBeGreaterThan(0)
    }
  })

  it('preserva a incerteza de conectividade sem inventar porta Ethernet', () => {
    expect(catalogEntry.network).toBe(
      'Wi-Fi 2.4 GHz (802.11 b/g/n); no Ethernet listed',
    )
    expect(catalogEntry.network).toContain('no Ethernet listed')
  })
})
