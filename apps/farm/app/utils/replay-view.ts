import { checkCompatibility } from '../../../../packages/shared/src/print-file/compatibility.ts'
import type { LibraryPrintArgs } from '../../../../packages/farm-protocol/src/control-actions.ts'
import { RESULT_CODE_HINTS } from './farm-control.ts'
import { amsTrayIndex } from './slot-spools.ts'
import type { MatchedSlot } from './filament-match.ts'
import type { LibraryMetadata, StorageMode } from './library-view.ts'

/** One library version as the replay dialog needs it. */
export type ReplaySource = {
  itemId?: string
  versionId?: string
  sha256: string
  name: string
  kind: 'gcode' | '3mf'
  plateCount: number
  metadata: LibraryMetadata
  /** Where THIS version is stored, whatever the farm mode is today. */
  storageLocation: StorageMode
  agentId: string | null
  /** The stored file was removed (retention or deletion). */
  purged?: boolean
}
/** Identifies the selected version across an asynchronous send. */
export function sameReplaySource(
  source: ReplaySource,
  captured: Pick<ReplaySource, 'itemId' | 'versionId' | 'sha256'>,
): boolean {
  return (
    source.itemId === captured.itemId &&
    source.versionId === captured.versionId &&
    source.sha256 === captured.sha256
  )
}

export type ReplayMaterial = {
  slot: string
  materialType?: string
  /** `RRGGBBAA`, as the Connector reports it. */
  colorHex?: string
  /** Percentage the printer reports for the slot, 0 to 100. */
  remainingPercent?: number
  /** Percentage Spoolman reports for the spool active in the slot, 0 to 100. */
  spoolmanRemainingPercent?: number
  /** Confirmed remaining amount in grams. */
  spoolmanRemainingGrams?: number
  /** `rrggbb` of the spool Spoolman reports active in the slot. */
  spoolmanColorHex?: string
}
export type ReplayPrinter = {
  key: string
  label: string
  agentId: string
  model: string
  compatibleModels?: readonly string[]
  nozzleDiameters: readonly number[]
  backend?: string
  connectorOnline: boolean
  /** A live, authenticated session to the Connector exists. */
  live: boolean
  /** The session is up but the printer's live data is too old to command. */
  stale?: boolean
  /** The Connector holds new starts until the plate is confirmed clear. */
  held?: boolean
  state?: string
  materials: readonly ReplayMaterial[]
}
export type ReplayLevel = 'ok' | 'warn' | 'blocked'
export type ReplayEntry = {
  printer: ReplayPrinter
  level: ReplayLevel
  reasons: string[]
  /** Set when the printer cannot be picked, even if it is compatible. */
  disabledReason?: string
}
export type ReplayGroups = Record<ReplayLevel, ReplayEntry[]>
export type ReplayResult = {
  message?: string
  outcome: 'applied' | 'rejected' | 'not-sent' | 'outcome-unknown'
  code?: string
  reasons?: readonly string[]
  source?: 'cache' | 'download' | 'local'
}

export const GROUP_LABELS: Record<ReplayLevel, string> = {
  ok: 'Compatíveis',
  warn: 'Compatíveis com ressalvas',
  blocked: 'Bloqueadas ou indisponíveis',
}

export const effectiveSlotColour = (m: ReplayMaterial) =>
  m.spoolmanColorHex ?? m.colorHex

const colour = (hex: string | undefined) =>
  hex && /^(?:[0-9A-F]{6}|[0-9A-F]{8})$/i.test(hex)
    ? `#${hex.slice(0, 6)}`
    : undefined

/** Why a printer cannot be picked right now; undefined when it can. */
export function disabledReason(
  source: ReplaySource,
  printer: ReplayPrinter,
): string | undefined {
  if (source.purged)
    return 'O arquivo desta versão foi removido da biblioteca. Envie o arquivo novamente.'
  const connectorMode = source.storageLocation === 'connector'
  if (connectorMode && source.agentId !== printer.agentId)
    return 'O arquivo está guardado em outro Connector, que não é o desta impressora.'
  if (!printer.connectorOnline)
    return connectorMode
      ? 'O Connector que guarda o arquivo está offline. Ligue-o para imprimir de novo.'
      : 'O Connector desta impressora está offline.'
  if (!printer.live && printer.stale)
    return 'Os dados ao vivo desta impressora estão desatualizados. Aguarde a atualização.'
  if (!printer.live && printer.held)
    return RESULT_CODE_HINTS['awaiting-collection']
  if (!printer.live)
    return 'Não há conexão direta segura com o Connector. Nenhum comando pode ser enviado.'
  if (printer.state && !['idle', 'cancelled'].includes(printer.state))
    return 'A impressora não está ociosa.'
  return undefined
}

