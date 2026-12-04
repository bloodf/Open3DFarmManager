// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee
// https://github.com/bloodf/embedder/blob/cd06ce1b4120f8e991b632108892edbef760eaee/src/embedder/session.py
// See third_party/orca-ports/embedder-export-stem/NOTICE.

export type EmbedderExportStorage =
  | { readonly kind: 'posix' }
  | { readonly kind: 'windows'; readonly folderUnits: number }

export interface EmbedderExportStemInput {
  readonly projectPath: string | null
  readonly storage: EmbedderExportStorage
  readonly timestamp: string
  readonly jobTag: string
  readonly attempt: number
}

export type EmbedderExportStemResult =
  | {
      readonly kind: 'planned'
      readonly stem: string
      readonly filename: string
    }
  | {
      readonly kind: 'refused'
      readonly reason: 'invalid_input' | 'path_too_long'
    }

const maxProjectPathUnits = 32_767
const temporarySuffixUnits = '.12345678.tmp'.length
const copyMarker = '-embedder-'
const copySuffix =
  /^-embedder-\p{Nd}{8}-\p{Nd}{4,6}(?:-[0-9a-f]+)?(?:-\p{Nd}+)?$/u
const whitespace =
  /^[\u0009-\u000D\u001C-\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+|[\u0009-\u000D\u001C-\u0020\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+$/g

function projectStem(path: string): string {
  const name = path.slice(
    Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1,
  )
  const dot = name.lastIndexOf('.')
  let stem = (
    dot > 0 && /[^.]/.test(name.slice(0, dot)) ? name.slice(0, dot) : name
  ).replace(whitespace, '')
  let suffixStart = stem.lastIndexOf(copyMarker)
  while (suffixStart !== -1 && copySuffix.test(stem.slice(suffixStart))) {
    stem = stem.slice(0, suffixStart)
    suffixStart = stem.lastIndexOf(copyMarker)
  }
  // Python removes C0 controls after stripping copy suffixes.
  // eslint-disable-next-line no-control-regex
  return (
    stem.replace(/[\u0000-\u001F]/g, '').replace(whitespace, '') || 'untitled'
  )
}

function fitStem(stem: string, room: number, windows: boolean): string {
  let cut = ''
  for (const character of stem) {
    const codePoint = character.codePointAt(0) ?? 0
    room -= windows
      ? character.length
      : codePoint <= 0x7f
        ? 1
        : codePoint <= 0x7ff
          ? 2
          : codePoint <= 0xffff
            ? 3
            : 4
    if (room < 0) break
    cut += character
  }
  return cut.replace(whitespace, '')
}

/** Plans one filename from caller snapshots. Windows folderUnits includes the trailing separator. */
export function planEmbedderExportStem(
  input: EmbedderExportStemInput,
): EmbedderExportStemResult {
  const { projectPath, storage, timestamp, jobTag, attempt } = input
  const windows = storage.kind === 'windows'
  if (
    (projectPath !== null &&
      (typeof projectPath !== 'string' ||
        projectPath.length > maxProjectPathUnits ||
        /\p{Cs}/u.test(projectPath))) ||
    typeof timestamp !== 'string' ||
    !/^[0-9]{8}-[0-9]{6}$/.test(timestamp) ||
    typeof jobTag !== 'string' ||
    !/^[0-9a-f]{6}$/.test(jobTag) ||
    !Number.isInteger(attempt) ||
    attempt < 1 ||
    attempt > 99 ||
    (windows &&
      (!Number.isSafeInteger(storage.folderUnits) || storage.folderUnits < 1))
  ) {
    return { kind: 'refused', reason: 'invalid_input' }
  }

  const tail = `${copyMarker}${timestamp}-${jobTag}`
  // This ASCII suffix costs the same in UTF-8 and UTF-16 for every collision attempt.
  const reserved = tail.length + '-99.3mf'.length + temporarySuffixUnits
  const limit = windows ? Math.min(255, 259 - storage.folderUnits) : 255
  const room = limit - reserved
  const stem =
    fitStem(projectStem(projectPath ?? ''), room, windows) ||
    (room >= 'untitled'.length ? 'untitled' : '')
  if (!stem) return { kind: 'refused', reason: 'path_too_long' }

  return {
    kind: 'planned',
    stem,
    filename: `${stem}${tail}${attempt === 1 ? '' : `-${attempt}`}.3mf`,
  }
}
