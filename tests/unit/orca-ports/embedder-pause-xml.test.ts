// SPDX-License-Identifier: GPL-3.0-only
// Behavioral port of bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee.
import { describe, expect, it } from 'vitest'
import { gcode_xml, mode_tag } from '../../../packages/shared/src/orca-embedder/embedder-pause-xml'

describe('Embedder pause XML', () => {
  it('chooses a new plate mode and handles absent files', () => {
    expect(mode_tag(1)).toBe('<mode value="SingleExtruder"/>')
    expect(mode_tag(0)).toBe('<mode value="MultiExtruder"/>')
    expect(gcode_xml(null, 1, [])).toEqual({ kind: 'success', text: null })
    expect(gcode_xml(null, 2, [[0.2, 'Embedder: insert']], mode_tag(1))).toEqual({ kind: 'success', text: '<?xml version="1.0" encoding="utf-8"?>\n<custom_gcodes_per_layer>\n<plate>\n<plate_info id="2"/>\n<layer top_z="0.2" type="1" extruder="1" color="" extra="Embedder: insert" gcode=""/>\n<mode value="SingleExtruder"/>\n</plate>\n</custom_gcodes_per_layer>\n' })
  })
  it('replaces owned entries, sorts stably, and retains the original mode and other plates', () => {
    const xml = '<custom_gcodes_per_layer><plate><plate_info id="1"/><layer extra="manual"/><layer top_z="2" extra="keep"/><layer top_z="1" extra="Embedder: old"/><mode value="original"/></plate>  <plate>other</plate></custom_gcodes_per_layer>'
    expect(gcode_xml(xml, 1, [[2, 'Embedder: new']])).toEqual({ kind: 'success', text: '<custom_gcodes_per_layer><plate>\n<plate_info id="1"/>\n<layer extra="manual"/>\n<layer top_z="2" extra="keep"/>\n<layer top_z="2" type="1" extruder="1" color="" extra="Embedder: new" gcode=""/>\n<mode value="original"/>\n</plate>\n<plate>other</plate></custom_gcodes_per_layer>' })
  })
  it('drops empty plates, including implicit plate one, and touches only the first match', () => {
    expect(gcode_xml('<plate><layer extra="Embedder: old"/></plate>\n<plate><plate_info id="1"/></plate>', 1, [])).toEqual({ kind: 'success', text: '<plate><plate_info id="1"/></plate>' })
    expect(gcode_xml('unchanged', 3, [])).toEqual({ kind: 'success', text: 'unchanged' })
  })
  it('decodes entity-escaped ownership and escapes new text using quoteattr rules', () => {
    expect(gcode_xml('<plate><plate_info id="&#49;"/><layer extra="Embedder&#58; old"/></plate>', 1, [[1, 'a"b&<\n']])).toEqual({ kind: 'success', text: `<plate>\n<plate_info id="1"/>\n<layer top_z="1" type="1" extruder="1" color="" extra='a"b&amp;&lt;&#10;' gcode=""/>\n<mode value="MultiExtruder"/>\n</plate>\n` })
  })
  it('returns typed refusals for invalid, oversized and unsupported inputs', () => {
    expect(gcode_xml(null, 1, [[1, '\u0000']])).toEqual({ kind: 'refusal', code: 'invalid_input' })
    expect(gcode_xml('\ud800', 1, [])).toEqual({ kind: 'refusal', code: 'invalid_input' })
    expect(gcode_xml(null, 1, [[1, 'x']], '<evil/>')).toEqual({ kind: 'refusal', code: 'invalid_input' })
    expect(gcode_xml('no root', 1, [[1, 'x']])).toEqual({ kind: 'refusal', code: 'xml_layout' })
    expect(gcode_xml(null, 1, [[Infinity, 'x']])).toEqual({ kind: 'refusal', code: 'invalid_input' })
    expect(gcode_xml('x'.repeat(1_000_001), 1, [])).toEqual({ kind: 'refusal', code: 'input_limit' })
    expect(gcode_xml('<plate extra="&copy;"/>', 1, [])).toEqual({ kind: 'refusal', code: 'unsupported_entity' })
  })
})
