// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030, plugin/spooler/plate_check.py.

import { z } from 'zod'

const identity = z.union([
  z.string().min(1).max(128),
  z.number().int().nonnegative().safe(),
])
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const time = Date.parse(`${value}T00:00:00Z`)
    return (
      Number.isFinite(time) &&
      new Date(time).toISOString().slice(0, 10) === value
    )
  })
const schema = z
  .object({
    today: date,
    spool: z.object({
      id: identity,
      material: z.string().max(128).nullable(),
      dried: z.string().max(256).nullable(),
    }),
    thresholds: z.record(
      z.string().min(1).max(128),
      z.number().int().min(0).max(36500),
    ),
    configuredSlots: z.array(identity.nullable()).max(10000).nullable(),
    liveTrays: z.array(identity.nullable()).max(10000).nullable(),
    slot: z.object({
      preset: z.string().max(256),
      material: z.string().max(128),
      colour: z.string().max(128),
    }),
    name: z.string().max(256).nullable(),
    slots: z.array(z.number().int().positive().max(10000)).min(1).max(100),
  })
  .refine((value) => Object.keys(value.thresholds).length <= 1000)

export type PlateDryInput = z.input<typeof schema>
export type PlateDryResult =
  | { kind: 'refused'; reason: 'invalid-input' }
  | {
      kind: 'ok'
      loaded: 'loaded' | 'not-loaded' | 'unknown'
      dryness: 'unknown' | 'reminder' | 'within-limit' | 'no-reminder'
      days: number | null
      message: string | null
    }

const norm = (value: string) => value.toLowerCase().replace(/[^a-z0-9+]/g, '')

/** Observe supplied records only. Null slot collections mean that source was unavailable. */
export function plateDryReadiness(input: unknown): PlateDryResult {
  const parsed = schema.safeParse(input)
  if (!parsed.success) return { kind: 'refused', reason: 'invalid-input' }
  const value = parsed.data
  const id = String(value.spool.id)
  const loaded =
    (value.configuredSlots ?? []).some(
      (item) => Boolean(item) && String(item) === id,
    ) ||
    (value.liveTrays ?? []).some((item) => item !== null && String(item) === id)
      ? 'loaded'
      : value.configuredSlots === null || value.liveTrays === null
        ? 'unknown'
        : 'not-loaded'
  const material = norm(value.spool.material ?? '')
  let best = ''
  let limit = 0
  for (const [key, days] of Object.entries(value.thresholds)) {
    const normalized = norm(key)
    if (
      normalized &&
      material.startsWith(normalized) &&
      normalized.length > best.length
    ) {
      best = normalized
      limit = days
    }
  }
  let dried: string | null = null
  if (value.spool.dried !== null) {
    try {
      const raw: unknown = JSON.parse(value.spool.dried)
      if (typeof raw === 'string') {
        const result = date.safeParse(raw.slice(0, 10))
        if (result.success) dried = result.data
      }
    } catch {
      /* Invalid or missing history is unknown. */
    }
  }
  const days =
    dried === null
      ? null
      : (Date.parse(`${value.today}T00:00:00Z`) -
          Date.parse(`${dried}T00:00:00Z`)) /
        86400000
  const dryness =
    days === null
      ? 'unknown'
      : limit <= 0
        ? 'no-reminder'
        : days > limit
          ? 'reminder'
          : 'within-limit'
  let message: string | null = null
  if (limit > 0 && (days === null || days > limit)) {
    const name =
      value.name ||
      [
        value.slot.preset.split('@')[0]?.trim() || value.slot.material,
        value.slot.colour,
      ]
        .filter(Boolean)
        .join(' ')
    const numbers = value.slots.map(String)
    const joined =
      numbers.length === 1
        ? numbers[0]
        : `${numbers.slice(0, -1).join(', ')} and ${numbers[numbers.length - 1]}`
    const which = `${numbers.length === 1 ? 'slot' : 'slots'} ${joined}`
    message =
      days === null
        ? `${name} (${which}) has no drying date.`
        : `${name} (${which}) was last dried ${days} ${days === 1 ? 'day' : 'days'} ago.`
  }
  return { kind: 'ok', loaded, dryness, days, message }
}
