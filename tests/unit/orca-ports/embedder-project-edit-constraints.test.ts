// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee
import { describe, expect, it } from 'vitest'
import {
  CUT_ENTRY,
  DEFAULT_MAX_CHARS,
  DEFAULT_MAX_ELEMENTS,
  GCODES_ENTRY,
  PAUSE_PREFIX,
  PROFILE_ENTRY,
  RANGES_ENTRY,
  extractIndexes,
  extractLayers,
  findChild,
  hasConnectors,
  hasLayerRange,
  iterElements,
  observeEditConstraints,
  parseXml,
  type Bounds,
  type EditConstraints,
  type Layer,
  type ModelSettingsSnapshot,
  type RefusalCode,
  type Result,
} from '../../../packages/shared/src/orca-embedder/embedder-project-edit-constraints'

function expectOk<T>(result: Result<T>): T {
  if (!result.ok)
    throw new Error(`expected success, got ${result.code}: ${result.detail}`)
  return result.value
}

function expectRefusal<T>(result: Result<T>): RefusalCode {
  if (result.ok) throw new Error('expected a refusal')
  return result.code
}

/** `<object>` carries the model object index; `hasLayerRange` is `_has_layer_range`. */
const ranges = (...objects: readonly string[]): string =>
  `<layer_config_ranges>${objects.join('')}</layer_config_ranges>`

const rangeObject = (id: string, optKey: string): string =>
  `<object id="${id}"><option opt_key="${optKey}"/></object>`

const cut = (...objects: readonly string[]): string =>
  `<cut_information>${objects.join('')}</cut_information>`

const gcode = (...plates: readonly string[]): string =>
  `<custom_gcode_per_layer>${plates.join('')}</custom_gcode_per_layer>`