/** Groups printers by compatibility; unavailable ones fall in the blocked group. */
export function groupPrinters(
  source: ReplaySource,
  printers: readonly ReplayPrinter[],
): ReplayGroups {
  const groups: ReplayGroups = { ok: [], warn: [], blocked: [] }
  for (const printer of printers) {
    const verdict = checkCompatibility(
      { ...source.metadata, format: source.kind },
      {
        model: printer.model,
        compatibleModels: printer.compatibleModels ?? [],
        nozzleDiameters: printer.nozzleDiameters,
      },
      printer.materials.map((m) => ({
        ...(m.materialType ? { type: m.materialType } : {}),
        ...(colour(effectiveSlotColour(m))
          ? { colour: colour(effectiveSlotColour(m))! }
          : {}),
      })),
    )
    const reasons = verdict.reasons
      .filter((r) => r.level !== 'info')
      .map((r) => r.message)
    const unavailable = disabledReason(source, printer)
    const level: ReplayLevel =
      verdict.level === 'block' || unavailable ? 'blocked' : verdict.level
    groups[level].push({
      printer,
      level,
      reasons,
      ...(unavailable ? { disabledReason: unavailable } : {}),
    })
  }
  return groups
}

/** Same printer when it can be picked, else the first ok, then warn, entry. */
export function defaultPrinter(
  groups: ReplayGroups,
  preferred: string | undefined,
): string {
  const pickable = [...groups.ok, ...groups.warn]
  return (
    pickable.find((e) => e.printer.key === preferred && !e.disabledReason)
      ?.printer.key ??
    pickable.find((e) => !e.disabledReason)?.printer.key ??
    ''
  )
}

export const usesAms = (source: ReplaySource, printer: ReplayPrinter) =>
  printer.backend === 'bambu' && source.kind === '3mf'

/** Physical tray identity; unsupported and external slots stay unavailable. */
export function slotValue(m: ReplayMaterial, _index?: number): number {
  const tray = amsTrayIndex(m.slot)
  if (tray !== undefined) return tray
  if (!/^(?:0|[1-9]\d{0,2})$/.test(m.slot)) return -1
  const numeric = Number(m.slot)
  return numeric <= 15 || (numeric >= 128 && numeric <= 135) ? numeric : -1
}

/** The selected slot as presented by the filament match view. */
export function chosenReplaySlot(
  printer: ReplayPrinter | undefined,
  mapping: readonly number[],
  index: number,
): MatchedSlot | null {
  if (!printer || !Number.isInteger(mapping[index]) || mapping[index]! < 0)
    return null
  const at = printer.materials.findIndex(
    (material, slot) => slotValue(material, slot) === mapping[index],
  )
  const material = printer.materials[at]
  if (!material) return null
  return {
    label: `Slot ${material.slot || at + 1}`,
    materialType: material.materialType,
    colorHex: effectiveSlotColour(material),
    remainingPercent: material.remainingPercent,
    spoolmanRemainingPercent: material.spoolmanRemainingPercent,
    spoolmanRemainingWeight: material.spoolmanRemainingGrams,
  }
}

/** Suggests one slot per filament: colour and type, then type; -1 when none fits. */
export function suggestMapping(
  source: ReplaySource,
  printer: ReplayPrinter,
): number[] {
  const taken = new Set<number>()
  return (source.metadata.tools ?? []).map((tool) => {
    const type = tool.filamentType?.toLowerCase()
    const want = tool.filamentColour?.toLowerCase()
    const fits = (match: (m: ReplayMaterial) => boolean) =>
      printer.materials.findIndex(
        (m) =>
          slotValue(m) >= 0 && !taken.has(slotValue(m)) && !!type && match(m),
      )
    const sameType = (m: ReplayMaterial) =>
      m.materialType?.toLowerCase() === type
    let index = fits(
      (m) =>
        sameType(m) && colour(effectiveSlotColour(m))?.toLowerCase() === want,
    )
    if (index < 0) index = fits(sameType)
    if (index < 0) return -1
    taken.add(slotValue(printer.materials[index]!))
    return slotValue(printer.materials[index]!, index)
  })
}

