import { createLogger } from '@open3dfarmmanager/shared'
import { sanitizeUnhandledErrorPath } from './spool-library/legacy-path.ts'

const log = createLogger('farm-server')

/**
 * Any spelling of the legacy mount (one or more leading slashes) may carry a
 * credential token in the path and in the raw error, so it is never logged.
 */
const LEGACY_MOUNT_PATH = /^\/+spoolman(?:\/|$)/

/** Logs unhandled 5xx errors (redacted, path only, no query). Never throws. */
export function logUnhandledError(
  error: unknown,
  event?: { path?: unknown },
): void {
  try {
    const e = error as { statusCode?: unknown; status?: unknown } | null
    const status = e?.statusCode ?? e?.status
    if (typeof status === 'number' && status < 500) return
    const path = sanitizeUnhandledErrorPath(event?.path)
    const details = LEGACY_MOUNT_PATH.test(path)
      ? {
          path: '/spoolman/<redacted>',
          status: typeof status === 'number' ? status : undefined,
        }
      : { path, error }
    log.error('unhandled-error', details)
  } catch {
    // never throw from the error hook
  }
}