describe('embedder project edit constraints: _indexes', () => {
  it('collects the object indexes whose child test passes', () => {
    const text = ranges(
      rangeObject('1', 'layer_height'),
      rangeObject('2', 'sparse_infill_density'),
    )
    expect(expectOk(extractIndexes(text, hasLayerRange))).toEqual(new Set([1]))
  })

  it('reads an absent entry as no recorded restriction', () => {
    const result = extractIndexes('', hasLayerRange)
    expect(result).toEqual({ ok: true, value: new Set() })
  })

  it('refuses a blank but present document, which upstream parses', () => {
    expect(expectRefusal(extractIndexes('   ', hasLayerRange))).toBe('bad_xml')
    expect(expectRefusal(extractIndexes('\n\t', hasLayerRange))).toBe('bad_xml')
  })

  it('refuses malformed markup instead of reporting an empty set', () => {
    expect(
      expectRefusal(
        extractIndexes('<layer_config_ranges><object id="1">', hasLayerRange),
      ),
    ).toBe('bad_xml')
    expect(expectRefusal(extractIndexes('<a></b>', hasLayerRange))).toBe(
      'bad_xml',
    )
    expect(expectRefusal(extractIndexes('<>', hasLayerRange))).toBe('bad_xml')
    expect(expectRefusal(extractIndexes('<a/><b/>', hasLayerRange))).toBe(
      'bad_xml',
    )
    expect(expectRefusal(extractIndexes('<a b=1/>', hasLayerRange))).toBe(
      'bad_xml',
    )
    expect(
      expectRefusal(extractIndexes('<a b="1" b="2"/>', hasLayerRange)),
    ).toBe('bad_xml')
    expect(expectRefusal(extractIndexes('<a>&nope;</a>', hasLayerRange))).toBe(
      'bad_xml',
    )
    expect(expectRefusal(extractIndexes('<a>&amp</a>', hasLayerRange))).toBe(
      'bad_xml',
    )
    expect(
      expectRefusal(extractIndexes('<!DOCTYPE a><a/>', hasLayerRange)),
    ).toBe('bad_xml')
    expect(
      expectRefusal(extractIndexes('<p:a xmlns:q="u"/>', hasLayerRange)),
    ).toBe('bad_xml')
  })

  it('deduplicates repeated object ids', () => {
    const text = ranges(
      rangeObject('3', 'layer_height'),
      rangeObject('3', 'layer_height'),
    )
    const indexes = expectOk(extractIndexes(text, hasLayerRange))
    expect(indexes).toEqual(new Set([3]))
    expect(indexes.size).toBe(1)
  })

  it('returns a set, so document order does not change the result', () => {
    const forward = expectOk(
      extractIndexes(
        ranges(
          rangeObject('2', 'layer_height'),
          rangeObject('1', 'layer_height'),
        ),
        hasLayerRange,
      ),
    )
    const backward = expectOk(
      extractIndexes(
        ranges(
          rangeObject('1', 'layer_height'),
          rangeObject('2', 'layer_height'),
        ),
        hasLayerRange,
      ),
    )
    expect(forward).toEqual(new Set([1, 2]))
    expect(backward).toEqual(new Set([1, 2]))
  })

  it('tests the child before parsing the id, so a rejected object cannot refuse', () => {
    const text = ranges(
      '<object id="not-a-number"><option opt_key="sparse_infill_density"/></object>',
      rangeObject('4', 'layer_height'),
    )
    expect(expectOk(extractIndexes(text, hasLayerRange))).toEqual(new Set([4]))
  })

  it('refuses an unparsable or missing id on an object that passes the test', () => {
    expect(
      expectRefusal(
        extractIndexes(
          ranges(rangeObject('4.5', 'layer_height')),
          hasLayerRange,
        ),
      ),
    ).toBe('bad_id')
    expect(
      expectRefusal(
        extractIndexes(
          ranges('<object><option opt_key="layer_height"/></object>'),
          hasLayerRange,
        ),
      ),
    ).toBe('bad_id')
    expect(
      expectRefusal(
        extractIndexes(
          ranges(rangeObject('0x10', 'layer_height')),
          hasLayerRange,
        ),
      ),
    ).toBe('bad_id')
    expect(
      expectRefusal(
        extractIndexes(ranges(rangeObject('', 'layer_height')), hasLayerRange),
      ),
    ).toBe('bad_id')
  })

  it('accepts the integer spellings upstream int() accepts', () => {
    const spellings = ['7', ' 7 ', '+7', '1_0']
    const indexes = expectOk(
      extractIndexes(
        ranges(...spellings.map((id) => rangeObject(id, 'layer_height'))),
        hasLayerRange,
      ),
    )
    expect(indexes).toEqual(new Set([7, 10]))
  })

  it('misses namespaced elements exactly as ElementTree does', () => {
    expect(
      expectOk(
        extractIndexes(
          '<layer_config_ranges xmlns="https://example.invalid/ns">' +
            rangeObject('1', 'layer_height') +
            '</layer_config_ranges>',
          hasLayerRange,
        ),
      ),
    ).toEqual(new Set())
    expect(
      expectOk(
        extractIndexes(
          ranges(
            '<object id="1">' +
              '<opt:option xmlns:opt="https://example.invalid/ns" opt_key="layer_height"/>' +
              '</object>',
          ),
          hasLayerRange,
        ),
      ),
    ).toEqual(new Set())
  })

  it('enforces the documented bounds', () => {
    const text = '<a><b/><c/></a>'
    expect(
      expectOk(extractIndexes(text, hasLayerRange, { maxElements: 3 })),
    ).toEqual(new Set())
    expect(
      expectRefusal(extractIndexes(text, hasLayerRange, { maxElements: 2 })),
    ).toBe('too_large')
    expect(
      expectRefusal(
        extractIndexes('<?xml version="1.0"?><a/>', hasLayerRange, {
          maxChars: 5,
        }),
      ),
    ).toBe('too_large')
    expect(DEFAULT_MAX_ELEMENTS).toBe(100_000)
    expect(DEFAULT_MAX_CHARS).toBe(2_000_000)
  })

  it('reports the first refusal in document order', () => {
    const text =
      '<layer_config_ranges>' +
      '<object id="1"><cut_id connectors_cnt="many"/></object>' +
      '<object id="2"><cut_id connectors_cnt="also-many"/></object>' +
      '</layer_config_ranges>'
    const result = extractIndexes(text, hasConnectors)
    expect(result.ok).toBe(false)
    if (!result.ok)
      expect(result.detail).toBe('connectors_cnt is not an integer: many')
  })
})

