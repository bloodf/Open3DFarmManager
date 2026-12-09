import { randomUUID } from 'node:crypto'

export const ALLOWED_PRINTER_FILE_EXTENSIONS = [
  '.gcode.3mf',
  '.bgcode',
  '.gcode',
  '.gco',
  '.3mf',
] as const

export type AllowedPrinterFileExtension =
  (typeof ALLOWED_PRINTER_FILE_EXTENSIONS)[number]

export const DEFAULT_MAX_PRINTER_FILE_BYTES = 256 * 1024 * 1024

const MAX_PRINTER_FILE_PATH_LENGTH = 512
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/
const WINDOWS_DRIVE_PATTERN = /^[a-zA-Z]:/
const SHA256_HEX_PATTERN = /^[0-9a-fA-F]{64}$/

export type PrinterFilePathErrorCode =
  | 'empty-path'
  | 'path-too-long'
  | 'control-character'
  | 'backslash-not-allowed'
  | 'windows-drive-not-allowed'
  | 'absolute-path-not-allowed'
  | 'path-traversal-not-allowed'
  | 'invalid-path-segment'
  | 'disallowed-extension'

export type PrinterFilePathValidationResult =
  | {
      ok: true
      path: string
      extension: AllowedPrinterFileExtension
    }
  | {
      ok: false
      code: PrinterFilePathErrorCode
      reason: string
    }

export function validatePrinterFilePath(
  path: string,
): PrinterFilePathValidationResult {
  if (typeof path !== 'string' || path.trim().length === 0) {
    return {
      ok: false,
      code: 'empty-path',
      reason: 'Printer file path must be a non-empty string.',
    }
  }

  if (path.length > MAX_PRINTER_FILE_PATH_LENGTH) {
    return {
      ok: false,
      code: 'path-too-long',
      reason: `Printer file path must not exceed ${MAX_PRINTER_FILE_PATH_LENGTH} characters.`,
    }
  }

  if (CONTROL_CHAR_PATTERN.test(path)) {
    return {
      ok: false,
      code: 'control-character',
      reason: 'Printer file path must not contain control characters.',
    }
  }

  if (path.includes('\\')) {
    return {
      ok: false,
      code: 'backslash-not-allowed',
      reason: 'Printer file path must use forward slashes only.',
    }
  }

  if (WINDOWS_DRIVE_PATTERN.test(path)) {
    return {
      ok: false,
      code: 'windows-drive-not-allowed',
      reason: 'Printer file path must not include a Windows drive prefix.',
    }
  }

  if (path.startsWith('/')) {
    return {
      ok: false,
      code: 'absolute-path-not-allowed',
      reason: 'Printer file path must be relative.',
    }
  }

  if (path !== path.trim()) {
    return {
      ok: false,
      code: 'invalid-path-segment',
      reason: 'Printer file path must not have leading or trailing whitespace.',
    }
  }

  const segments = path.split('/')
  for (const segment of segments) {
    if (segment.length === 0 || segment !== segment.trim()) {
      return {
        ok: false,
        code: 'invalid-path-segment',
        reason: 'Printer file path contains an empty or padded segment.',
      }
    }
    if (segment === '.' || segment === '..') {
      return {
        ok: false,
        code: 'path-traversal-not-allowed',
        reason: 'Printer file path must not contain traversal segments.',
      }
    }
  }

  const filename = segments[segments.length - 1]
  if (!filename) {
    return {
      ok: false,
      code: 'empty-path',
      reason: 'Printer file path must include a filename.',
    }
  }

  const lowerFilename = filename.toLowerCase()
  const matchedExtension = ALLOWED_PRINTER_FILE_EXTENSIONS.find((ext) =>
    lowerFilename.endsWith(ext),
  )

  if (!matchedExtension) {
    return {
      ok: false,
      code: 'disallowed-extension',
      reason: `Printer file extension is not allowed. Allowed: ${ALLOWED_PRINTER_FILE_EXTENSIONS.join(', ')}.`,
    }
  }

  const stem = filename.slice(0, filename.length - matchedExtension.length)
  if (stem.length === 0 || stem === '.' || stem === '..') {
    return {
      ok: false,
      code: 'invalid-path-segment',
      reason: 'Printer file name must have a non-empty base name.',
    }
  }

  return {
    ok: true,
    path,
    extension: matchedExtension,
  }
}

