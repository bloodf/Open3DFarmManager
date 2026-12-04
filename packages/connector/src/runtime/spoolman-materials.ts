import {
  boundPrinterString,
  PrinterState,
} from '@open3dfarmmanager/farm-protocol'
import type { SpoolmanSnapshot } from './spoolman-provider.ts'
import type { ActiveSpoolAssignment } from '../spoolman/active-assignments.ts'
import { spoolmanRemainingPercent } from '../spoolman/read.ts'

type Spool = NonNullable<SpoolmanSnapshot['inventory']>['items'][number]
type Material = NonNullable<PrinterState['materials']>[number]

/** The material entries the status contract accepts for one printer. */
const Materials = PrinterState.shape.materials

/**
 * A filament number the status contract accepts. Any other number is unknown
 * here: an unusable number must not reach the status layer.
 */
function filamentNumber(value: number | null | undefined) {
  return value !== null &&
    value !== undefined &&
    Number.isFinite(value) &&
    value > 0
    ? value
    : undefined
}

/**
 * Keep the material entries the status contract accepts. The Connector
 * rejects an observation whose materials break the contract, and that takes
 * the printer status down with it, not just the materials.
 */
function withinMaterialContract(materials: Material[]) {
  if (Materials.safeParse(materials).success) return materials
  const accepted: Material[] = []
  for (const material of materials) {
    if (!Materials.safeParse([...accepted, material]).success) continue
    accepted.push(material)
  }
  return accepted
}

// Spoolman spool fields: https://github.com/Donkie/Spoolman/blob/master/docs/api.md
export function mapSpoolmanMaterial(spool: Spool, slot = 'external') {
  const material = spool.filament.material
    ? boundPrinterString(spool.filament.material, 64)
    : undefined
  const color = spool.filament.color_hex?.toUpperCase()
  const remainingPercent = spoolmanRemainingPercent(spool)
  const diameter = filamentNumber(spool.filament.diameter)
  const density = filamentNumber(spool.filament.density)
  return {
    slot,
    active: true,
    ...(material ? { materialType: material } : {}),
    ...(diameter !== undefined ? { filamentDiameterMm: diameter } : {}),
    ...(density !== undefined ? { filamentDensityGramsPerCm3: density } : {}),
    ...(color ? { colorHex: color.length === 6 ? `${color}FF` : color } : {}),
    ...(remainingPercent !== undefined ? { remainingPercent } : {}),
  }
}

// Moonraker's server.spoolman.get_spool_id returns the printer's active spool.
// https://moonraker.readthedocs.io/en/latest/external_api/spoolman/
// When Moonraker has no active spool, fall back to manual per-tool assignments.
export async function getSpoolmanMaterials(
  getSpoolId: () => Promise<number | null>,
  snapshot: SpoolmanSnapshot,
  assignments: readonly ActiveSpoolAssignment[] = [],
) {
  if (snapshot.kind !== 'observed' || !snapshot.inventory) return undefined
  const id = await getSpoolId()
  if (id !== null && Number.isSafeInteger(id) && id > 0) {
    const spool = snapshot.inventory.items.find((item) => item.id === id)
    return spool ? [mapSpoolmanMaterial(spool)] : undefined
  }
  if (!assignments.length) return undefined
  // A slot holds one spool. A repeated slot keeps its last assignment, as the
  // assignment store does.
  const bySlot = new Map(
    assignments.map((assignment) => [assignment.slot, assignment]),
  )
  const materials = []
  for (const assignment of bySlot.values()) {
    const spool = snapshot.inventory.items.find(
      (item) => item.id === assignment.spoolId,
    )
    if (spool) materials.push(mapSpoolmanMaterial(spool, assignment.slot))
  }
  if (!materials.length) return undefined
  const accepted = withinMaterialContract(materials)
  return accepted.length ? accepted : undefined
}
