import { describe, expect, it } from 'vitest'
import { errorCopy } from '../../../apps/farm/app/components/errors/error-copy.ts'

describe('error screen recovery copy', () => {
  it('explains a missing page and a way out', () => {
    expect(errorCopy(404)).toEqual({
      kind: 'not-found',
      code: 404,
      title: 'Página não encontrada',
      description:
        'O endereço não existe ou foi movido. Confira o link ou volte para uma página conhecida.',
    })
  })

  it('distinguishes authorization failures', () => {
    expect(errorCopy(401)).toEqual({
      kind: 'forbidden',
      code: 401,
      title: 'Acesso não permitido',
      description:
        'Esta conta não tem permissão para ver esta página, ou a sessão expirou. Entre com outra conta ou peça acesso a quem administra a farm.',
    })
    expect(errorCopy(403).code).toBe(403)
  })

  it('uses fixed server copy and bounds unknown status codes', () => {
    const expected = {
      kind: 'server',
      code: 500,
      title: 'Algo deu errado',
      description:
        'Não foi possível exibir esta página. Tente novamente; se continuar, volte ao início e avise quem administra a farm.',
    }
    expect(errorCopy(undefined)).toEqual(expected)
    expect(errorCopy(600)).toEqual(expected)
    expect(errorCopy(503)).toEqual({ ...expected, code: 503 })
  })
})