export type ReplayChoice = {
  printer: ReplayPrinter
  source: ReplaySource
  plate: number
  mapping: readonly number[]
  bedClear: boolean
}

/** Why the print cannot be confirmed yet; undefined when it can. */
export function confirmationError(choice: ReplayChoice): string | undefined {
  const { printer, source } = choice
  if (
    usesAms(source, printer) &&
    choice.mapping.some(
      (slot) =>
        !Number.isInteger(slot) ||
        slot < 0 ||
        !printer.materials.some((material) => slotValue(material) === slot),
    )
  )
    return 'Associe cada filamento do arquivo a um slot carregado.'
  if (!choice.bedClear) return 'Confirme que a mesa está limpa.'
  return undefined
}

/** The `start_library_print` arguments; plate and AMS apply only to Bambu. */
export function buildArgs(choice: ReplayChoice): LibraryPrintArgs {
  const { printer, source } = choice
  if (usesAms(source, printer)) {
    const error = confirmationError({ ...choice, bedClear: true })
    if (error) throw new Error(error)
  }
  const bambu = printer.backend === 'bambu'
  return {
    sha256: source.sha256,
    ...(bambu ? { plate: choice.plate } : {}),
    ...(usesAms(source, printer) && choice.mapping.length
      ? { ams_mapping: [...choice.mapping] }
      : {}),
  }
}

/** Plain pt-BR text for each refusal code the Connector may return. */
export const REFUSAL_TEXT: Record<string, string> = {
  ...RESULT_CODE_HINTS,
  'stale-selection': 'A seleção mudou. Confira o arquivo e a impressora.',
  'library-unavailable': 'Não foi possível verificar a versão na biblioteca.',
  'webrtc-unavailable': 'A conexão ao vivo com o Connector está indisponível.',
  'availability-stale':
    'A disponibilidade ao vivo desta impressora está desatualizada e não permite iniciar a impressão agora.',
  'session-handshake-failed':
    'Não foi possível estabelecer a sessão segura com o Connector (falha na negociação da conexão).',
  incompatible: 'O arquivo é incompatível com esta impressora.',
  'download-failed':
    'O Connector não conseguiu baixar o arquivo da biblioteca do servidor.',
  'checksum-mismatch':
    'O arquivo não confere com o SHA-256 registrado e não será impresso.',
  'cache-full':
    'O cache do Connector está cheio e não há espaço para este arquivo.',
  'local-file-missing':
    'O arquivo não está na biblioteca do Connector. Envie o arquivo novamente.',
  'bambu-authorization-required':
    'A impressora Bambu recusou o comando. Ative o modo Somente LAN e o Modo Desenvolvedor no painel dela.',
}

const SOURCE_TEXT = {
  cache: 'copiado do cache do Connector',
  download: 'baixado do servidor pelo Connector',
  local: 'lido da biblioteca do Connector',
} as const

/** Outcome text; `retry` is never offered, an uncertain command stays uncertain. */
export function replayOutcomeText(result: ReplayResult): string {
  if (
    result.message &&
    (result.outcome === 'rejected' || result.outcome === 'not-sent')
  )
    return result.message
  switch (result.outcome) {
    case 'applied':
      return `Impressão iniciada. O Connector confirmou o comando${
        result.source ? ` (arquivo ${SOURCE_TEXT[result.source]})` : ''
      }.`
    case 'rejected': {
      const why =
        (result.code && REFUSAL_TEXT[result.code]) ??
        'O Connector recusou o comando.'
      return `${why} A impressão não foi iniciada e nada será repetido automaticamente.`
    }
    case 'not-sent':
      // The Connector refuses a library start before anything reaches the
      // printer and says why; the dialog repeats that reason.
      return result.code && REFUSAL_TEXT[result.code]
        ? `${REFUSAL_TEXT[result.code]} A impressão não foi iniciada e nada será repetido automaticamente.`
        : 'O comando não foi enviado ao Connector. A impressão não foi iniciada.'
    case 'outcome-unknown':
      return 'Não foi possível confirmar se a impressão começou. Verifique a impressora antes de tentar novamente; nada será repetido automaticamente.'
  }
}
