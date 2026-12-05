// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee src/u1control/gcode.py

export type PurifierMode = 'off' | 'keep-warm' | 'weak' | 'strong'
export interface U1GcodePolicy {
  purifier: PurifierMode | 'auto'
  config?: Readonly<Record<string, string>>
  exhaustFanPercent?: number
  innerFanPercent?: number
  chamberWait?: boolean
  wholeBedMesh?: boolean
  byObjectLiftFix?: boolean
  realTotalLayers?: boolean
  fanOffProbing?: boolean
  recolour?: {
    mapping: Readonly<Record<number, number>>
    heads: readonly { loaded: boolean; colour?: string }[]
  }
  version: string
}
export interface U1GcodeResult {
  lines: string[]
  purifier: PurifierMode
}
const marker = '; u1control:'
const layer = /^\s*;\s*(CHANGE_LAYER|LAYER_CHANGE)\s*$/
const start = /^\s*PRINT_START\b/i
const purifier = /^\s*SET_PURIFIER_MODE\b/i
const tool = /^\s*T(\d+)\s*(;.*)?$/
const commands: Record<Exclude<PurifierMode, 'off'>, string> = {
  'keep-warm':
    'SET_PURIFIER_MODE MODE=3 DESIRE_TEMP=45 FAN_SPEED=0.6 DELAY_OFF=600',
  weak: 'SET_PURIFIER_MODE MODE=1 DESIRE_TEMP=45 ALARM_TEMP=51 FAN_SPEED=0.6 DELAY_OFF=0',
  strong:
    'SET_PURIFIER_MODE MODE=1 DESIRE_TEMP=42 ALARM_TEMP=48 FAN_SPEED=0.6 DELAY_OFF=0',
}

function formatPythonG(value: number): string {
  if (value === 0) return '0'
  const rounded = Number(value.toPrecision(6))
  const exponent = Math.floor(Math.log10(Math.abs(rounded)))
  if (exponent < -4 || exponent >= 6) {
    const [mantissa, exp] = rounded.toExponential(5).split('e') as [
      string,
      string,
    ]
    return `${mantissa.replace(/\.?0+$/, '')}e${Number(exp) < 0 ? '-' : '+'}${Math.abs(Number(exp)).toString().padStart(2, '0')}`
  }
  return rounded.toString()
}

export class U1GcodeRefusal extends Error {
  readonly code = 'invalid-input' as const
}

