import manifest from '../../../package.json' with { type: 'json' }

export function flagEnabled(value: unknown): boolean {
  return value === true || value === 'true' || value === '1' || value === 1
}

export const projectVersion = manifest.version

export { createLogger, redact } from './log.ts'
export type { Logger, LogLevel } from './log.ts'

export { checkCompatibility } from './print-file/compatibility.ts'

export {
  cylinder_mesh,
  triangle_normal,
} from './orca-embedder/embedder-cylinder.ts'
export type {
  CylinderMesh,
  CylinderTriangle,
  CylinderVertex,
} from './orca-embedder/embedder-cylinder.ts'
