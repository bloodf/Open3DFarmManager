import { describe, expect, it } from 'vitest'
import {
  StrictXmlReader,
  XmlStrictError,
} from '../../packages/shared/src/print-file/xml-strict'

async function read(value: string, limit: number) {
  const bytes = new TextEncoder().encode(`<r a="${value}"/>`)
  const reader = await StrictXmlReader.open(
    bytes,
    {
      limits: { maxDepth: 4, maxAttributes: 4, maxAttributeValueBytes: limit },
    },
    async () => {},
  )
  return reader.next()
}

describe('raw XML attribute reference budget', () => {
  it.each([
    ['&amp;', '&'],
    ['&#65;', 'A'],
    ['&#x41;', 'A'],
    ['&#00065;', 'A'],
    ['&#x00041;', 'A'],
  ])('accepts %s exactly at its byte limit', async (raw, decoded) => {
    const event = await read(raw, raw.length)
    expect(event?.kind).toBe('start')
    if (event?.kind !== 'start') throw new Error('Expected start event')
    expect(event.attributes[0]?.value).toBe(decoded)
    await expect(read(raw, raw.length - 1)).rejects.toMatchObject({
      code: 'limit-exceeded',
    })
    await expect(read(`x${raw}`, raw.length)).rejects.toMatchObject({
      code: 'limit-exceeded',
    })
  })

  it('counts literal UTF-8 bytes at the boundary', async () => {
    const event = await read('é12', 4)
    expect(event?.kind).toBe('start')
    if (event?.kind !== 'start') throw new Error('Expected start event')
    expect(event.attributes[0]?.value).toBe('é12')
    await expect(read('é123', 4)).rejects.toMatchObject({
      code: 'limit-exceeded',
    })
  })

  it('stops long leading-zero references at the configured limit', async () => {
    await expect(
      read('&#00000000000000000000000000000065;', 8),
    ).rejects.toMatchObject({
      code: 'limit-exceeded',
    })
  })

  it.each([
    '&#;',
    '&#x;',
    '&#12x;',
    '&#0;',
    '&#xD800;',
    '&#1114112;',
    '&unknown;',
  ])('still rejects invalid reference %s', async (raw) => {
    await expect(read(raw, 32)).rejects.toBeInstanceOf(XmlStrictError)
    await expect(read(raw, 32)).rejects.toMatchObject({ code: 'malformed-xml' })
  })
})
