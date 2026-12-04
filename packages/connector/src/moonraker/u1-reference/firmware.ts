// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee
// u1.py detect_firmware and extended.py probe. No requests or mutations.
import { z } from 'zod'
import { record } from './toolheads.ts'

const Status = z.record(z.string(), z.unknown())
export function detectSnapmakerU1Firmware(
  printerInfo: unknown,
  extendedStatus?: unknown,
) {
  const info = record(printerInfo)
  const extended = Status.safeParse(extendedStatus)
  let version =
    typeof info.software_version === 'string' ? info.software_version : ''
  if (!version && extended.success && typeof extended.data.Version === 'string')
    version = extended.data.Version
  return {
    kind:
      version.toLowerCase().includes('paxx12') || extended.success
        ? 'extended'
        : 'stock',
    version,
  }
}

/** A failed transport must remain inconclusive so a later read can discover the API. */
export function probeSnapmakerU1Firmware(response: {
  status: number | null
  contentType?: string
  body?: string
}) {
  if (response.status === null || response.status >= 500)
    return { status: null, conclusive: false }
  if (response.status >= 400 || !response.contentType?.includes('json'))
    return { status: null, conclusive: true }
  try {
    const parsed = Status.safeParse(JSON.parse(response.body ?? ''))
    return parsed.success
      ? { status: parsed.data, conclusive: true }
      : { status: null, conclusive: false }
  } catch {
    return { status: null, conclusive: false }
  }
}

const Text = z.string().catch('')
const Input = z.object({
  name: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/),
  label: Text,
  placeholder: Text,
  regex: Text,
})
const Option = z.object({
  label: Text,
  hidden: z.unknown().optional(),
  inputs: z.array(Input).nullish(),
})
const Item = z.object({
  id: z.string().regex(/^[a-z0-9_-]{1,64}$/),
  label: Text,
  description: Text,
  help_url: Text,
  current: z.union([z.string(), z.number().finite(), z.boolean()]).nullish(),
  hidden: z.unknown().optional(),
  options: z.record(z.string().regex(/^[A-Za-z0-9_.:-]{1,64}$/), Option),
})
const Settings = z.record(
  z.string(),
  z.object({ label: Text, items: z.array(Item) }),
)

/** Display metadata only. Deliberately omits action/print-safety qualification. */
export function normalizeSnapmakerU1FirmwareSettings(value: unknown) {
  const parsed = Settings.parse(value)
  return Object.entries(parsed).map(([id, group]) => ({
    id,
    label: group.label || id,
    items: group.items.map((item) => ({
      id: item.id,
      label: item.label || item.id,
      description: item.description,
      help_url: item.help_url,
      current: item.current == null ? '' : String(item.current),
      hidden: item.hidden === true,
      options: Object.entries(item.options).map(([value, option]) => ({
        value,
        label: option.label || value,
        hidden: option.hidden === true,
        inputs: (option.inputs ?? []).map((input) => ({
          ...input,
          label: input.label || input.name,
        })),
      })),
    })),
  }))
}
