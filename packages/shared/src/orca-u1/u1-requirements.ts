// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee

export type U1Requirement = Readonly<{
  id: 'printer_agents' | 'extended_firmware' | 'spoolman' | 'spooler'
  status: 'ok' | 'missing' | 'unknown'
  details: Readonly<{
    version?: string
    url?: string
    via?: 'direct' | 'printer'
  }>
}>

export type U1Firmware = Readonly<{
  kind?: string | null
  version?: string | null
}>
export type U1SpoolerState = Readonly<{
  installed?: boolean | null
  url?: string | null
}>

export function printerAgents(on: boolean | null | undefined): U1Requirement {
  return { id: 'printer_agents', status: on ? 'ok' : 'unknown', details: {} }
}

export function extendedFirmware(
  firmware: U1Firmware | null | undefined,
): U1Requirement {
  const status =
    firmware?.kind === 'extended'
      ? 'ok'
      : firmware?.kind === 'stock'
        ? 'missing'
        : 'unknown'
  return {
    id: 'extended_firmware',
    status,
    details:
      status !== 'unknown' && firmware?.version
        ? { version: firmware.version }
        : {},
  }
}

export function spoolman(
  url: string | null | undefined,
  link: string | null | undefined,
): U1Requirement {
  if (url)
    return { id: 'spoolman', status: 'ok', details: { url, via: 'direct' } }
  if (link === 'moonraker')
    return { id: 'spoolman', status: 'ok', details: { via: 'printer' } }
  return {
    id: 'spoolman',
    status: link === 'none' ? 'missing' : 'unknown',
    details: {},
  }
}

export function spooler(
  state: U1SpoolerState | null | undefined,
): U1Requirement {
  return {
    id: 'spooler',
    status: state?.installed ? 'ok' : 'missing',
    details: state?.url ? { url: state.url } : {},
  }
}

export function checkRequirements(
  agentOn: boolean | null | undefined,
  firmware: U1Firmware | null | undefined,
  spoolmanUrl: string | null | undefined,
  spoolmanLink: string | null | undefined,
  spoolerState?: U1SpoolerState | null,
): readonly U1Requirement[] {
  return [
    printerAgents(agentOn),
    extendedFirmware(firmware),
    spoolman(spoolmanUrl, spoolmanLink),
    spooler(spoolerState),
  ]
}
