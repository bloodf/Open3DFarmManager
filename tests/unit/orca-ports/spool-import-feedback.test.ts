import { describe, expect, it } from 'vitest'
import {
  extractApiError,
  validateImportForm,
  type ImportFormState,
} from '../../../apps/farm/app/utils/spool-library-format.ts'

const form: ImportFormState = {
  format: 'json',
  origin: '',
  bearerToken: '',
  jsonText: '',
  csvEntity: 'spools',
  csvText: '',
  source: '',
  dryRun: true,
  onCollision: 'adopt',
  onConflict: 'keep-local',
}

describe('spool import feedback', () => {
  it('keeps the prerequisite and syntax errors specific', () => {
    expect(validateImportForm(form)).toEqual({
      ok: false,
      error: 'Selecione um arquivo JSON ou cole o conteúdo para importar.',
    })
    expect(validateImportForm({ ...form, jsonText: '[' })).toEqual({
      ok: false,
      error: 'O conteúdo JSON informado não é válido. Verifique a sintaxe.',
    })
    expect(validateImportForm({ ...form, jsonText: '[]' })).toEqual({
      ok: false,
      error:
        'O JSON deve ser um objeto com as listas de fornecedores, filamentos ou bobinas.',
    })
  })

  it('keeps a concise failure message and only valid technical details', () => {
    expect(
      extractApiError(
        {
          statusCode: 422,
          data: {
            data: {
              problems: [
                { path: 'spools[0].id', problem: 'obrigatório' },
                { path: 2, problem: 'inválido' },
                null,
              ],
            },
          },
        },
        'Falha',
      ),
    ).toEqual({
      status: 422,
      message: 'Revise os campos informados e tente novamente.',
      problems: [{ path: 'spools[0].id', problem: 'obrigatório' }],
    })
    expect(extractApiError(null, 'Falha')).toEqual({
      message: 'Falha',
      problems: [],
    })
  })
})