export type PrinterFileUploadInput = {
  path: string
  sizeBytes: number
  sha256: string
  maxBytes?: number | undefined
  autoStart?: false | undefined
  storeOnly?: true | undefined
}

export type ValidatedPrinterFileUpload = {
  path: string
  extension: AllowedPrinterFileExtension
  sizeBytes: number
  sha256: string
  autoStart: false
  storeOnly: true
}

export type PrinterFileUploadErrorCode =
  | PrinterFilePathErrorCode
  | 'invalid-max-bytes'
  | 'invalid-size-bytes'
  | 'file-too-large'
  | 'invalid-sha256'
  | 'auto-start-forbidden'

export type PrinterFileUploadValidationResult =
  | {
      ok: true
      file: ValidatedPrinterFileUpload
    }
  | {
      ok: false
      code: PrinterFileUploadErrorCode
      reason: string
    }

export function validatePrinterFileUpload(
  input: PrinterFileUploadInput,
): PrinterFileUploadValidationResult {
  const rawFlags = input as { autoStart?: unknown; storeOnly?: unknown }
  if (rawFlags.autoStart === true || rawFlags.storeOnly === false) {
    return {
      ok: false,
      code: 'auto-start-forbidden',
      reason:
        'Printer file upload is store-only and must never auto-start a print.',
    }
  }

  const pathResult = validatePrinterFilePath(input.path)
  if (!pathResult.ok) {
    return pathResult
  }

  const maxBytes = input.maxBytes ?? DEFAULT_MAX_PRINTER_FILE_BYTES
  if (
    typeof maxBytes !== 'number' ||
    !Number.isSafeInteger(maxBytes) ||
    maxBytes <= 0
  ) {
    return {
      ok: false,
      code: 'invalid-max-bytes',
      reason: 'Maximum allowed file size must be a positive safe integer.',
    }
  }

  if (
    typeof input.sizeBytes !== 'number' ||
    !Number.isSafeInteger(input.sizeBytes) ||
    input.sizeBytes <= 0
  ) {
    return {
      ok: false,
      code: 'invalid-size-bytes',
      reason: 'File size must be a positive safe integer in bytes.',
    }
  }

  if (input.sizeBytes > maxBytes) {
    return {
      ok: false,
      code: 'file-too-large',
      reason: `File size ${input.sizeBytes} exceeds maximum allowed ${maxBytes} bytes.`,
    }
  }

  if (
    typeof input.sha256 !== 'string' ||
    !SHA256_HEX_PATTERN.test(input.sha256)
  ) {
    return {
      ok: false,
      code: 'invalid-sha256',
      reason: 'SHA-256 checksum must be a 64-character hexadecimal string.',
    }
  }

  return {
    ok: true,
    file: {
      path: pathResult.path,
      extension: pathResult.extension,
      sizeBytes: input.sizeBytes,
      sha256: input.sha256.toLowerCase(),
      autoStart: false,
      storeOnly: true,
    },
  }
}

export type MachineQueueStatus = 'held' | 'dispatched' | 'cancelled'

export type MachineQueueScope = {
  farmId: string
  printerId: string
}

export type MachineQueueItem = {
  id: string
  farmId: string
  printerId: string
  path: string
  extension: AllowedPrinterFileExtension
  sizeBytes: number
  sha256: string
  status: MachineQueueStatus
  position: number | null
  autoStart: false
  storeOnly: true
  requestedBy: string | null
  bedEmptyConfirmed: boolean
  authorizedBy: string | null
  createdAt: string
  dispatchedAt: string | null
  cancelledAt: string | null
}

export type EnqueueMachineQueueItemInput = PrinterFileUploadInput & {
  requestedBy?: string | undefined
}

export type DispatchAuthorizationInput = {
  farmId: string
  printerId: string
  operatorUserId: string
  bedEmptyConfirmed: boolean
}

export type MachineQueueErrorCode =
  | PrinterFileUploadErrorCode
  | 'invalid-scope'
  | 'invalid-operator'
  | 'not-found'
  | 'invalid-state'
  | 'invalid-reorder'
  | 'bed-not-confirmed'

export type MachineQueueResult<T> =
  | ({ ok: true } & T)
  | {
      ok: false
      code: MachineQueueErrorCode
      reason: string
    }

