// SPDX-License-Identifier: GPL-3.0-only
import { describe, expect, it } from 'vitest'
import { parseMulticolorReport } from '../../../packages/shared/src/orca-kobra/kobra-ace-multicolor-report'

describe('parseMulticolorReport', () => {
  it('preserves boxes and normalizes the model', () => {
    const box = { id: 2, humidity: 37, slots: [{ color: 'abc' }], future: 9 }
    const report = parseMulticolorReport({
      data: { multi_color_box: [box], head_tools_model: ' 2.5 ' },
    })
    expect(report).toEqual({
      failed: false,
      boxes: [box],
      head_tools_model: 2.5,
    })
    expect(report.boxes[0]).not.toBe(box)
    expect(report.boxes[0]?.slots).toBe(box.slots)
  })
  it('handles failed, invalid and absent envelopes', () => {
    const empty = { failed: false, boxes: [], head_tools_model: null }
    expect(parseMulticolorReport(null)).toEqual(empty)
    expect(parseMulticolorReport({ state: 'failed', data: [1, 2] })).toEqual({
      ...empty,
      failed: true,
    })
    expect(parseMulticolorReport({ data: [] })).toEqual(empty)
    expect(parseMulticolorReport({ data: {} })).toEqual(empty)
    expect(parseMulticolorReport({ data: { multi_color_box: {} } })).toEqual(
      empty,
    )
  })
  it('keeps source number defaults and boundaries', () => {
    for (const [input, expected] of [
      [0, 0],
      [true, 1],
      ['-1.25e2', -125],
      ['1_000', 1000],
      ['', null],
      ['0x10', null],
      ['Infinity', null],
      [[], null],
    ] as const) {
      expect(
        parseMulticolorReport({ data: { head_tools_model: input } })
          .head_tools_model,
      ).toBe(expected)
    }
  })
  it('copies pair sequences and rejects malformed box entries', () => {
    expect(
      parseMulticolorReport({ data: { multi_color_box: [[['id', 3]]] } }).boxes,
    ).toEqual([{ id: 3 }])
    expect(() =>
      parseMulticolorReport({ data: { multi_color_box: [null] } }),
    ).toThrow(TypeError)
    expect(() =>
      parseMulticolorReport({ data: { multi_color_box: [[['id']]] } }),
    ).toThrow(TypeError)
  })
})
