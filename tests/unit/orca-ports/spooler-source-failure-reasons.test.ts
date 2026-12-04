// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030
import { describe, expect, it } from 'vitest'
import {
  sourceFailureWhy,
  sourceFailing,
  sourceFailureStatus,
  sourceObservationSnapshot,
  sourceReadiness,
  sourceNoAnswer,
  sourceUnread,
  spoolmanUnreachable,
} from '../../../packages/shared/src/orca-spooler/spooler-source-failure-reasons'

describe('Spooler source failure reasons', () => {
  it('classifies refusals before timeout text, and timeout text before DNS errors', () => {
    expect(sourceFailureWhy({ kind: 'refused', message: 'timed out' })).toEqual(
      { kind: 'result', value: 'refused' },
    )
    expect(
      sourceFailureWhy({ kind: 'unknown', message: 'lookup timed out' }),
    ).toEqual({ kind: 'result', value: 'timeout' })
    expect(
      sourceFailureWhy({ kind: 'unknown', message: 'name not found' }),
    ).toEqual({ kind: 'result', value: 'unknown' })
    expect(sourceFailureWhy({ kind: 'other', message: 'broken pipe' })).toEqual(
      { kind: 'result', value: 'other' },
    )
  })
  it('renders distinct errors without endpoint or exception details', () => {
    const address = 'https://user:secret@private-host:8080/path?token=secret'
    expect(spoolmanUnreachable({ kind: 'http', code: 503 }, address)).toEqual({
      kind: 'result',
      value: 'O Spoolman respondeu com um erro (HTTP 503).',
    })
    expect(
      spoolmanUnreachable({ kind: 'bad-address', message: address }, address),
    ).toEqual({ kind: 'result', value: 'O endereço do Spoolman é inválido.' })
    expect(
      spoolmanUnreachable(
        { kind: 'connection', reason: { kind: 'refused', message: address } },
        address,
      ),
    ).toEqual({
      kind: 'result',
      value: 'O Spoolman recusou a conexão. Verifique se ele está em execução.',
    })
    expect(
      spoolmanUnreachable(
        { kind: 'connection', reason: { kind: 'timeout', message: address } },
        address,
      ),
    ).toEqual({
      kind: 'result',
      value: 'O Spoolman demorou demais para responder.',
    })
    expect(
      spoolmanUnreachable(
        { kind: 'connection', reason: { kind: 'unknown', message: address } },
        address,
      ),
    ).toEqual({
      kind: 'result',
      value: 'O endereço do Spoolman não foi encontrado na rede.',
    })
    expect(
      spoolmanUnreachable(
        { kind: 'connection', reason: { kind: 'other', message: address } },
        address,
      ),
    ).toEqual({
      kind: 'result',
      value: 'Não foi possível conectar ao Spoolman.',
    })
    expect(sourceUnread(address, 'ValueError')).toEqual({
      kind: 'result',
      value: { ok: false, error: 'Não foi possível ler a resposta.' },
    })
  })
  it('identifies a known service and safe reason', () => {
    expect(
      sourceNoAnswer({ kind: 'unknown', message: 'secret' }, 'Bambu Cloud'),
    ).toEqual({
      kind: 'result',
      value:
        'Não foi possível conectar a Bambu Cloud: o endereço não foi encontrado.',
    })
    expect(sourceNoAnswer({ kind: 'refused', message: '' }, 'GitHub')).toEqual({
      kind: 'result',
      value: 'Não foi possível conectar a GitHub: a conexão foi recusada.',
    })
    expect(sourceNoAnswer({ kind: 'timeout', message: '' }, 'GitHub')).toEqual({
      kind: 'result',
      value: 'Não foi possível conectar a GitHub: a resposta demorou demais.',
    })
    expect(sourceNoAnswer({ kind: 'other', message: '' }, 'GitHub')).toEqual({
      kind: 'result',
      value: 'Não foi possível conectar a GitHub: sem conexão.',
    })
  })
  it('distinguishes the last good answer from current consecutive failures', () => {
    expect(sourceFailing(1)).toEqual({ kind: 'result', value: false })
    expect(sourceFailing(2)).toEqual({ kind: 'result', value: true })
    expect(sourceFailureStatus(1, false)).toEqual({
      kind: 'result',
      value: { failures: 1, failing: false, hasLastGood: false },
    })
    expect(sourceFailureStatus(1, true)).toEqual({
      kind: 'result',
      value: { failures: 1, failing: false, hasLastGood: true },
    })
    expect(sourceFailureStatus(2, false)).toEqual({
      kind: 'result',
      value: { failures: 2, failing: true, hasLastGood: false },
    })
    expect(sourceFailureStatus(2, true)).toEqual({
      kind: 'result',
      value: { failures: 2, failing: true, hasLastGood: true },
    })
    expect(sourceFailureStatus(0, true)).toEqual({
      kind: 'result',
      value: { failures: 0, failing: false, hasLastGood: true },
    })
  })
  it('selects the cleaned saved key independently of snapshot ordering', () => {
    const first = { key: 'http://spoolman/', failures: 1, hasLastGood: true }
    const second = { key: 'bambu', failures: 2, hasLastGood: false }
    expect(
      sourceObservationSnapshot({
        source: 'spoolman',
        spoolmanUrl: ' http://spoolman/// ',
        observations: [first, second],
      }),
    ).toEqual({
      kind: 'result',
      value: { observed: true, failures: 1, failing: false, hasLastGood: true },
    })
    expect(
      sourceObservationSnapshot({
        source: 'spoolman',
        spoolmanUrl: ' http://spoolman/// ',
        observations: [second, first],
      }),
    ).toEqual({
      kind: 'result',
      value: { observed: true, failures: 1, failing: false, hasLastGood: true },
    })
    expect(
      sourceObservationSnapshot({
        source: 'bambu',
        spoolmanUrl: 'http://spoolman',
        observations: [first, second],
      }),
    ).toEqual({
      kind: 'result',
      value: { observed: true, failures: 2, failing: true, hasLastGood: false },
    })
    expect(
      sourceObservationSnapshot({
        source: 'invalid',
        spoolmanUrl: 'missing',
        observations: [first],
      }),
    ).toEqual({
      kind: 'result',
      value: {
        observed: false,
        failures: 0,
        failing: false,
        hasLastGood: false,
      },
    })
    expect(
      sourceObservationSnapshot({
        source: 'spoolman',
        spoolmanUrl: 'bambu',
        observations: [second],
      }),
    ).toEqual({
      kind: 'result',
      value: { observed: true, failures: 2, failing: true, hasLastGood: false },
    })
    expect(
      sourceObservationSnapshot({
        source: 'bambu',
        spoolmanUrl: '',
        observations: [
          second,
          { key: ' bambu/ ', failures: 0, hasLastGood: true },
        ],
      }),
    ).toEqual({ kind: 'refused', reason: 'malformed' })
    expect(
      sourceObservationSnapshot({
        source: 'bambu',
        spoolmanUrl: '',
        observations: Array.from({ length: 257 }, (_, i) => ({
          key: String(i),
          failures: 0,
          hasLastGood: false,
        })),
      }),
    ).toEqual({ kind: 'refused', reason: 'bounds' })
  })
  it('classifies readiness from the saved source, authentication and observations', () => {
    const input = {
      source: 'spoolman',
      spoolmanUrl: ' http://host/ ',
      bambuAuthenticated: false,
      observations: [],
    }
    expect(sourceReadiness({ ...input, spoolmanUrl: ' / ' })).toEqual({
      kind: 'result',
      value: { source: 'spoolman', status: 'missing', signin: false },
    })
    expect(sourceReadiness(input)).toEqual({
      kind: 'result',
      value: { source: 'spoolman', status: 'unknown', signin: false },
    })
    expect(
      sourceReadiness({
        ...input,
        observations: [{ key: 'http://host', failures: 1, hasLastGood: false }],
      }),
    ).toEqual({
      kind: 'result',
      value: { source: 'spoolman', status: 'unknown', signin: false },
    })
    expect(
      sourceReadiness({
        ...input,
        observations: [{ key: 'http://host', failures: 1, hasLastGood: true }],
      }),
    ).toEqual({
      kind: 'result',
      value: { source: 'spoolman', status: 'ok', signin: false },
    })
    expect(
      sourceReadiness({
        ...input,
        observations: [{ key: 'http://host', failures: 2, hasLastGood: false }],
      }),
    ).toEqual({
      kind: 'result',
      value: { source: 'spoolman', status: 'missing', signin: false },
    })
    expect(
      sourceReadiness({
        ...input,
        observations: [{ key: 'http://host', failures: 2, hasLastGood: true }],
      }),
    ).toEqual({
      kind: 'result',
      value: { source: 'spoolman', status: 'unreachable', signin: false },
    })
    expect(
      sourceReadiness({
        ...input,
        source: 'bambu',
        observations: [{ key: 'bambu', failures: 0, hasLastGood: true }],
      }),
    ).toEqual({
      kind: 'result',
      value: { source: 'bambu', status: 'missing', signin: true },
    })
    expect(
      sourceReadiness({
        ...input,
        source: 'bambu',
        bambuAuthenticated: true,
        observations: [{ key: 'bambu', failures: 0, hasLastGood: true }],
      }),
    ).toEqual({
      kind: 'result',
      value: { source: 'bambu', status: 'ok', signin: false },
    })
  })
  it('refuses malformed and oversized input', () => {
    expect(sourceFailing(-1)).toEqual({ kind: 'refused', reason: 'malformed' })
    expect(sourceUnread('', '')).toEqual({
      kind: 'refused',
      reason: 'malformed',
    })
    expect(
      sourceNoAnswer({ kind: 'other', message: 'x'.repeat(4097) }, 'GitHub'),
    ).toEqual({ kind: 'refused', reason: 'bounds' })
    expect(
      spoolmanUnreachable({ kind: 'http', code: 503 }, 'x'.repeat(4097)),
    ).toEqual({ kind: 'refused', reason: 'bounds' })
  })
})
