import { describe, expect, it } from 'vitest'
import { alertAnnouncementRole } from '../../../apps/farm/app/utils/orca-printer-alerts/presentation.ts'
import { deriveAlerts } from '../../../apps/farm/app/utils/farm-alerts.ts'

describe('printer alert presentation', () => {
  it('announces empty and non-error states politely', () => {
    const empty = deriveAlerts(null, { wall: 0, mono: 0 })
    expect(empty.announcement).toBe('Nenhum alerta ativo no momento.')
    expect(alertAnnouncementRole(empty.alerts)).toBe('status')
  })

  it('announces a Connector error assertively while preserving its identity and reason', () => {
    const summary = deriveAlerts(
      { rows: [], connectorStorage: { connector1: 'degraded' } },
      { wall: 0, mono: 0 },
    )
    expect(alertAnnouncementRole(summary.alerts)).toBe('alert')
    expect(summary.alerts[0]?.id).toBe('connector:connector1:storage-degraded')
    expect(summary.alerts[0]?.message).toBe(
      'Armazenamento do Connector degradado; novos registros não são gravados e comandos são recusados.',
    )
    expect(summary.announcement).toBe(
      '1 alerta ativo: 1 armazenamento do Connector degradado.',
    )
  })
})
