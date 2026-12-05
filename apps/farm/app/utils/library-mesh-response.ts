import { parseBoundedJson } from '../../../../packages/farm-protocol/src/json.ts'

const MAX_RESPONSE_SIZE = 1_048_576

/** Reads untrusted mesh JSON; callers must validate the returned value. */
export async function readBoundedMeshResponse(
  response: Response,
  signal: AbortSignal,
  maxBytes = MAX_RESPONSE_SIZE,
): Promise<unknown> {
  if (
    !Number.isSafeInteger(maxBytes) ||
    maxBytes < 1 ||
    maxBytes > MAX_RESPONSE_SIZE
  )
    throw new Error('Mesh response rejected')
  const reject = () => {
    void response.body?.cancel().catch(() => {})
    throw new Error('Mesh response rejected')
  }
  const declared = response.headers.get('content-length')
  if (
    declared !== null &&
    (!/^\d+$/.test(declared) || Number(declared) > maxBytes)
  )
    return reject()
  if (signal.aborted || !response.body) return reject()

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
      if (bytes > maxBytes) throw new Error('Mesh response rejected')
      const chunk = decoder.decode(result.value, { stream: true })
      units += chunk.length
      if (units > maxBytes) throw new Error('Mesh response rejected')
      chunks.push(chunk)
    }
    const tail = decoder.decode()
    units += tail.length
    if (units > maxBytes || signal.aborted)
      throw new Error('Mesh response rejected')
    chunks.push(tail)
    const parsed = parseBoundedJson(chunks.join(''), {
      maxBytes,
      maxDepth: 32,
      maxValues: 100_000,
      maxStringChars: maxBytes,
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
