// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest'
import {
  FileListRequest,
  FileListResponse,
  PrinterFile,
} from '../../packages/farm-protocol/src/file-list.ts'

const literal = {
  type: 'files.list.result',
  request_id: 'request_1',
  printer_key: 'printer_1',
  ok: true,
  files: [
    {
      name: 'sample.3mf',
      size: 1234,
      modified: 1700000,
      estimatedTime: 3723,
      layers: 218,
    },
    { name: 'sample.gcode', size: 500, modified: 1700000.001 },
  ],
}

describe('Kobra file list wire contract', () => {
  it('parses the literal request, result and unauthorized reply unchanged', () => {
    const request = {
      type: 'files.list',
      request_id: 'request_1',
      printer_key: 'printer_1',
    }
    expect(FileListRequest.parse(request)).toEqual(request)
    expect(FileListResponse.parse(literal)).toEqual(literal)
    const refused = {
      type: 'files.list.result',
      request_id: 'request_1',
      printer_key: 'printer_1',
      ok: false,
      reason: 'unauthorized',
    }
    expect(FileListResponse.parse(refused)).toEqual(refused)
  })

  it('keeps rows without layers valid and zero as a value', () => {
    expect(
      PrinterFile.parse({ name: 'old.gcode', size: 1, modified: 2 }),
    ).toEqual({ name: 'old.gcode', size: 1, modified: 2 })
    expect(
      PrinterFile.parse({ name: 'z.gcode', size: 0, modified: 0, layers: 0 })
        .layers,
    ).toBe(0)
    expect(
      PrinterFile.parse({
        name: 'big.gcode',
        size: 0,
        modified: 0,
        layers: Number.MAX_SAFE_INTEGER,
      }).layers,
    ).toBe(Number.MAX_SAFE_INTEGER)
  })

  it.each([
    ['fractional', 1.5],
    ['negative', -1],
    ['unsafe', Number.MAX_SAFE_INTEGER + 1],
    ['infinite', Number.POSITIVE_INFINITY],
    ['NaN', Number.NaN],
    ['string', '218'],
    ['null', null],
  ])('rejects %s layers', (_label, layers) => {
    expect(
      PrinterFile.safeParse({ name: 'a.gcode', size: 0, modified: 0, layers })
        .success,
    ).toBe(false)
  })

  it('stays strict for unknown row, request and result fields', () => {
    expect(
      PrinterFile.safeParse({
        name: 'a.gcode',
        size: 0,
        modified: 0,
        layerCount: 1,
      }).success,
    ).toBe(false)
    expect(
      FileListRequest.safeParse({
        type: 'files.list',
        request_id: 'request_1',
        printer_key: 'printer_1',
        previews: true,
      }).success,
    ).toBe(false)
    expect(
      FileListResponse.safeParse({ ...literal, details: true }).success,
    ).toBe(false)
    expect(
      FileListResponse.safeParse({
        ...literal,
        files: Array.from({ length: 201 }, (_, i) => ({
          name: `${i}.gcode`,
          size: 0,
          modified: 0,
          layers: 1,
        })),
      }).success,
    ).toBe(false)
  })
})