describe('embedder project edit constraints: _has_layer_range', () => {
  it('matches opt_key="layer_height" at any depth under the object', () => {
    const parsed = expectOk(
      parseXml(
        ranges(
          '<object id="1"><group><option opt_key="layer_height"/></group></object>',
        ),
      ),
    )
    const object = [...iterElements(parsed, 'object')][0]
    expect(object).toBeDefined()
    expect(hasLayerRange(object!)).toEqual({ ok: true, value: true })
  })

  it('rejects any other opt_key and an object with no options', () => {
    const parsed = expectOk(
      parseXml(
        ranges(rangeObject('1', 'sparse_infill_density'), '<object id="2"/>'),
      ),
    )
    const objects = [...iterElements(parsed, 'object')]
    expect(hasLayerRange(objects[0]!)).toEqual({ ok: true, value: false })
    expect(hasLayerRange(objects[1]!)).toEqual({ ok: true, value: false })
  })

  it('rejects a namespaced opt_key attribute', () => {
    const parsed = expectOk(
      parseXml(
        ranges(
          '<object id="1"><option xmlns:k="https://example.invalid/ns" k:opt_key="layer_height"/></object>',
        ),
      ),
    )
    const object = [...iterElements(parsed, 'object')][0]
    expect(hasLayerRange(object!)).toEqual({ ok: true, value: false })
  })
})

describe('embedder project edit constraints: _has_connectors', () => {
  function connectorsOf(inner: string): Result<boolean> {
    const parsed = expectOk(parseXml(cut(`<object id="1">${inner}</object>`)))
    return hasConnectors([...iterElements(parsed, 'object')][0]!)
  }

  it('accepts a direct connectors child', () => {
    expect(
      connectorsOf('<connectors><connector id="0"/></connectors>'),
    ).toEqual({ ok: true, value: true })
  })

  it('short-circuits before parsing connectors_cnt', () => {
    expect(
      connectorsOf('<connectors/><cut_id connectors_cnt="many"/>'),
    ).toEqual({ ok: true, value: true })
  })

  it('accepts a positive connectors_cnt on cut_id', () => {
    expect(connectorsOf('<cut_id connectors_cnt="4"/>')).toEqual({
      ok: true,
      value: true,
    })
    expect(connectorsOf('<cut_id connectors_cnt="+3"/>')).toEqual({
      ok: true,
      value: true,
    })
    expect(connectorsOf('<cut_id connectors_cnt=" 4 "/>')).toEqual({
      ok: true,
      value: true,
    })
    expect(connectorsOf('<cut_id connectors_cnt="1_0"/>')).toEqual({
      ok: true,
      value: true,
    })
  })

  it('treats zero and a missing connectors_cnt as no connectors', () => {
    expect(connectorsOf('<cut_id connectors_cnt="0"/>')).toEqual({
      ok: true,
      value: false,
    })
    expect(connectorsOf('<cut_id/>')).toEqual({ ok: true, value: false })
    expect(connectorsOf('')).toEqual({ ok: true, value: false })
  })

  it('refuses a non-integer connectors_cnt when no connectors child exists', () => {
    expect(expectRefusal(connectorsOf('<cut_id connectors_cnt="many"/>'))).toBe(
      'bad_connector_count',
    )
    expect(expectRefusal(connectorsOf('<cut_id connectors_cnt="0x10"/>'))).toBe(
      'bad_connector_count',
    )
    expect(expectRefusal(connectorsOf('<cut_id connectors_cnt=""/>'))).toBe(
      'bad_connector_count',
    )
  })

  it('only looks at direct children, as find() does', () => {
    expect(connectorsOf('<group><connectors/></group>')).toEqual({
      ok: true,
      value: false,
    })
    expect(connectorsOf('<group><cut_id connectors_cnt="4"/></group>')).toEqual(
      { ok: true, value: false },
    )
  })

  it('misses a namespaced connectors child', () => {
    expect(
      connectorsOf('<connectors xmlns="https://example.invalid/ns"/>'),
    ).toEqual({ ok: true, value: false })
  })
})

