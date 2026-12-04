import { describe, expect, it } from 'vitest'
import { PrinterState } from '../../packages/farm-protocol/src/state.ts'
import { SpoolmanSpool } from '../../packages/connector/src/spoolman/read.ts'
import type { ActiveSpoolAssignment } from '../../packages/connector/src/spoolman/active-assignments.ts'
import {
  getSpoolmanMaterials,
  mapSpoolmanMaterial,
} from '../../packages/connector/src/runtime/spoolman-materials.ts'

type Spool = ReturnType<typeof SpoolmanSpool.parse>

const pla = SpoolmanSpool.parse({
  id: 1,
  filament: { id: 1, material: 'PLA', color_hex: 'aabbcc' },
  initial_weight: 1000,
  remaining_weight: 500,
  archived: false,
})

const petg = SpoolmanSpool.parse({
  id: 2,
  filament: { id: 2, material: 'PETG', color_hex: '112233' },
  initial_weight: 1000,
  remaining_weight: 250,
  archived: false,
})

function snapshot(items: Spool[]) {
  return {
    kind: 'observed' as const,
    ageMs: 0,
    inventory: {
      items,
      farmId: 'a',
      serviceId: 'b',
      observedFrom: 0,
      observedThrough: 0,
    },
  }
}

function assignment(slot: string, spoolId: number): ActiveSpoolAssignment {
  return { printerKey: 'printer-a', slot, spoolId }
}

describe('Spoolman material projection boundaries', () => {
  it('projects a spool without filament data as unknown, never as invented values', () => {
    const bare = SpoolmanSpool.parse({
      id: 4,
      filament: {
        id: 4,
        material: null,
        color_hex: null,
        diameter: null,
        density: null,
      },
      archived: false,
    })
    const projected = mapSpoolmanMaterial(bare)
    expect(projected).toEqual({ slot: 'external', active: true })
    expect(Object.keys(projected)).toEqual(['slot', 'active'])
  })

  it('reports a filament number the status contract rejects as unknown', () => {
    const nonfinite = {
      ...pla,
      filament: {
        ...pla.filament,
        diameter: Number.NaN,
        density: Number.POSITIVE_INFINITY,
      },
    }
    const projected = mapSpoolmanMaterial(nonfinite)
    expect('filamentDiameterMm' in projected).toBe(false)
    expect('filamentDensityGramsPerCm3' in projected).toBe(false)
    expect(PrinterState.shape.materials.safeParse([projected]).success).toBe(
      true,
    )

    const outOfRange = {
      ...pla,
      filament: { ...pla.filament, diameter: 0, density: -1 },
    }
    const rejected = mapSpoolmanMaterial(outOfRange)
    expect('filamentDiameterMm' in rejected).toBe(false)
    expect('filamentDensityGramsPerCm3' in rejected).toBe(false)
    expect(PrinterState.shape.materials.safeParse([rejected]).success).toBe(
      true,
    )
  })

  it('projects only the assignments whose spool is in the inventory', async () => {
    expect(
      await getSpoolmanMaterials(async () => null, snapshot([pla, petg]), [
        assignment('ams:0:0', 1),
        assignment('ams:0:1', 99),
        assignment('ams:0:2', 2),
      ]),
    ).toEqual([
      mapSpoolmanMaterial(pla, 'ams:0:0'),
      mapSpoolmanMaterial(petg, 'ams:0:2'),
    ])
    expect(
      await getSpoolmanMaterials(async () => null, snapshot([pla]), [
        assignment('ams:0:0', 99),
      ]),
    ).toBeUndefined()
  })

  it('keeps one material per slot when an assignment repeats a slot', async () => {
    const materials = await getSpoolmanMaterials(
      async () => null,
      snapshot([pla, petg]),
      [assignment('ams:0:0', 1), assignment('ams:0:0', 2)],
    )
    expect(materials).toEqual([mapSpoolmanMaterial(petg, 'ams:0:0')])
    expect(new Set(materials?.map((material) => material.slot)).size).toBe(
      materials?.length,
    )
  })

  it('never projects more materials than the status contract accepts', async () => {
    const assignments = Array.from({ length: 40 }, (_, index) =>
      assignment(`ams:0:${index}`, 1),
    )
    const materials = await getSpoolmanMaterials(
      async () => null,
      snapshot([pla]),
      assignments,
    )
    expect(materials?.length).toBeGreaterThan(0)
    expect(new Set(materials?.map((material) => material.slot)).size).toBe(
      materials?.length,
    )
    expect(PrinterState.shape.materials.safeParse(materials).success).toBe(true)
  })

  it('never selects a spool for an id that is not a positive integer', async () => {
    for (const id of [
      0,
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 2,
    ]) {
      expect(
        await getSpoolmanMaterials(async () => id, snapshot([pla]), [
          assignment('ams:0:0', 1),
        ]),
      ).toEqual([mapSpoolmanMaterial(pla, 'ams:0:0')])
    }
  })

  it('reports no material when the active spool id is not in the inventory', async () => {
    expect(
      await getSpoolmanMaterials(async () => 99, snapshot([pla]), [
        assignment('ams:0:0', 1),
      ]),
    ).toBeUndefined()
  })

  it('reports the Moonraker spool alone and never merges the assignments', async () => {
    expect(
      await getSpoolmanMaterials(async () => 2, snapshot([pla, petg]), [
        assignment('ams:0:0', 1),
      ]),
    ).toEqual([mapSpoolmanMaterial(petg)])
  })

  it('reports no material for an observed snapshot without an inventory', async () => {
    expect(
      await getSpoolmanMaterials(async () => 1, {
        kind: 'observed',
        ageMs: 0,
        inventory: null,
      }),
    ).toBeUndefined()
  })
})
