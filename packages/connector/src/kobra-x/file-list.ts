import { PrinterFile } from '../../../farm-protocol/src/file-list.ts'
import { readKobraClientCertMaterial } from '../config/kobra-x-cert.ts'
import {
  readKobraXPrinterBinding,
  readPrinterBinding,
  type PrinterBinding,
} from '../control/printer-binding.ts'
import type { KobraXCall } from './context.ts'
import {
  validKobraXFilename,
  type KobraXFile,
  type createKobraXFiles,
} from './files.ts'
import { connectKobraX } from './index.ts'

/** Rows one listing may return, matching the generic file-list bound. */
export const MAX_KOBRA_X_LISTED_FILES = 200
/**
 * One application budget for all details reads of one listing. It is a
 * proposed limit, not a firmware guarantee.
 */
export const KOBRA_X_DETAILS_BUDGET_MS = 5000

/** The read-only slice of a Kobra X session this listing may use. */
export type KobraXFileSession = {
  control: {
    files: Pick<ReturnType<typeof createKobraXFiles>, 'list' | 'details'>
  }
  identity: Readonly<{ deviceId: string; modelId: string }>
  close(): Promise<void>
}
export type KobraXFileConnect = (
  options: Parameters<typeof connectKobraX>[0],
) => Promise<KobraXFileSession>

const unavailable = () => new Error('Kobra X file list unavailable')

/**
 * Lists the printer's local files over a task-owned session. Reads only:
 * `listLocal` and, with `previews`, `fileDetails` per listed name. The
 * session never reconnects and is closed on every exit path.
 */
export async function listKobraXFiles(input: {
  binding: PrinterBinding
  signal: AbortSignal
  authorized(): boolean
  previews: boolean
  /** Test seam; defaults to the real adapter. */
  connect?: KobraXFileConnect | undefined
  /** Test seam; defaults to the stored client certificate reader. */
  readCertificate?: typeof readKobraClientCertMaterial | undefined
  /** Test seam; defaults to `KOBRA_X_DETAILS_BUDGET_MS`. */
  detailsBudgetMs?: number | undefined
}): Promise<PrinterFile[]> {
  const local = readKobraXPrinterBinding(input.binding)
  const mapping = readPrinterBinding(input.binding)
  if (!local || mapping?.printer_key !== local.printerKey) throw unavailable()
  // The target snapshot can outlive a revocation: re-read the exact binding.
  const current = () => {
    try {
      return (
        !input.signal.aborted &&
        readKobraXPrinterBinding(input.binding) === local &&
        input.authorized() === true
      )
    } catch {
      return false
    }
  }
  const owned = new AbortController()
  const signal = AbortSignal.any([input.signal, owned.signal])
  const check = () => {
    if (!current()) throw unavailable()
  }
  check()
  const certificate = (input.readCertificate ?? readKobraClientCertMaterial)(
    local.clientCertFile,
  )
  if (!certificate.ok) throw unavailable()
  check()
  const disconnected = new AbortController()
  const connect: KobraXFileConnect = input.connect ?? connectKobraX
  let session: KobraXFileSession | undefined
  try {
    session = await connect({
      address: local.host,
      printerKey: local.printerKey,
      pinSha256: local.pinSha256,
      expectedIdentity: { deviceId: local.deviceId, modelId: local.modelId },
      ...(local.reportIdentity ? { reportIdentity: local.reportIdentity } : {}),
      clientIdentity: {
        cert: certificate.cert.certificatePem,
        key: certificate.cert.keyPem,
      },
      reconnectMs: 0,
      signal,
      beforeSetupSend: () => {
        if (!current()) owned.abort()
        return !owned.signal.aborted && current()
      },
      onDisconnect: () => disconnected.abort(),
    })
    if (
      session.identity.deviceId !== local.deviceId ||
      session.identity.modelId !== local.modelId
    )
      throw unavailable()
    check()
    const call = (signal: AbortSignal): KobraXCall => ({
      beforeSend: () => !signal.aborted && current(),
      signal,
    })
    const listed = await session.control.files.list(call(input.signal))
    check()
    if (listed.kind !== 'confirmed') throw unavailable()
    let rows = kobraXFileRows(listed.data)
    if (input.previews && rows.length)
      rows = await enrich(
        rows,
        session,
        input.signal,
        disconnected.signal,
        input.detailsBudgetMs ?? KOBRA_X_DETAILS_BUDGET_MS,
        call,
      )
    check()
    return rows
  } finally {
    owned.abort()
    await session?.close().catch(() => {})
  }
}

/**
 * At most 200 exact, valid, unique names in source order. An ambiguous name
 * is omitted entirely; an invalid one is dropped, never rewritten.
 */
export function kobraXFileRows(files: readonly KobraXFile[]): PrinterFile[] {
  const counts = new Map<string, number>()
  for (const { filename } of files)
    counts.set(filename, (counts.get(filename) ?? 0) + 1)
  const rows: PrinterFile[] = []
  for (const file of files) {
    if (rows.length >= MAX_KOBRA_X_LISTED_FILES) break
    if (counts.get(file.filename) !== 1 || !validKobraXFilename(file.filename))
      continue
    // Zero is the wire placeholder for unknown size and time.
    const row = PrinterFile.safeParse({
      name: file.filename,
      size: file.sizeBytes ?? 0,
      modified: (file.modifiedAtMs ?? 0) / 1000,
    })
    if (row.success && row.data.name === file.filename) rows.push(row.data)
  }
  return rows
}

async function enrich(
  rows: readonly PrinterFile[],
  session: KobraXFileSession,
  parent: AbortSignal,
  disconnected: AbortSignal,
  budgetMs: number,
  call: (signal: AbortSignal) => KobraXCall,
): Promise<PrinterFile[]> {
  const budget = new AbortController()
  const timer = setTimeout(() => budget.abort(), budgetMs)
  const signal = AbortSignal.any([parent, disconnected, budget.signal])
  const enriched: PrinterFile[] = []
  try {
    for (const row of rows) {
      if (signal.aborted) break
      let outcome: Awaited<
        ReturnType<KobraXFileSession['control']['files']['details']>
      >
      try {
        outcome = await session.control.files.details(row.name, call(signal))
      } catch {
        break
      }
      if (outcome.kind !== 'confirmed' || outcome.data.filename !== row.name)
        break
      const { printTimeSeconds, layers } = outcome.data
      enriched.push({
        ...row,
        ...(typeof printTimeSeconds === 'number' &&
        Number.isFinite(printTimeSeconds) &&
        printTimeSeconds >= 0
          ? { estimatedTime: printTimeSeconds }
          : {}),
        ...(Number.isSafeInteger(layers) && (layers as number) >= 0
          ? { layers: layers as number }
          : {}),
      })
    }
  } finally {
    clearTimeout(timer)
  }
  return [...enriched, ...rows.slice(enriched.length)]
}
