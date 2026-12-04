import { describe, expect, it } from 'vitest'
import { assignmentFieldErrors } from '../../../apps/farm/app/utils/orca-register-assignment/feedback.ts'

describe('registration assignment feedback', () => {
  it('reports each missing requirement', () => {
    expect(
      assignmentFieldErrors({ agentId: '', printerKey: '', confirmed: false }),
    ).toEqual({
      agentId: 'Selecione um Connector aprovado.',
      printerKey: 'Informe uma chave de 1 a 128 unidades UTF-16.',
      confirmed: 'Confirme a configuração local neste Connector.',
    })
  })

  it('preserves exact keys and counts UTF-16 units', () => {
    for (const printerKey of [' ', ' Á ', 'a'.repeat(128), '😀'.repeat(64)]) {
      expect(
        assignmentFieldErrors({
          agentId: 'connector',
          printerKey,
          confirmed: true,
        }),
      ).toEqual({
        agentId: '',
        printerKey: '',
        confirmed: '',
      })
    }
    expect(
      assignmentFieldErrors({
        agentId: 'connector',
        printerKey: '😀'.repeat(65),
        confirmed: true,
      }).printerKey,
    ).toBe('Informe uma chave de 1 a 128 unidades UTF-16.')
  })
})