export type MachineQueueStoreOptions = {
  idGenerator?: (() => string) | undefined
  now?: (() => string) | undefined
}

function isValidIdentifier(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value === value.trim() &&
    !CONTROL_CHAR_PATTERN.test(value)
  )
}

function scopeKey(scope: MachineQueueScope): string {
  return JSON.stringify([scope.farmId, scope.printerId])
}

function cloneItem(item: MachineQueueItem): MachineQueueItem {
  return { ...item }
}

export class MachineQueueStore {
  private readonly itemsByScope = new Map<string, MachineQueueItem[]>()
  private readonly itemsById = new Map<string, MachineQueueItem>()
  private readonly idGenerator: () => string
  private readonly now: () => string

  constructor(options: MachineQueueStoreOptions = {}) {
    this.idGenerator = options.idGenerator ?? randomUUID
    this.now = options.now ?? (() => new Date().toISOString())
  }

  enqueue(
    scope: MachineQueueScope,
    input: EnqueueMachineQueueItemInput,
  ): MachineQueueResult<{ item: MachineQueueItem }> {
    if (
      !isValidIdentifier(scope.farmId) ||
      !isValidIdentifier(scope.printerId)
    ) {
      return {
        ok: false,
        code: 'invalid-scope',
        reason: 'Both farmId and printerId must be non-empty identifiers.',
      }
    }

    if (
      input.requestedBy !== undefined &&
      !isValidIdentifier(input.requestedBy)
    ) {
      return {
        ok: false,
        code: 'invalid-operator',
        reason: 'requestedBy must be a non-empty identifier when provided.',
      }
    }

    const validated = validatePrinterFileUpload(input)
    if (!validated.ok) {
      return validated
    }

    const key = scopeKey(scope)
    let scopedItems = this.itemsByScope.get(key)
    if (!scopedItems) {
      scopedItems = []
      this.itemsByScope.set(key, scopedItems)
    }

    const heldCount = scopedItems.filter(
      (item) => item.status === 'held',
    ).length
    const item: MachineQueueItem = {
      id: this.idGenerator(),
      farmId: scope.farmId,
      printerId: scope.printerId,
      path: validated.file.path,
      extension: validated.file.extension,
      sizeBytes: validated.file.sizeBytes,
      sha256: validated.file.sha256,
      status: 'held',
      position: heldCount,
      autoStart: false,
      storeOnly: true,
      requestedBy: input.requestedBy ?? null,
      bedEmptyConfirmed: false,
      authorizedBy: null,
      createdAt: this.now(),
      dispatchedAt: null,
      cancelledAt: null,
    }

    scopedItems.push(item)
    this.itemsById.set(item.id, item)

    return { ok: true, item: cloneItem(item) }
  }

  list(
    scope: MachineQueueScope,
    options?: { status?: MachineQueueStatus | undefined },
  ): MachineQueueItem[] {
    if (
      !isValidIdentifier(scope.farmId) ||
      !isValidIdentifier(scope.printerId)
    ) {
      return []
    }

    const scopedItems = this.itemsByScope.get(scopeKey(scope))
    if (!scopedItems) {
      return []
    }

    const held = scopedItems
      .filter((item) => item.status === 'held')
      .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    const inactive = scopedItems.filter((item) => item.status !== 'held')
    const ordered = [...held, ...inactive]

    const filtered = options?.status
      ? ordered.filter((item) => item.status === options.status)
      : ordered

    return filtered.map(cloneItem)
  }

  get(scope: MachineQueueScope, itemId: string): MachineQueueItem | undefined {
    if (
      !isValidIdentifier(scope.farmId) ||
      !isValidIdentifier(scope.printerId)
    ) {
      return undefined
    }
    const item = this.itemsById.get(itemId)
    if (
      !item ||
      item.farmId !== scope.farmId ||
      item.printerId !== scope.printerId
    ) {
      return undefined
    }
    return cloneItem(item)
  }