describe('embedder project edit constraints: _layers', () => {
  it('reads every layer with a top_z, in document order', () => {
    const text = gcode(
      '<plate><plate_info id="2"/>' +
        '<layer top_z="0.2" type="1" extra="Embedder:magnet" gcode="M0"/>' +
        '<layer top_z="0.4" type="2"/>' +
        '<layer type="3"/>' +
        '</plate>',
    )
    const expected: readonly Layer[] = [
      {
        plate: 2,
        topZ: 0.2,
        type: '1',
        extra: 'Embedder:magnet',
        gcode: 'M0',
        embedder: true,
      },
      { plate: 2, topZ: 0.4, type: '2', extra: '', gcode: '', embedder: false },
    ]
    expect(expectOk(extractLayers(text))).toEqual(expected)
  })

  it('reads an absent entry as no layers', () => {
    expect(extractLayers('')).toEqual({ ok: true, value: [] })
  })

  it('refuses a blank but present document', () => {
    expect(expectRefusal(extractLayers('  '))).toBe('bad_xml')
  })

  it('defaults the plate to 1 only when plate_info is absent', () => {
    expect(
      expectOk(extractLayers(gcode('<plate><layer top_z="1"/></plate>'))),
    ).toEqual([
      { plate: 1, topZ: 1, type: '', extra: '', gcode: '', embedder: false },
    ])
    expect(
      expectRefusal(
        extractLayers(gcode('<plate><plate_info/><layer top_z="1"/></plate>')),
      ),
    ).toBe('bad_plate_id')
    expect(
      expectRefusal(
        extractLayers(
          gcode('<plate><plate_info id="two"/><layer top_z="1"/></plate>'),
        ),
      ),
    ).toBe('bad_plate_id')
  })

  it('skips a layer with no top_z but refuses an unparsable one', () => {
    expect(
      expectOk(
        extractLayers(gcode('<plate><layer/><layer top_z="0.6"/></plate>')),
      ),
    ).toEqual([
      { plate: 1, topZ: 0.6, type: '', extra: '', gcode: '', embedder: false },
    ])
    expect(
      expectRefusal(extractLayers(gcode('<plate><layer top_z=""/></plate>'))),
    ).toBe('bad_top_z')
    expect(
      expectRefusal(
        extractLayers(gcode('<plate><layer top_z="0.2mm"/></plate>')),
      ),
    ).toBe('bad_top_z')
  })

  it('accepts the float spellings upstream float() accepts', () => {
    const text = gcode(
      '<plate>' +
        '<layer top_z="1e-1"/>' +
        '<layer top_z=" 0.5 "/>' +
        '<layer top_z="1_0"/>' +
        '<layer top_z="5."/>' +
        '<layer top_z=".25"/>' +
        '<layer top_z="-1"/>' +
        '</plate>',
    )
    expect(expectOk(extractLayers(text)).map((layer) => layer.topZ)).toEqual([
      0.1, 0.5, 10, 5, 0.25, -1,
    ])
  })

  it('flags only extras that start with the pause prefix', () => {
    const text = gcode(
      '<plate>' +
        `<layer top_z="1" extra="${PAUSE_PREFIX}"/>` +
        '<layer top_z="2" extra="Embedder"/>' +
        '<layer top_z="3" extra="embedder:"/>' +
        `<layer top_z="4" extra=" ${PAUSE_PREFIX}"/>` +
        '</plate>',
    )
    expect(
      expectOk(extractLayers(text)).map((layer) => layer.embedder),
    ).toEqual([true, false, false, false])
  })

  it('keeps document order across plates', () => {
    const text = gcode(
      '<plate><plate_info id="1"/><layer top_z="0.2"/></plate>' +
        '<plate><plate_info id="2"/><layer top_z="0.6"/></plate>',
    )
    expect(
      expectOk(extractLayers(text)).map((layer) => [layer.plate, layer.topZ]),
    ).toEqual([
      [1, 0.2],
      [2, 0.6],
    ])
  })

  it('decodes entities in attribute values', () => {
    const text = gcode(
      '<plate><layer top_z="1" gcode="M0&#59;M1" extra="a&amp;b"/></plate>',
    )
    expect(expectOk(extractLayers(text))).toEqual([
      {
        plate: 1,
        topZ: 1,
        type: '',
        extra: 'a&b',
        gcode: 'M0;M1',
        embedder: false,
      },
    ])
  })

  it('reads a nested plate once per enclosing plate, as deep iter() does', () => {
    const text = gcode(
      '<plate><plate_info id="1"/><layer top_z="0.2"/>' +
        '<plate><plate_info id="2"/><layer top_z="0.4"/></plate>' +
        '</plate>',
    )
    expect(
      expectOk(extractLayers(text)).map((layer) => [layer.plate, layer.topZ]),
    ).toEqual([
      [1, 0.2],
      [1, 0.4],
      [2, 0.4],
    ])
  })

  it('misses namespaced plates and layers', () => {
    expect(
      expectOk(
        extractLayers(
          '<custom_gcode_per_layer xmlns="https://example.invalid/ns">' +
            '<plate><layer top_z="1"/></plate>' +
            '</custom_gcode_per_layer>',
        ),
      ),
    ).toEqual([])
  })

  it('enforces the documented bounds', () => {
    const text = gcode('<plate><layer top_z="1"/></plate>')
    expect(expectRefusal(extractLayers(text, { maxElements: 2 }))).toBe(
      'too_large',
    )
    expect(expectOk(extractLayers(text, { maxElements: 3 }))).toHaveLength(1)
    expect(expectRefusal(extractLayers(text, { maxChars: 4 }))).toBe(
      'too_large',
    )
  })
})