/** Prepare an in-memory file only. The caller explicitly selects all policies. */
export function prepareU1Gcode(
  input: readonly string[],
  policy: U1GcodePolicy,
): U1GcodeResult {
  if (
    !Array.isArray(input) ||
    input.length > 2_000_000 ||
    input.some(
      (l) => typeof l !== 'string' || l.length > 65536 || /[\r\n]/.test(l),
    ) ||
    input.reduce((total, line) => total + line.length, 0) > 100_000_000 ||
    !policy ||
    !['off', 'keep-warm', 'weak', 'strong', 'auto'].includes(policy.purifier) ||
    typeof policy.version !== 'string' ||
    policy.version.length > 100 ||
    /[\r\n]/.test(policy.version)
  )
    throw new U1GcodeRefusal('Invalid G-code preparation input')
  if (
    policy.config &&
    (Object.keys(policy.config).length > 1024 ||
      Object.entries(policy.config).some(
        ([key, value]) =>
          key.length > 256 || typeof value !== 'string' || value.length > 65536,
      ) ||
      Object.entries(policy.config).reduce(
        (total, [key, value]) => total + key.length + value.length,
        0,
      ) > 1_000_000)
  )
    throw new U1GcodeRefusal('Invalid configuration')
  for (const value of [policy.exhaustFanPercent, policy.innerFanPercent])
    if (
      value !== undefined &&
      (!Number.isFinite(value) || value < 0 || value > 100)
    )
      throw new U1GcodeRefusal('Invalid fan percentage')
  if (policy.recolour) {
    if (
      policy.recolour.heads.length > 4 ||
      Object.keys(policy.recolour.mapping).length > 32 ||
      policy.recolour.heads.some(
        (h) =>
          typeof h.loaded !== 'boolean' ||
          (h.colour !== undefined && !/^#[0-9a-fA-F]{6}$/.test(h.colour)),
      ) ||
      Object.entries(policy.recolour.mapping).some(
        ([f, h]) =>
          !/^(0|[1-9]\d*)$/.test(f) ||
          Number(f) >= 32 ||
          !Number.isInteger(h) ||
          h < 0 ||
          h >= policy.recolour!.heads.length,
      )
    )
      throw new U1GcodeRefusal('Invalid colour mapping')
  }
  let lines = [...input]
  const headEnd = lines.findIndex((l) => layer.test(l))
  if (
    lines
      .slice(0, headEnd < 0 ? undefined : headEnd)
      .some((l) => l.startsWith(`${marker} purifier`))
  ) {
    const restored: string[] = []
    let pending = false
    let was: string | undefined
    for (const line of lines) {
      if (line.startsWith(`${marker} purifier`)) {
        pending = true
        was = /\(was: (.*)\)$/.exec(line)?.[1]
        continue
      }
      if (pending) {
        pending = false
        if (purifier.test(line)) {
          if (was) restored.push(was)
          continue
        }
      }
      restored.push(line)
    }
    if (restored.length) lines = restored
  }
  let mode: PurifierMode =
    policy.purifier === 'auto' ? 'keep-warm' : policy.purifier
  if (policy.purifier === 'auto') {
    const cfg = policy.config ?? {}
    const split = (value: string | undefined, numeric = false) =>
      value
        ? value
            .trim()
            .replace(/^"+|"+$/g, '')
            .split(numeric && !value.includes(';') ? ',' : ';')
            .map((v) => v.trim().replace(/^"+|"+$/g, ''))
        : []
    const types = split(cfg.filament_type)
    const soft = split(cfg.temperature_vitrification, true)
    const used: number[] = []
    for (const line of lines) {
      const match = tool.exec(line)
      if (match) {
        const n = Number(match[1])
        if (n < 32 && !used.includes(n)) used.push(n)
      }
    }
    if (!used.length)
      for (let i = 0; i < (Math.min(types.length, 4) || 1); i++) used.push(i)
    const temperatures: Record<string, number> = {
      PLA: 45,
      'PLA+': 45,
      'PLA-CF': 45,
      'PLA-GF': 45,
      PVA: 45,
      BVOH: 45,
      TPU: 30,
      TPE: 30,
      PETG: 70,
      'PETG-CF': 70,
      PET: 70,
      PCTG: 90,
      ABS: 100,
      ASA: 100,
      HIPS: 100,
      PC: 120,
      PA: 108,
      'PA-CF': 108,
      'PAHT-CF': 108,
    }
    for (const index of used) {
      const material = (types[index] ?? 'PLA').toUpperCase()
      const raw = soft[index]
      const parsed = raw && raw.trim() ? Number(raw) : NaN
      const temp =
        Number.isFinite(parsed) && parsed !== 100
          ? parsed
          : (temperatures[material] ??
            temperatures[
              /^[A-Za-z]+/.exec(material.trim())?.[0]?.toUpperCase() ?? ''
            ] ??
            100)
      if (temp <= 50) {
        mode = 'strong'
        break
      }
      if (temp <= 70) mode = 'weak'
    }
  }
  if (mode !== 'off') {
    let cmd = commands[mode]
    const speed =
      mode === 'keep-warm' ? policy.innerFanPercent : policy.exhaustFanPercent
    if (speed !== undefined) {
      const floor = Math.floor(speed)
      const rounded =
        speed - floor === 0.5 ? floor + (floor % 2) : Math.round(speed)
      cmd = cmd.replace(
        /FAN_SPEED=[\d.]+/,
        `FAN_SPEED=${(rounded / 100).toFixed(2)}`,
      )
    }
    const end = lines.findIndex((l) => layer.test(l))
    const first = lines.findIndex(
      (l, i) => (end < 0 || i < end) && purifier.test(l),
    )
    const at = lines.findIndex((l) => start.test(l))
    if (first >= 0)
      lines.splice(
        first,
        1,
        `${marker} purifier ${mode} (was: ${lines[first]!.trim()})`,
        cmd,
      )
    else if (at >= 0) lines.splice(at + 1, 0, `${marker} purifier ${mode}`, cmd)
    if (!lines.includes(cmd)) mode = 'off'
  }
  if (
    policy.chamberWait &&
    !lines.some((l) => /^\s*WAIT_CHAMBER_TEMP\b/i.test(l))
  ) {
    const at = lines.findIndex((l) => /^\s*M190\b/i.test(l))
    if (at >= 0)
      lines.splice(
        at + 1,
        0,
        `${marker} chamber wait`,
        'WAIT_CHAMBER_TEMP TIMEOUT=180',
      )
  }
  if (policy.wholeBedMesh)
    lines = lines.flatMap((l) => {
      if (l && !'Bb \t'.includes(l[0]!)) return [l]
      const m =
        /^[\t-\r\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]*BED_MESH_CALIBRATE(?![\p{L}\p{N}_])([^\n]*)$/iu.exec(
          l,
        )
      if (!m || !m[1]!.toLowerCase().includes('mesh_min')) return [l]
      const z = /(?<![\p{L}\p{N}_])Z_OFFSET=(-?[\p{Decimal_Number}.]+)/iu.exec(
        m[1]!,
      )
      return [
        `${marker} whole-bed mesh (was: ${l.replace(/^[\t-\r\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\t-\r\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/g, '')})`,
        `BED_MESH_CALIBRATE PROBE_COUNT=11,11${z ? ` Z_OFFSET=${z[1]}` : ''}`,
      ]
    })
  let byObject = false
  let height: number | undefined
  for (const line of lines) {
    const seq = /^;\s*print_sequence\s*=?\s*(.*?)\s*$/.exec(line)
    if (seq) byObject = seq[1] === 'by object' || seq[1] === 'by_object'
    const max = /^;\s*max_print_height\s*=?\s*([\d.]+)/.exec(line)
    if (max) {
      height = Number(max[1])
      if (!Number.isFinite(height))
        throw new U1GcodeRefusal('Invalid max print height')
    }
  }
  if (
    policy.config?.print_sequence !== undefined &&
    !['by object', 'by_object'].includes(policy.config.print_sequence)
  )
    byObject = false
  if (policy.byObjectLiftFix && byObject) {
    const out: string[] = []
    let inBlock = false
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!
      const text = line.trim()
      if (/^;\s*Change Tool\d+\s*->/.test(line)) inBlock = true
      else if (
        tool.test(line) ||
        (text && !text.startsWith(';') && text !== 'G91')
      )
        inBlock = false
      const lift = /^G1 Z([\d.]+) F600\s*$/.exec(lines[i + 1]?.trim() ?? '')
      if (inBlock && text === 'G91' && lines[i + 2]?.trim() === 'G90' && lift) {
        let z = Number(lift[1])
        if (!Number.isFinite(z))
          throw new U1GcodeRefusal('Invalid tool-change lift')
        if (z <= 1.5 && height) z = height
        else if (z <= 1.5) {
          out.push(line)
          inBlock = false
          continue
        }
        out.push(
          `${marker} absolute tool-change lift (Snapmaker Orca #958)`,
          'G90',
          `G1 Z${formatPythonG(z)} F600`,
        )
        i += 2
        inBlock = false
        continue
      }
      if (inBlock && text === 'G91') inBlock = false
      out.push(line)
    }
    lines = out
  }
  if (policy.realTotalLayers && !byObject) {
    const count = lines.filter((l) => layer.test(l)).length
    if (count)
      lines = lines.map((l) =>
        l.replace(
          /^(\s*SET_PRINT_STATS_INFO\b.*\bTOTAL_LAYER=)\d+/i,
          `$1${count}`,
        ),
      )
  }
  if (policy.fanOffProbing) {
    const at = lines.findIndex((l) => start.test(l))
    if (at >= 0)
      for (let i = lines.length - 1; i > at; i--)
        if (
          (/^[DdBb \t]/.test(lines[i]!) || /^(?:G28|g28)/.test(lines[i]!)) &&
          /^\s*(G28\b[^;]*\bZ|DETECT_BED_PLATE\b|BED_MESH_CALIBRATE\b)/i.test(
            lines[i]!,
          ) &&
          !lines[i - 1]!.trim().toUpperCase().startsWith('M107')
        )
          lines.splice(i, 0, `M107 ${marker} fan off while probing`)
  }
  if (policy.recolour)
    lines = lines.map((l) => {
      const m = /^;\s*filament_colour\s*=\s*(.*?)\s*$/.exec(l)
      if (!m) return l
      const raw = m[1]!.trim().replace(/^"+|"+$/g, '')
      const colours = raw
        ? raw.split(';').map((c) => c.trim().replace(/^"+|"+$/g, ''))
        : []
      for (const [f, t] of Object.entries(policy.recolour!.mapping)) {
        const h = policy.recolour!.heads[t]!
        if (h.loaded && h.colour && Number(f) < colours.length)
          colours[Number(f)] = h.colour
      }
      return `; filament_colour = ${colours.join(';')}`
    })
  if (!lines.slice(0, 50).some((l) => l.startsWith(`${marker} version`)))
    lines.unshift(`${marker} version ${policy.version}`)
  return { lines, purifier: mode }
}
