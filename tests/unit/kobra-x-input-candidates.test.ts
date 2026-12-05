import { describe, expect, it } from 'vitest'
import {
  kobraXCandidates,
  kobraXInputs,
  kobraXMapping,
} from '../../apps/farm/app/utils/kobra-x-inputs.ts'

const materials = [
  { slot: '-1:0', remainingPercent: 45, materialType: 'PLA' },
  { slot: '-1:1', remainingPercent: 0, colorHex: 'FF0000FF' },
  { slot: '0:2' },
  { slot: '-1:3', remainingPercent: 50 },
  { slot: '0:4', remainingPercent: 50 },
  { slot: '01:1', remainingPercent: 50 },
]

function mappingFor(data: typeof materials, fresh: boolean, selection: string) {
  const candidates = kobraXCandidates(data, fresh)
  const eligible = kobraXInputs(data).filter((input) =>
    candidates.some(
      (candidate) =>
        candidate.id === input.id && candidate.availability === 'usable',
    ),
  )
  return kobraXMapping([selection], 1, eligible)
}

describe('Kobra print setup candidates', () => {
  it('shows supported observed slots with explicit availability and physical IDs', () => {
    expect(
      kobraXCandidates(materials, true).map(({ id, label, availability }) => ({
        id,
        label,
        availability,
      })),
    ).toEqual([
      { id: 0, label: 'Suporte 1', availability: 'usable' },
      { id: 1, label: 'Suporte 2', availability: 'empty' },
      { id: 6, label: 'ACE 3', availability: 'unknown' },
    ])
    expect(kobraXCandidates(undefined, true)).toEqual([])
    expect(
      kobraXCandidates([{ slot: '0:0', remainingPercent: 20 }], true),
    ).toEqual([])
  })

  it('allows only currently usable candidates through the existing mapping', () => {
    expect(mappingFor(materials, true, '0')).toEqual([0])
    expect(mappingFor(materials, true, '1')).toBeUndefined()
    expect(mappingFor(materials, true, '6')).toBeUndefined()
    expect(mappingFor(materials, false, '0')).toBeUndefined()
    const changed = materials.map((item) =>
      item.slot === '0:2' ? { ...item, remainingPercent: 20 } : item,
    )
    expect(mappingFor(changed, true, '6')).toEqual([6])
    expect(
      kobraXCandidates(materials, false).map(
        (candidate) => candidate.availability,
      ),
    ).toEqual(['unknown', 'unknown', 'unknown'])
  })
})