describe('embedder project edit constraints: xml helpers', () => {
  it('finds only direct children and iterates the whole subtree', () => {
    const parsed = expectOk(parseXml('<r><a id="1"><a id="2"/></a><b/></r>'))
    expect(findChild(parsed, 'a')?.attributes.get('id')).toBe('1')
    expect(findChild(parsed, 'b')).toBeDefined()
    expect(findChild(parsed, 'missing')).toBeUndefined()
    expect(
      [...iterElements(parsed, 'a')].map((n) => n.attributes.get('id')),
    ).toEqual(['1', '2'])
  })

  it('hides namespace declarations from the attribute map', () => {
    const parsed = expectOk(parseXml('<r xmlns="u" xmlns:p="v" id="1"/>'))
    expect(parsed.tag).toBe('{u}r')
    expect([...parsed.attributes.keys()]).toEqual(['id'])
    expect(parsed.attributes.get('xmlns')).toBeUndefined()
  })

  it('accepts comments, processing instructions and CDATA around the root', () => {
    const parsed = expectOk(
      parseXml(
        '<?xml version="1.0"?><!-- before --><r id="1"><![CDATA[<not markup>]]></r><!-- after -->',
      ),
    )
    expect(parsed.tag).toBe('r')
    expect(parsed.attributes.get('id')).toBe('1')
  })
})

const NO_ENTRY = { present: false, text: '' } as const

function snapshot(
  over: Partial<ModelSettingsSnapshot> = {},
): ModelSettingsSnapshot {
  return {
    layerConfigRanges: NO_ENTRY,
    cutInformation: NO_ENTRY,
    customGcodePerLayer: NO_ENTRY,
    layerHeightsProfile: NO_ENTRY,
    objectIndexes: new Map([
      ['a', 1],
      ['b', 2],
    ]),
    ...over,
  }
}

function constraintOf(
  result: EditConstraints,
  objectId: string,
): { layerRange: string; cutConnectors: string } {
  const object = result.objects.find((o) => o.objectId === objectId)
  if (!object) throw new Error(`no observation for ${objectId}`)
  return {
    layerRange: object.layerRange,
    cutConnectors: object.cutConnectors,
  }
}