  reorder(
    scope: MachineQueueScope,
    orderedItemIds: readonly string[],
  ): MachineQueueResult<{ items: MachineQueueItem[] }> {
    if (
      !isValidIdentifier(scope.farmId) ||
      !isValidIdentifier(scope.printerId)
    ) {
      return {
        ok: false,
        code: 'invalid-scope',
        reason: 'Both farmId and printerId must be non-empty identifiers.',
      }
    }

    const scopedItems = this.itemsByScope.get(scopeKey(scope)) ?? []
    const heldItems = scopedItems.filter((item) => item.status === 'held')
    const heldById = new Map(heldItems.map((item) => [item.id, item]))

    if (orderedItemIds.length !== heldItems.length) {
      return {
        ok: false,
        code: 'invalid-reorder',
        reason:
          'Reorder list must contain every held item in the printer queue exactly once.',
      }
    }

    const seen = new Set<string>()
    const reordered: MachineQueueItem[] = []
    for (const id of orderedItemIds) {
      if (seen.has(id)) {
        return {
          ok: false,
          code: 'invalid-reorder',
          reason: `Duplicate queue item id in reorder list: ${id}.`,
        }
      }
      const item = heldById.get(id)
      if (!item) {
        return {
          ok: false,
          code: 'invalid-reorder',
          reason: `Item ${id} is not a held item in this printer queue.`,
        }
      }
      seen.add(id)
      reordered.push(item)
    }

    reordered.forEach((item, index) => {
      item.position = index
    })

    return { ok: true, items: reordered.map(cloneItem) }
  }

  cancel(
    scope: MachineQueueScope,
    itemId: string,
  ): MachineQueueResult<{ item: MachineQueueItem }> {
    if (
      !isValidIdentifier(scope.farmId) ||
      !isValidIdentifier(scope.printerId)
    ) {
      return {
        ok: false,
        code: 'invalid-scope',
        reason: 'Both farmId and printerId must be non-empty identifiers.',
      }
    }

    const item = this.itemsById.get(itemId)
    if (
      !item ||
      item.farmId !== scope.farmId ||
      item.printerId !== scope.printerId
    ) {
      return {
        ok: false,
        code: 'not-found',
        reason: `Queue item ${itemId} was not found for this farm and printer.`,
      }
    }

    if (item.status !== 'held') {
      return {
        ok: false,
        code: 'invalid-state',
        reason: `Cannot cancel queue item in '${item.status}' state.`,
      }
    }

    item.status = 'cancelled'
    item.position = null
    item.cancelledAt = this.now()
    this.compactHeldPositions(scope)

    return { ok: true, item: cloneItem(item) }
  }

  authorizeDispatch(
    itemId: string,
    authorization: DispatchAuthorizationInput,
  ): MachineQueueResult<{ item: MachineQueueItem }> {
    if (
      !isValidIdentifier(authorization.farmId) ||
      !isValidIdentifier(authorization.printerId)
    ) {
      return {
        ok: false,
        code: 'invalid-scope',
        reason: 'Both farmId and printerId must be non-empty identifiers.',
      }
    }

    if (!isValidIdentifier(authorization.operatorUserId)) {
      return {
        ok: false,
        code: 'invalid-operator',
        reason: 'operatorUserId must be a non-empty identifier.',
      }
    }

    const item = this.itemsById.get(itemId)
    if (
      !item ||
      item.farmId !== authorization.farmId ||
      item.printerId !== authorization.printerId
    ) {
      return {
        ok: false,
        code: 'not-found',
        reason: `Queue item ${itemId} was not found for this farm and printer.`,
      }
    }

    if (item.status !== 'held') {
      return {
        ok: false,
        code: 'invalid-state',
        reason: `Cannot authorize dispatch for queue item in '${item.status}' state.`,
      }
    }

    if (authorization.bedEmptyConfirmed !== true) {
      return {
        ok: false,
        code: 'bed-not-confirmed',
        reason:
          'Explicit operator confirmation that the build bed is empty is required before dispatch.',
      }
    }

    item.status = 'dispatched'
    item.position = null
    item.bedEmptyConfirmed = true
    item.authorizedBy = authorization.operatorUserId
    item.dispatchedAt = this.now()
    this.compactHeldPositions({
      farmId: item.farmId,
      printerId: item.printerId,
    })

    return { ok: true, item: cloneItem(item) }
  }

  private compactHeldPositions(scope: MachineQueueScope): void {
    const scopedItems = this.itemsByScope.get(scopeKey(scope))
    if (!scopedItems) return
    const held = scopedItems
      .filter((item) => item.status === 'held')
      .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
    held.forEach((item, index) => {
      item.position = index
    })
  }
}
