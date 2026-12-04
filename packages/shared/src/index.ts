import manifest from '../../../package.json' with { type: 'json' }

export function flagEnabled(value: unknown): boolean {
  return value === true || value === 'true' || value === '1' || value === 1
}

export const projectVersion = manifest.version

export { createLogger, redact } from './log.ts'
export type { Logger, LogLevel } from './log.ts'

export { checkCompatibility } from './print-file/compatibility.ts'

export {
  checkOrganizerParams,
  OrganizerParamsError,
  ORGANIZER_MAX_COPIES,
} from './orca-organizer/organizer-params.ts'
export type { OrganizerParams } from './orca-organizer/organizer-params.ts'
export {
  cylinder_mesh,
  triangle_normal,
} from './orca-embedder/embedder-cylinder.ts'
export type {
  CylinderMesh,
  CylinderTriangle,
  CylinderVertex,
} from './orca-embedder/embedder-cylinder.ts'
export { vented_box_mesh } from './orca-embedder/embedder-vented-box.ts'
export type {
  VentedBoxMesh,
  VentedBoxTriangle,
  VentedBoxVertex,
} from './orca-embedder/embedder-vented-box.ts'
export {
  checkPause,
  pauseText,
  pauseItems,
  pauses,
} from './orca-embedder/embedder-pauses.ts'
export type { PausePocket, PauseItem } from './orca-embedder/embedder-pauses.ts'
export {
  from_3mf,
  to_3mf,
  from_config,
  to_config,
} from './orca-embedder/embedder-transforms.ts'
