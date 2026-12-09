/**
 * Integration API v1.2 optional job-start mapping and bed-empty safety validation.
 * Pure helper wired into `POST /api/integrations/v1/printers/{id}/jobs` while
 * preserving 100% v1.1 backward compatibility when these fields are omitted.
 */

export const INTEGRATION_JOB_MAPPING_KEYS = [
  'amsMapping',
  'toolheadMap',
  'bedEmptyConfirmed',
] as const

export const BED_NOT_CONFIRMED_EMPTY = 'BED_NOT_CONFIRMED_EMPTY'

export const AMS_MAPPING_MIN_LENGTH = 1
export const AMS_MAPPING_MAX_LENGTH = 16
export const AMS_SLOT_MIN = -1
export const AMS_SLOT_MAX = 15

export const TOOLHEAD_MIN = 0
export const TOOLHEAD_MAX = 7
const TOOLHEAD_SLOT_KEY_PATTERN = /^(?:[0-9]|1[0-5])$/

export interface IntegrationJobMapping {
  amsMapping?: number[]
  toolheadMap?: Record<string, number>
  bedEmptyConfirmed?: true
}

export interface IntegrationJobMappingError {
  status: 400
  code: string
  pointer: string
  detail: string
}

export type IntegrationJobMappingResult =
  | { ok: true; mapping: IntegrationJobMapping }
  | { ok: false; error: IntegrationJobMappingError }

function invalid(
  code: string,
  pointer: string,
  detail = code,
): IntegrationJobMappingResult {
  return {
    ok: false,
    error: {
      status: 400,
      code,
      pointer,
      detail,
    },
  }
}

export function validateIntegrationJobMapping(
  body: unknown,
): IntegrationJobMappingResult {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return invalid('INVALID_JOB_MAPPING_BODY', '')
  }

  const input = body as Record<string, unknown>
  const mapping: IntegrationJobMapping = {}

  if ('amsMapping' in input && input.amsMapping !== undefined) {
    const raw = input.amsMapping
    if (
      !Array.isArray(raw) ||
      raw.length < AMS_MAPPING_MIN_LENGTH ||
      raw.length > AMS_MAPPING_MAX_LENGTH
    ) {
      return invalid('INVALID_AMS_MAPPING', '/amsMapping')
    }
    const normalized: number[] = []
    for (let index = 0; index < raw.length; index++) {
      const slot = raw[index]
      if (
        typeof slot !== 'number' ||
        !Number.isInteger(slot) ||
        slot < AMS_SLOT_MIN ||
        slot > AMS_SLOT_MAX
      ) {
        return invalid('INVALID_AMS_MAPPING', `/amsMapping/${index}`)
      }
      normalized.push(slot)
    }
    mapping.amsMapping = normalized
  }

  if ('toolheadMap' in input && input.toolheadMap !== undefined) {
    const raw = input.toolheadMap
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return invalid('INVALID_TOOLHEAD_MAP', '/toolheadMap')
    }
    const entries = Object.entries(raw as Record<string, unknown>)
    const validated: Array<[string, number]> = []
    for (const [slotKey, toolhead] of entries) {
      if (!TOOLHEAD_SLOT_KEY_PATTERN.test(slotKey)) {
        return invalid('INVALID_TOOLHEAD_MAP', `/toolheadMap/${slotKey}`)
      }
      if (
        typeof toolhead !== 'number' ||
        !Number.isInteger(toolhead) ||
        toolhead < TOOLHEAD_MIN ||
        toolhead > TOOLHEAD_MAX
      ) {
        return invalid('INVALID_TOOLHEAD_MAP', `/toolheadMap/${slotKey}`)
      }
      validated.push([slotKey, toolhead])
    }
    validated.sort(([a], [b]) => Number(a) - Number(b))
    const normalized: Record<string, number> = {}
    for (const [slotKey, toolhead] of validated) {
      normalized[slotKey] = toolhead
    }
    mapping.toolheadMap = normalized
  }

  if ('bedEmptyConfirmed' in input && input.bedEmptyConfirmed !== undefined) {
    const raw = input.bedEmptyConfirmed
    if (typeof raw !== 'boolean') {
      return invalid('INVALID_BED_EMPTY_CONFIRMED', '/bedEmptyConfirmed')
    }
    if (raw === false) {
      return invalid(
        BED_NOT_CONFIRMED_EMPTY,
        '/bedEmptyConfirmed',
        BED_NOT_CONFIRMED_EMPTY,
      )
    }
    mapping.bedEmptyConfirmed = true
  }

  return { ok: true, mapping }
}
