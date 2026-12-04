// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee

function record(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {}
}

function text(value: unknown): string {
  if (value === null || value === undefined) return ''
  const result = String(value).trim()
  return ['', 'NONE', '0'].includes(result.toUpperCase()) ? '' : result
}

function colour(value: unknown): string | null {
  const match = /^#?([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(
    String(value ?? '').trim(),
  )
  return match ? `#${match[1]!.toUpperCase()}` : null
}

function rgb(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value))
    return `#${(Math.trunc(value) & 0xffffff).toString(16).padStart(6, '0').toUpperCase()}`
  if (typeof value === 'string' && /^[+-]?\d+$/.test(value.trim()))
    return rgb(Number(value))
  return colour(value)
}

export function u1ReferenceToolheads(status: Record<string, unknown>) {
  const task = record(status.print_task_config)
  const detect = record(status.filament_detect)
  const info = Array.isArray(detect.info) ? detect.info : []
  const feed = {
    ...record(status['filament_feed left']),
    ...record(status['filament_feed right']),
  }
  const at = (key: string, index: number): unknown =>
    Array.isArray(task[key]) ? task[key][index] : undefined
  return [0, 1, 2, 3].map((index) => {
    const type = String(at('filament_type', index) || '')
    const empty = !type || type.toUpperCase() === 'NONE'
    const exist = at('filament_exist', index)
    const multi = record(at('filament_color_multi', index))
    const colors = Array.isArray(multi.colors)
      ? multi.colors.map(colour).filter((c): c is string => c !== null)
      : []
    const count =
      typeof multi.nums === 'number' &&
      Number.isInteger(multi.nums) &&
      multi.nums > 0
        ? multi.nums
        : colors.length
    const tag = record(info[index])
    const uid = Array.isArray(tag.CARD_UID)
      ? tag.CARD_UID.filter(
          (b): b is number => typeof b === 'number' && Number.isInteger(b),
        )
          .map((b) => (b & 255).toString(16).padStart(2, '0').toUpperCase())
          .join('')
      : text(tag.CARD_UID)
    const tagUid = /^0+$/.test(uid) ? '' : uid
    const tagType = text(tag.MAIN_TYPE)
    const parsedCount = Number(tag.COLOR_NUMS || 1)
    const tagCount = Number.isFinite(parsedCount)
      ? Math.max(1, Math.min(Math.trunc(parsedCount), 5))
      : 1
    const channel = record(feed[`extruder${index}`])
    const extruder = record(
      status[index === 0 ? 'extruder' : `extruder${index}`],
    )
    return {
      index,
      type: empty ? '' : type,
      vendor: String(at('filament_vendor', index) || '').replaceAll('NONE', ''),
      subType: String(at('filament_sub_type', index) || '').replaceAll(
        'NONE',
        '',
      ),
      colour: colour(at('filament_color_rgba', index)),
      colours: colors.slice(0, count),
      official: Boolean(at('filament_official', index)),
      loaded: (exist == null || Boolean(exist)) && !empty,
      unnamed: Boolean(exist) && empty,
      nozzle: String(extruder.nozzle_volume_type || '')
        .trim()
        .toLowerCase()
        .replace(/\s+/g, '_'),
      picked: extruder.state === 'ACTIVATE',
      pressureAdvance:
        typeof extruder.pressure_advance === 'number' &&
        Number.isFinite(extruder.pressure_advance)
          ? Math.round(extruder.pressure_advance * 10000) / 10000
          : null,
      feed: {
        state: channel.channel_state ?? '',
        detected: channel.filament_detected ?? null,
        error: channel.channel_error ?? '',
      },
      rfid:
        !tagType && !tagUid
          ? null
          : {
              vendor: text(tag.VENDOR),
              manufacturer: text(tag.MANUFACTURER),
              type: tagType,
              subType: text(tag.SUB_TYPE),
              colour: rgb(tag.RGB_1),
              colours: Array.from({ length: tagCount }, (_, i) =>
                rgb(tag[`RGB_${i + 1}`]),
              ).filter((c): c is string => c !== null),
              hotendMin: tag.HOTEND_MIN_TEMP || null,
              hotendMax: tag.HOTEND_MAX_TEMP || null,
              bedTemp: tag.BED_TEMP || null,
              diameter: tag.DIAMETER || null,
              weight: tag.WEIGHT || null,
              sku: text(tag.SKU),
              uid: tagUid,
              official: Boolean(tag.OFFICIAL),
            },
    }
  })
}

export function detectU1Firmware(
  printerInfo: unknown,
  extendedStatus?: unknown,
) {
  const info = record(printerInfo)
  const extended =
    typeof extendedStatus === 'object' &&
    extendedStatus !== null &&
    !Array.isArray(extendedStatus)
  const version = String(
    info.software_version ||
      (extended ? record(extendedStatus).Version : '') ||
      '',
  )
  return {
    kind:
      extended || version.toLowerCase().includes('paxx12')
        ? 'extended'
        : 'stock',
    version,
  } as const
}
