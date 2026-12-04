// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/u1control@9a3e3e0f612c34488e9dee7792e705d7a7335bee

export interface U1TimelapseVideo {
  path: string
  file: string
  name: string
  size: number | null
  modified: number | null
  cover: string | null
  pictures: string[]
}

const pictureExtension = /\.(?:jpg|jpeg)$/i
export const U1_TIMELAPSE_COVER_MAX = 1024 * 1024

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' ? value : null
}

/** Normalize a Moonraker flat timelapse listing; sizes are bytes and times remain unchanged. */
export function timelapseVideos(listing: unknown): U1TimelapseVideo[] {
  const files = new Map<string, Record<string, unknown>>()
  for (const entry of Array.isArray(listing) ? listing : []) {
    if (!record(entry) || typeof entry.path !== 'string') continue
    if (entry.path.split('/').every((part) => part && !part.startsWith('.')))
      files.set(entry.path, entry)
  }
  // Python sorts strings by Unicode code point, unlike JavaScript's UTF-16 sort.
  const compare = (a: string, b: string): number => {
    const left = Array.from(a, (c) => c.codePointAt(0) ?? 0)
    const right = Array.from(b, (c) => c.codePointAt(0) ?? 0)
    for (let i = 0; i < Math.min(left.length, right.length); i++) {
      if (left[i] !== right[i]) return left[i]! - right[i]!
    }
    return left.length - right.length
  }
  const paths = [...files.keys()].sort(compare)
  const videos = paths.filter((path) => path.toLowerCase().endsWith('.mp4'))
  const owners = new Map<string, string | null>()
  for (const video of videos) {
    const stem = video.slice(0, -4)
    owners.set(stem, owners.has(stem) ? null : video)
  }
  const pictures = new Map(
    videos.map((video) => [video, [[], []] as [string[], string[]]]),
  )
  for (const path of paths) {
    if (!pictureExtension.test(path)) continue
    const stem = path.slice(0, path.lastIndexOf('.'))
    const exact = owners.get(stem)
    const cover = stem.endsWith('_cover')
      ? owners.get(stem.slice(0, -6))
      : undefined
    if (exact) pictures.get(exact)?.[1].push(`timelapse/${path}`)
    else if (cover) pictures.get(cover)?.[0].push(`timelapse/${path}`)
  }
  return videos
    .map((video) => {
      const file = video.slice(video.lastIndexOf('/') + 1)
      const stem = file.slice(0, -4)
      const paired = pictures.get(video)?.flat() ?? []
      const entry = files.get(video)
      return {
        path: `timelapse/${video}`,
        file,
        name: /^(.+)_\p{Decimal_Number}{14}$/u.exec(stem)?.[1] ?? stem,
        size: numberOrNull(entry?.size),
        modified: numberOrNull(entry?.modified),
        cover: paired[0] ?? null,
        pictures: paired,
      }
    })
    .sort((a, b) => (b.modified || 0) - (a.modified || 0))
}

/** Validate a cover path and encode the JPEG bytes returned by a size-limited reader. */
export async function timelapseCover(
  path: string,
  read: (path: string, maxBytes: number) => Promise<Uint8Array>,
): Promise<string> {
  const trimmed = path.trim().replace(/^\/+|\/+$/g, '')
  const parts = trimmed.split('/').filter((part) => part !== '' && part !== '.')
  if (parts[0] !== 'timelapse' || parts.includes('..'))
    throw new Error('bad path')
  const normalized = parts.join('/')
  if (!pictureExtension.test(normalized))
    throw new Error('not time-lapse picture')
  const data = await read(normalized, U1_TIMELAPSE_COVER_MAX)
  if (data.length > U1_TIMELAPSE_COVER_MAX) throw new Error('cover too large')
  if (data[0] !== 0xff || data[1] !== 0xd8) throw new Error('not JPEG picture')
  let binary = ''
  for (const byte of data) binary += String.fromCharCode(byte)
  return `data:image/jpeg;base64,${btoa(binary)}`
}
