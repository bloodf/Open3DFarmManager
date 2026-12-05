import { parseBoundedJson } from '../../../../packages/farm-protocol/src/json.ts'

const MAX_RESPONSE_SIZE = 1_048_576

/** Reads untrusted mesh JSON; callers must validate the returned value. */
export async function readBoundedMeshResponse(
  response: Response,
  signal: AbortSignal,
): Promise<unknown> {
  if (signal.aborted || !response.body)
    throw new Error('Mesh response rejected')

  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const chunks: string[] = []
  let bytes = 0
  let units = 0
  let complete = false
  let onAbort: () => void = () => {}
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(new Error('Mesh response rejected'))
    signal.addEventListener('abort', onAbort, { once: true })
  })

  try {
    if (signal.aborted) throw new Error('Mesh response rejected')
    while (true) {
      const result = await Promise.race([reader.read(), aborted])
      if (result.done) break
      bytes += result.value.byteLength
      if (bytes > MAX_RESPONSE_SIZE) throw new Error('Mesh response rejected')
      const chunk = decoder.decode(result.value, { stream: true })
      units += chunk.length
      if (units > MAX_RESPONSE_SIZE) throw new Error('Mesh response rejected')
      chunks.push(chunk)
    }
    const tail = decoder.decode()
    units += tail.length
    if (units > MAX_RESPONSE_SIZE || signal.aborted)
      throw new Error('Mesh response rejected')
    chunks.push(tail)
    const parsed = parseBoundedJson(chunks.join(''), {
      maxBytes: MAX_RESPONSE_SIZE,
      maxDepth: 32,
      maxValues: 100_000,
      maxStringChars: MAX_RESPONSE_SIZE,
    })
    complete = true
    return parsed
  } catch {
    throw new Error('Mesh response rejected')
  } finally {
    signal.removeEventListener('abort', onAbort)
    if (!complete) void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
