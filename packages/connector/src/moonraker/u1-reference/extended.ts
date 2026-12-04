// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee

const settingId = /^[a-z0-9_-]{1,64}$/
const optionValue = /^[A-Za-z0-9_.:-]{1,64}$/
const inputName = /^[A-Z][A-Z0-9_]{0,63}$/
const printSafe = new Set([
  'web-frontend',
  'firmware-config',
  'remote-screen',
  'ssh',
  'camera-usb',
  'camera-usb-resolution',
  'camera-rtsp',
  'vpn',
  'cloud',
  'object_processing',
  'spoolman_tag_store',
  'klipper-metrics',
])
function object(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new TypeError('Invalid firmware settings')
  return Object.fromEntries(Object.entries(value))
}
const text = (value: unknown) => (typeof value === 'string' ? value : '')

/** Normalize the read-only Firmware Config settings response. No requests or writes. */
export function normalizeU1FirmwareSettings(data: unknown) {
  return Object.entries(object(data)).map(([id, value]) => {
    const group = object(value)
    if (!Array.isArray(group.items))
      throw new TypeError('Invalid firmware settings group')
    return {
      id,
      label: text(group.label) || id,
      items: group.items.map((value: unknown) => {
        const item = object(value)
        const id = text(item.id)
        if (!settingId.test(id)) throw new TypeError('Invalid firmware setting')
        return {
          id,
          label: text(item.label) || id,
          description: text(item.description),
          help_url: text(item.help_url),
          current: item.current == null ? '' : String(item.current),
          hidden: item.hidden === true,
          print_safe: printSafe.has(id),
          options: Object.entries(object(item.options)).map(([value, raw]) => {
            if (!optionValue.test(value))
              throw new TypeError('Invalid firmware option')
            const option = object(raw)
            const rawInputs = option.inputs == null ? [] : option.inputs
            if (!Array.isArray(rawInputs))
              throw new TypeError('Invalid firmware inputs')
            return {
              value,
              label: text(option.label) || value,
              confirm:
                typeof option.confirm === 'string'
                  ? option.confirm
                  : option.confirm
                    ? 'Apply this change?'
                    : '',
              hidden: option.hidden === true,
              inputs: rawInputs.map((raw: unknown) => {
                const input = object(raw)
                const name = text(input.name)
                if (!inputName.test(name))
                  throw new TypeError('Invalid firmware input')
                return {
                  name,
                  label: text(input.label) || name,
                  placeholder: text(input.placeholder),
                  regex: text(input.regex),
                }
              }),
            }
          }),
        }
      }),
    }
  })
}
