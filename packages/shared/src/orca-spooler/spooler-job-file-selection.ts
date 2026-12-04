// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030

export const spoolerJobFolders = Object.freeze([
  '/',
  '/cache',
  '/model',
  '/sdcard',
  '/sdcard/cache',
  '/sdcard/model',
] as const)
export type SpoolerJobFolder = (typeof spoolerJobFolders)[number]

export type SpoolerJob = Readonly<{
  file?: string | null | undefined
  name?: string | null | undefined
}>

export type SpoolerJobListing = Readonly<{ folder: SpoolerJobFolder }> &
  (
    | Readonly<{ kind: 'listed'; bytes: Uint8Array }>
    | Readonly<{ kind: 'unavailable' }>
  )

export type SpoolerJobSelection =
  | { kind: 'found'; path: string }
  | { kind: 'not-found' }
  | { kind: 'refused'; reason: 'job-size' | 'listing-order' }
  | {
      kind: 'refused'
      reason: 'listing-size' | 'total-listing-size' | 'listing-entry-count'
      folder: SpoolerJobFolder
    }

export const spoolerJobSelectionLimits = Object.freeze({
  jobFieldCodeUnits: 4096,
  listingBytes: 4 * 1024 * 1024,
  totalListingBytes: 16 * 1024 * 1024,
  listingEntries: 100_000,
})

function basename(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

export function spoolerJobNames({
  file = '',
  name = '',
}: SpoolerJob): string[] {
  const names = file?.toLowerCase().endsWith('.3mf') ? [basename(file)] : []
  if (name) names.push(`${name}.gcode.3mf`, `${name}.3mf`)
  return names
    .filter((candidate) => /[^.]/u.test(candidate))
    .map((candidate) => candidate.toLowerCase())
}

// Python splitlines() and strip() include different sets of Unicode whitespace.
const lineBreak = /\r\n|[\n\r\v\f\u001c-\u001e\u0085\u2028\u2029]/gu
const blankLine =
  /^[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]*$/u

/** Supply every folder in spoolerJobFolders order. Mark failed lookups unavailable. */
export function selectSpoolerJobFile(
  job: SpoolerJob,
  listings: readonly SpoolerJobListing[],
): SpoolerJobSelection {
  const limits = spoolerJobSelectionLimits
  if (
    (job.file?.length ?? 0) > limits.jobFieldCodeUnits ||
    (job.name?.length ?? 0) > limits.jobFieldCodeUnits
  ) {
    return { kind: 'refused', reason: 'job-size' }
  }

  const wanted = spoolerJobNames(job)
  if (!wanted.length) return { kind: 'not-found' }
  if (
    listings.length !== spoolerJobFolders.length ||
    spoolerJobFolders.some(
      (folder, index) => listings[index]?.folder !== folder,
    )
  ) {
    return { kind: 'refused', reason: 'listing-order' }
  }

  // Python decodes with replacement and retains an initial BOM as part of the filename.
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true })
  let totalBytes = 0
  let totalEntries = 0
  for (const listing of listings) {
    if (listing.kind === 'unavailable') continue
    const { folder, bytes } = listing
    if (bytes.byteLength > limits.listingBytes)
      return { kind: 'refused', reason: 'listing-size', folder }
    totalBytes += bytes.byteLength
    if (totalBytes > limits.totalListingBytes)
      return { kind: 'refused', reason: 'total-listing-size', folder }

    const found = new Map<string, string>()
    // The source keeps the last spelling for each case-insensitive basename.
    const contents = decoder.decode(bytes)
    let lineStart = 0
    function readEntry(line: string): void {
      if (blankLine.test(line)) return
      const base = basename(line)
      const key = base.toLowerCase()
      if (wanted.includes(key)) found.set(key, base)
    }

    for (const separator of contents.matchAll(lineBreak)) {
      if (++totalEntries > limits.listingEntries)
        return { kind: 'refused', reason: 'listing-entry-count', folder }
      readEntry(contents.slice(lineStart, separator.index))
      lineStart = separator.index + separator[0].length
    }
    if (lineStart < contents.length) {
      if (++totalEntries > limits.listingEntries)
        return { kind: 'refused', reason: 'listing-entry-count', folder }
      readEntry(contents.slice(lineStart))
    }

    for (const name of wanted) {
      const match = found.get(name)
      if (match !== undefined)
        return { kind: 'found', path: folder.replace(/\/$/u, '') + '/' + match }
    }
  }
  return { kind: 'not-found' }
}
