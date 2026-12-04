import { formatDuration as sharedDuration, formatNumber } from './ui-format.ts'
import { checkCompatibility } from '../../../../packages/shared/src/print-file/compatibility.ts'

export type StorageMode = 'server' | 'connector'
export type LibraryTool = {
  nozzleDiameter?: number
  filamentType?: string
  filamentColour?: string
  filamentGrams?: number
}
export type LibraryMetadata = {
  slicer?: string
  slicerVersion?: string
  printerModel?: string
  resinProfile?: string
  tools?: LibraryTool[]
  estimatedTimeSeconds?: number
  layerHeight?: number
  objectCount?: number
  totalLayers?: number
}
export type LibraryVersion = {
  id: string
  itemId: string
  versionNumber: number
  sha256: string
  sizeBytes: number
  storageLocation: StorageMode
  agentId: string | null
  originalName: string
  kind: 'gcode' | '3mf' | 'resin'
  plateCount: number
  metadata: LibraryMetadata
  hasThumbnail: boolean
  notes: string
  createdAt: number
  deletedAt: number | null
  purgedAt: number | null
}
export type LibraryItem = {
  id: string
  title: string
  tags: string[]
  archived: boolean
  createdAt: number
  latest: LibraryVersion
}
export type LibraryLocation = {
  location: StorageMode
  agentId: string | null
  files: number
  bytes: number
}
export type LibraryFilters = {
  title: string
  printerModel: string
  nozzle: string
  material: string
  tag: string
}
export type PrinterProfile = {
  assignmentId: string
  effective: {
    values: { model: string | null; nozzleDiameterMm: number | null }
    compatibleModels: string[]
  }
}

export const emptyFilters: LibraryFilters = {
  title: '',
  printerModel: '',
  nozzle: '',
  material: '',
  tag: '',
}

/** Server query for the filters the API supports; blank fields are left out. */
export function filterQuery(
  filters: LibraryFilters,
  cursor?: string,
): Record<string, string> {
  const query: Record<string, string> = {}
  for (const [key, value] of Object.entries(filters)) {
    const text = value.trim()
    if (text) query[key] = text
  }
  if (cursor) query.cursor = cursor
  return query
}

/** Returns an error for a nozzle that is not a positive number up to 10 mm. */
export function nozzleError(value: string): string | undefined {
  if (!value.trim()) return undefined
  const n = Number(value.replace(',', '.'))
  return Number.isFinite(n) && n > 0 && n <= 10
    ? undefined
    : 'Informe um diâmetro entre 0,1 e 10 mm.'
}

// Rows come over the wire, so a declared type is not proof of a value.
const isAmount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0

const isText = (value: unknown): value is string =>
  typeof value === 'string' && value !== ''

const isRecord = (value: unknown): value is object =>
  typeof value === 'object' && value !== null

/** Unreadable entries stay as empty tools: positions are tool numbers. */
const toolList = (metadata: LibraryMetadata): LibraryTool[] =>
  Array.isArray(metadata?.tools)
    ? metadata.tools.map((tool) => (isRecord(tool) ? tool : {}))
    : []

export function formatDuration(seconds: number | undefined): string {
  // Checked before rounding, which would turn null or -1 into zero minutes.
  return (
    sharedDuration(
      isAmount(seconds) ? Math.round(seconds / 60) * 60 : undefined,
    ) ?? 'não informado'
  )
}

