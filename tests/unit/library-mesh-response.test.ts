import { describe, expect, it } from 'vitest'
import { readBoundedMeshResponse } from '../../apps/farm/app/utils/library-mesh-response.ts'

const limit = 1_048_576
const signal = () => new AbortController().signal

function streamResponse(chunks: Uint8Array[], headers?: HeadersInit) {
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk)
        controller.close()
      },
    }),
    { headers },
  )
}

describe('readBoundedMeshResponse', () => {
  it('accepts exactly the byte limit and rejects one byte more despite a deceptive header', async () => {
    const text = `"${'a'.repeat(limit - 2)}"`
    expect(await readBoundedMeshResponse(new Response(text), signal())).toBe(
      'a'.repeat(limit - 2),
    )
    await expect(
      readBoundedMeshResponse(
        new Response(`${text} `, { headers: { 'content-length': '1' } }),
        signal(),
      ),
    ).rejects.toThrow('Mesh response rejected')
  })

  it('decodes multibyte characters split across chunks and counts their bytes', async () => {
    const encoded = new TextEncoder().encode('{"value":"😀"}')
    expect(
      await readBoundedMeshResponse(
        streamResponse([encoded.slice(0, 11), encoded.slice(11)]),
        signal(),
      ),
    ).toEqual({ value: '😀' })
    const text = `"${'é'.repeat(limit / 2)}"`
    await expect(
      readBoundedMeshResponse(new Response(text), signal()),
    ).rejects.toThrow()
  })

  it.each([
    new Uint8Array([0x22, 0xff, 0x22]),
    new Uint8Array([0x22, 0xe2, 0x82]),
  ])('rejects invalid or truncated UTF-8', async (bytes) => {
    await expect(
      readBoundedMeshResponse(streamResponse([bytes]), signal()),
    ).rejects.toThrow('Mesh response rejected')
  })

  it('accepts the full geometry count and releases the completed stream', async () => {
    const mesh = {
      vertices: Array.from({ length: 6144 }, () => [1, 2, 3]),
      triangles: Array.from({ length: 2048 }, () => [0, 1, 2]),
    }
    const response = new Response(JSON.stringify(mesh))
    expect(await readBoundedMeshResponse(response, signal())).toEqual(mesh)
    expect(response.body?.locked).toBe(false)
  })

  it('rejects ambiguous JSON without returning parser details', async () => {
    await expect(
      readBoundedMeshResponse(new Response('{"x":1,"x":2}'), signal()),
    ).rejects.toThrow('Mesh response rejected')
  })

  it('aborts a hanging stream, cancels it and releases its lock', async () => {
    let cancelled = false
    const body = new ReadableStream<Uint8Array>({
      cancel() {
        cancelled = true
      },
    })
    const controller = new AbortController()
    const reading = readBoundedMeshResponse(
      new Response(body),
      controller.signal,
    )
    controller.abort()
    await expect(reading).rejects.toThrow('Mesh response rejected')
    expect(cancelled).toBe(true)
    expect(body.locked).toBe(false)
  })

  it('rejects a signal already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(
      readBoundedMeshResponse(new Response('{}'), controller.signal),
    ).rejects.toThrow()
  })
})
