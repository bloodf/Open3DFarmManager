import { describe, expect, it } from 'vitest'
import {
  fitText,
  fmtGrams,
  plateReviewNotice,
  slotLabel,
  type PlateCheck,
} from '../../../packages/shared/src/orca-spooler/spooler-plate-review-notice'

const base: PlateCheck = {
  slot: {
    preset: 'PLA @printer',
    vendor: 'Acme',
    material: 'PLA',
    colour: 'azul',
  },
  slots: [1],
  need: 100,
  pool: 1,
  matches: 1,
  status: 'short',
  ams: true,
  ids: [42],
  have: 80,
  worst: 80,
  padded: 110,
  margin: 10,
}

describe('plate review notices', () => {
  it('formats a short check and preserves source and spool identity', () => {
    expect(plateReviewNotice({ source: 'Spoolman', results: [base] })).toEqual({
      kind: 'notice',
      severity: 'warning',
      source: 'Spoolman',
      text: 'Spooler: Filamento insuficiente carregado no AMS. slot 1 (PLA azul) precisa de 100,0 g, mas o carretel tem 80,0 g.',
      records: [
        {
          status: 'short',
          slots: [1],
          spoolIds: [42],
          label: 'slot 1 (PLA azul)',
          text: 'slot 1 (PLA azul) precisa de 100,0 g, mas o carretel tem 80,0 g.',
        },
      ],
    })
  })
  it('keeps unknown separate from insufficient when both occur', () => {
    const unknown: PlateCheck = {
      ...base,
      slots: [2],
      status: 'unknown',
      matches: 0,
      ids: [],
    }
    const result = plateReviewNotice({
      source: 'Spoolman',
      results: [base, unknown],
    })
    expect(result.kind).toBe('notice')
    if (result.kind !== 'notice') throw new Error('expected notice')
    expect(result.records[1]).toEqual({
      status: 'unknown',
      slots: [2],
      spoolIds: [],
      label: 'slot 2 (PLA azul)',
      text: 'Nenhum carretel encontrado para slot 2 (PLA azul); a quantidade não foi verificada.',
    })
  })
  it('distinguishes uncertain, margin and sufficient checks', () => {
    const mixed: PlateCheck = {
      ...base,
      status: 'mixed',
      matches: 2,
      ids: [7, 8],
      have: 120,
      worst: 90,
    }
    const barely: PlateCheck = {
      ...base,
      status: 'barely',
      have: 105,
      worst: 105,
    }
    const ok: PlateCheck = { ...base, status: 'ok', have: 120, worst: 120 }
    expect(plateReviewNotice({ source: 'S', results: [mixed] })).toMatchObject({
      kind: 'notice',
      severity: 'warning',
      records: [
        {
          status: 'mixed',
          spoolIds: [7, 8],
          text: 'slot 1 (PLA azul) precisa de 100,0 g; entre 2 carretéis correspondentes, o mais cheio tem 120,0 g e o mais vazio tem 90,0 g. Confira qual está carregado.',
        },
      ],
    })
    expect(plateReviewNotice({ source: 'S', results: [barely] })).toMatchObject(
      {
        kind: 'notice',
        severity: 'warning',
        records: [
          {
            status: 'barely',
            text: 'slot 1 (PLA azul) precisa de 100,0 g (110,0 g com margem de 10%) e o carretel tem 105,0 g.',
          },
        ],
      },
    )
    expect(plateReviewNotice({ source: 'S', results: [ok] })).toMatchObject({
      kind: 'notice',
      severity: 'info',
      records: [
        {
          status: 'ok',
          text: 'slot 1 (PLA azul) precisa de 100,0 g; o carretel tem 120,0 g.',
        },
      ],
    })
  })
  it('labels additional risks in priority order', () => {
    const mixed: PlateCheck = {
      ...base,
      slots: [2],
      status: 'mixed',
      matches: 2,
      ids: [7, 8],
      have: 120,
      worst: 90,
    }
    const barely: PlateCheck = {
      ...base,
      slots: [3],
      status: 'barely',
      have: 105,
      worst: 105,
    }
    expect(
      plateReviewNotice({ source: 'S', results: [barely, mixed, base] }),
    ).toMatchObject({
      kind: 'notice',
      severity: 'warning',
      text: 'Spooler: Filamento insuficiente carregado no AMS. slot 1 (PLA azul) precisa de 100,0 g, mas o carretel tem 80,0 g. Confira também: slot 2 (PLA azul) precisa de 100,0 g; entre 2 carretéis correspondentes, o mais cheio tem 120,0 g e o mais vazio tem 90,0 g. Confira qual está carregado. Também há quantidade apenas suficiente: slot 3 (PLA azul) precisa de 100,0 g (110,0 g com margem de 10%) e o carretel tem 105,0 g.',
    })
    expect(
      plateReviewNotice({ source: 'S', results: [barely, mixed] }),
    ).toMatchObject({
      text: 'Spooler: Pode haver filamento insuficiente carregado no AMS. slot 2 (PLA azul) precisa de 100,0 g; entre 2 carretéis correspondentes, o mais cheio tem 120,0 g e o mais vazio tem 90,0 g. Confira qual está carregado. Também há quantidade apenas suficiente: slot 3 (PLA azul) precisa de 100,0 g (110,0 g com margem de 10%) e o carretel tem 105,0 g.',
    })
  })
  it('accepts the upstream check result and nullable swap location', () => {
    expect(
      plateReviewNotice({
        source: 'Spoolman',
        results: [
          {
            slot: {
              n: 1,
              grams: 100,
              ams: false,
              preset: 'PLA @printer',
              vendor: 'Acme',
              material: 'PLA',
              colour: 'azul',
            },
            slots: [1],
            need: 100,
            margin: 10,
            pool: 1,
            matches: 1,
            status: 'short',
            ams: false,
            ids: [42],
            have: 80,
            worst: 80,
            padded: 110,
            name: 'PLA',
            cost: null,
            total: 1000,
            spool_colour: null,
            dry: null,
            swap: {
              id: 73,
              remaining_weight: 200,
              location: null,
              filament: { name: 'PLA', vendor: { name: 'Acme' } },
            },
          },
        ],
      }),
    ).toMatchObject({
      kind: 'notice',
      severity: 'warning',
      text: 'Spooler: Filamento insuficiente carregado. slot 1 (PLA) precisa de 100,0 g, mas o carretel tem 80,0 g. Troque pelo carretel Acme PLA, com 200,0 g.',
      records: [{ status: 'short', spoolIds: [42] }],
    })
  })
  it('formats rounding, labels and sentence limits', () => {
    expect(fmtGrams(296.15)).toBe('296,2 g')
    expect(fmtGrams(1000)).toBe('1,00 kg')
    expect(slotLabel({ ...base, slots: [1, 2, 3], name: 'PETG' })).toBe(
      'slots 1, 2 e 3 (PETG)',
    )
    expect(fitText('Primeiro. Segundo.', 8)).toBe('Primeir…')
    expect(fitText('Um. Dois. Três.', 40)).toBe('Um. Dois. Três.')
  })
  it('refuses malformed, inconsistent and oversized inputs', () => {
    expect(plateReviewNotice({ source: '', results: [base] })).toEqual({
      kind: 'refused',
      reason: 'invalid-input',
    })
    expect(
      plateReviewNotice({ source: 'S', results: [{ ...base, ids: [] }] }),
    ).toEqual({ kind: 'refused', reason: 'invalid-input' })
    expect(
      plateReviewNotice({ source: 'S', results: Array(101).fill(base) }),
    ).toEqual({ kind: 'refused', reason: 'limit' })
    expect(plateReviewNotice({ source: 'S', results: [], limit: 0 })).toEqual({
      kind: 'refused',
      reason: 'limit',
    })
    expect(plateReviewNotice({ source: 'S', results: [] })).toEqual({
      kind: 'empty',
      source: 'S',
      records: [],
    })
  })
})