export function formatBytes(bytes: number): string {
  if (!isAmount(bytes)) return 'não informado'
  if (bytes < 1024) return `${bytes} B`
  const units = ['KiB', 'MiB', 'GiB', 'TiB']
  let value = bytes
  let unit = -1
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${formatNumber(value, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} ${units[unit]}`
}

export function totalGrams(metadata: LibraryMetadata): number | undefined {
  const grams = toolList(metadata)
    .map((tool) => tool.filamentGrams)
    .filter(isAmount)
  const total = Math.round(grams.reduce((sum, g) => sum + g, 0) * 10) / 10
  return grams.length && Number.isFinite(total) ? total : undefined
}

export const nozzles = (metadata: LibraryMetadata): number[] => [
  ...new Set(
    toolList(metadata)
      .map((tool) => tool.nozzleDiameter)
      .filter(isAmount)
      .filter((diameter) => diameter > 0),
  ),
]

export const materials = (metadata: LibraryMetadata) =>
  toolList(metadata).flatMap((tool) => {
    const type = isText(tool.filamentType) ? tool.filamentType : undefined
    const colour = isText(tool.filamentColour) ? tool.filamentColour : undefined
    return type || colour ? [{ type, colour }] : []
  })

/** Only a six-digit hex colour is painted; the text is always shown too. */
export const safeColour = (colour: string | undefined) =>
  isText(colour) && /^#[0-9a-f]{6}$/i.test(colour) ? colour : undefined

/** An unknown location is never presented as server storage. */
export const locationLabel = (mode: StorageMode) =>
  mode === 'connector'
    ? 'Connector'
    : mode === 'server'
      ? 'Servidor'
      : 'não informado'

export function versionStatus(version: LibraryVersion): string {
  if (version.purgedAt !== null) return 'arquivo removido'
  if (version.deletedAt !== null) return 'excluída'
  return 'disponível'
}

/**
 * "Compatível com": hides only the files the printer's profile blocks. With a
 * profile to compare against, only G-code and 3MF can be offered.
 */
export function compatibleWith(
  items: readonly LibraryItem[],
  profile: PrinterProfile | undefined,
): LibraryItem[] {
  const { model, nozzleDiameterMm } = profile?.effective.values ?? {}
  if (!profile || !model) return [...items]
  return items.filter(({ latest }) => {
    if (latest.kind !== 'gcode' && latest.kind !== '3mf') return false
    const tools = latest.metadata?.tools
    const result = checkCompatibility(
      {
        ...latest.metadata,
        tools: Array.isArray(tools) ? toolList(latest.metadata) : undefined,
        format: latest.kind,
      },
      {
        model,
        compatibleModels: profile.effective.compatibleModels,
        nozzleDiameters: nozzleDiameterMm == null ? [] : [nozzleDiameterMm],
      },
      [],
    )
    // Without a known nozzle the profile cannot judge it: only model blocks.
    return (
      result.level !== 'block' ||
      (nozzleDiameterMm == null &&
        result.reasons.every(
          (r) => r.level !== 'block' || /ferramenta/i.test(r.message),
        ))
    )
  })
}

export function validateLibraryUpload(file: {
  name: string
  size: number
}): string | undefined {
  if (!/\.(gcode|3mf)$/i.test(file.name))
    return 'Selecione um arquivo .gcode ou .3mf.'
  if (
    !Number.isSafeInteger(file.size) ||
    file.size <= 0 ||
    file.size > 512 * 1024 * 1024
  )
    return 'O arquivo deve ter entre 1 byte e 512 MiB.'
  return undefined
}

export type UploadInput = {
  farmId: string
  file: File
  title: string
  tags: string[]
  notes: string
  itemId?: string
  agentId?: string
}

/** A 201 only counts when it says which version now exists. */
const hasVersionIdentity = (version: Partial<LibraryVersion> | undefined) =>
  isRecord(version) &&
  isText(version.id) &&
  isText(version.itemId) &&
  Number.isSafeInteger(version.versionNumber) &&
  version.versionNumber! > 0 &&
  isRecord(version.metadata)

/** fetch has no upload progress, so the bytes go through XMLHttpRequest. */
export function uploadFile(
  input: UploadInput,
  onProgress: (fraction: number) => void,
  xhr: XMLHttpRequest = new XMLHttpRequest(),
): Promise<{ version: LibraryVersion; deduplicated: boolean }> {
  const params = new URLSearchParams({ name: input.file.name })
  if (input.title.trim()) params.set('title', input.title.trim())
  if (input.itemId) params.set('itemId', input.itemId)
  if (input.agentId) params.set('agentId', input.agentId)
  if (input.notes.trim()) params.set('notes', input.notes.trim())
  for (const tag of input.tags) params.append('tag', tag)
  return new Promise((resolve, reject) => {
    xhr.open('POST', `/api/farms/${input.farmId}/library?${params}`)
    xhr.setRequestHeader('Content-Type', 'application/octet-stream')
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total)
    }
    xhr.onerror = () => reject(new Error('Falha de rede durante o envio.'))
    xhr.onabort = () => reject(new Error('Envio cancelado.'))
    xhr.onload = () => {
      let body: { message?: string } | undefined
      try {
        body = JSON.parse(xhr.responseText)
      } catch {
        body = undefined
      }
      const created = body as
        { version: LibraryVersion; deduplicated: boolean } | undefined
      if (xhr.status === 201 && hasVersionIdentity(created?.version))
        resolve(created!)
      else reject(new Error('Não foi possível enviar o arquivo.'))
    }
    xhr.send(input.file)
  })
}