describe('embedder project edit constraints: observations', () => {
  it('reports known absence when nothing restricts a listed object', () => {
    const result = observeEditConstraints(
      snapshot({
        layerConfigRanges: {
          present: true,
          text: ranges(rangeObject('3', 'layer_height')),
        },
      }),
    )
    expect(result.profile).toBe(false)
    expect(result.verdict).toBe('unrestricted')
    expect(constraintOf(result, 'a')).toEqual({
      layerRange: 'absent',
      cutConnectors: 'absent',
    })
    expect(constraintOf(result, 'b')).toEqual({
      layerRange: 'absent',
      cutConnectors: 'absent',
    })
    expect(result.objects.map((o) => [o.objectId, o.index])).toEqual([
      ['a', 1],
      ['b', 2],
    ])
    expect(result.layerRanges).toEqual({
      entry: RANGES_ENTRY,
      present: true,
      status: 'parsed',
      detail: null,
      indexes: new Set([3]),
    })
    expect(result.cutInformation).toEqual({
      entry: CUT_ENTRY,
      present: false,
      status: 'absent',
      detail: null,
      indexes: new Set(),
    })
    expect(result.customGcode).toEqual({
      entry: GCODES_ENTRY,
      present: false,
      status: 'absent',
      detail: null,
      layers: [],
    })
    expect(result.existingEmbedderPauses).toBe(0)
  })

  it('keys restrictions on the model object index, not the object id', () => {
    const result = observeEditConstraints(
      snapshot({
        objectIndexes: new Map([['a', 7]]),
        layerConfigRanges: {
          present: true,
          text: ranges(rangeObject('7', 'layer_height')),
        },
      }),
    )
    expect(constraintOf(result, 'a')).toEqual({
      layerRange: 'present',
      cutConnectors: 'absent',
    })
    expect(result.verdict).toBe('restricted')
  })

  it('reports a recorded layer range as a present restriction', () => {
    const result = observeEditConstraints(
      snapshot({
        layerConfigRanges: {
          present: true,
          text: ranges(rangeObject('1', 'layer_height')),
        },
      }),
    )
    expect(constraintOf(result, 'a').layerRange).toBe('present')
    expect(constraintOf(result, 'b').layerRange).toBe('absent')
    expect(result.verdict).toBe('restricted')
  })

  it('reports recorded cut connectors as a present restriction', () => {
    const result = observeEditConstraints(
      snapshot({
        cutInformation: {
          present: true,
          text: cut('<object id="2"><connectors/></object>'),
        },
      }),
    )
    expect(constraintOf(result, 'a').cutConnectors).toBe('absent')
    expect(constraintOf(result, 'b').cutConnectors).toBe('present')
    expect(result.verdict).toBe('restricted')
  })

  it('lets a global profile restrict every object', () => {
    const result = observeEditConstraints(
      snapshot({
        layerHeightsProfile: { present: true, text: '0.2\n0.4\n' },
      }),
    )
    expect(result.profile).toBe(true)
    expect(constraintOf(result, 'a').layerRange).toBe('present')
    expect(constraintOf(result, 'b').layerRange).toBe('present')
    expect(result.verdict).toBe('restricted')
  })

  it('ignores a present but blank layer height profile', () => {
    const result = observeEditConstraints(
      snapshot({
        layerHeightsProfile: { present: true, text: '  \n\t ' },
      }),
    )
    expect(result.profile).toBe(false)
    expect(result.verdict).toBe('unrestricted')
  })

  it('lets the profile short-circuit ahead of a malformed ranges file', () => {
    const result = observeEditConstraints(
      snapshot({
        layerHeightsProfile: { present: true, text: '0.2' },
        layerConfigRanges: { present: true, text: '<layer_config_ranges>' },
      }),
    )
    expect(result.layerRanges.status).toBe('malformed')
    expect(result.layerRanges.detail).toBe('bad_xml: unclosed element')
    expect(constraintOf(result, 'a').layerRange).toBe('present')
    expect(result.verdict).toBe('restricted')
  })

  it('refuses to call a project unrestricted when a restriction source is malformed', () => {
    const result = observeEditConstraints(
      snapshot({
        layerConfigRanges: {
          present: true,
          text: ranges(rangeObject('1', 'layer_height')),
        },
        cutInformation: {
          present: true,
          text: cut('<object id="2"><cut_id connectors_cnt="many"/></object>'),
        },
      }),
    )
    expect(result.cutInformation.status).toBe('malformed')
    expect(result.cutInformation.detail).toBe(
      'bad_connector_count: connectors_cnt is not an integer: many',
    )
    expect(constraintOf(result, 'a').cutConnectors).toBe('unknown')
    expect(constraintOf(result, 'b').cutConnectors).toBe('unknown')
    expect(result.verdict).toBe('restricted')
  })

  it('reports unknown rather than absent when a source cannot be read', () => {
    const result = observeEditConstraints(
      snapshot({
        layerConfigRanges: { present: true, text: '   ' },
      }),
    )
    expect(result.layerRanges.status).toBe('malformed')
    expect(constraintOf(result, 'a').layerRange).toBe('unknown')
    expect(constraintOf(result, 'b').layerRange).toBe('unknown')
    expect(result.verdict).toBe('unknown')
  })

  it('reports unknown for an object with no usable model object index', () => {
    const result = observeEditConstraints(
      snapshot({ objectIndexes: new Map([['a', Number.NaN]]) }),
    )
    expect(constraintOf(result, 'a').cutConnectors).toBe('unknown')
    expect(result.verdict).toBe('unknown')
  })

  it('claims nothing when no object is listed', () => {
    const result = observeEditConstraints(
      snapshot({ objectIndexes: new Map() }),
    )
    expect(result.objects).toEqual([])
    expect(result.verdict).toBe('unknown')
  })

  it('counts existing pauses without turning them into a restriction', () => {
    const result = observeEditConstraints(
      snapshot({
        customGcodePerLayer: {
          present: true,
          text: gcode(
            '<plate><plate_info id="1"/>' +
              `<layer top_z="0.2" extra="${PAUSE_PREFIX}magnet"/>` +
              '<layer top_z="0.4"/>' +
              '</plate>',
          ),
        },
      }),
    )
    expect(result.existingEmbedderPauses).toBe(1)
    expect(result.customGcode.status).toBe('parsed')
    expect(result.verdict).toBe('unrestricted')
  })

  it('keeps the verdict unknown when the supplied layer document is malformed', () => {
    const result = observeEditConstraints(
      snapshot({
        customGcodePerLayer: {
          present: true,
          text: '<custom_gcode_per_layer>',
        },
      }),
    )
    expect(result.customGcode.status).toBe('malformed')
    expect(result.customGcode.layers).toEqual([])
    expect(result.existingEmbedderPauses).toBe(0)
    expect(result.verdict).toBe('unknown')
  })

  it('reads an empty present entry as a known absence', () => {
    const result = observeEditConstraints(
      snapshot({
        layerConfigRanges: { present: true, text: '' },
        cutInformation: { present: true, text: '' },
      }),
    )
    expect(result.layerRanges.status).toBe('empty')
    expect(result.cutInformation.status).toBe('empty')
    expect(result.verdict).toBe('unrestricted')
  })

  it('carries the bounded limits through to the observation', () => {
    const bounds: Bounds = { maxElements: 2 }
    const result = observeEditConstraints(
      snapshot({
        layerConfigRanges: {
          present: true,
          text: ranges(rangeObject('1', 'layer_height')),
        },
      }),
      bounds,
    )
    expect(result.layerRanges.status).toBe('malformed')
    expect(result.layerRanges.detail).toBe('too_large: more than 2 elements')
    expect(result.verdict).toBe('unknown')
  })

  it('names the entry each observation came from', () => {
    const result = observeEditConstraints(snapshot())
    expect(result.layerRanges.entry).toBe(RANGES_ENTRY)
    expect(result.cutInformation.entry).toBe(CUT_ENTRY)
    expect(result.customGcode.entry).toBe(GCODES_ENTRY)
    expect(PROFILE_ENTRY).toBe('Metadata/layer_heights_profile.txt')
  })
})
