// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/embedder@cd06ce1b4120f8e991b632108892edbef760eaee, src/embedder/threemf.py.
// Expected values below were produced by running the source `_object_span`, `_insert_before`,
// `_remove` and `_max_id` on these literal documents; deviation cases are hand-written.
import { describe, expect, it } from 'vitest'
import {
  insertBefore,
  MAX_ID_TEXTS,
  MAX_XML_CHARS,
  maxId,
  nextId,
  objectSpan,
  removeEntry,
  type XmlEditResult,
  type XmlSpan,
} from '../../../packages/shared/src/orca-embedder/embedder-xml-edit-spans'

const MAIN =
  '<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06">\n <resources>\n  <object id="1" p:UUID="aaaa" type="model" name="Box">\n   <components>\n    <component p:path="/3D/Objects/object_1.model" objectid="3" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>\n   </components>\n  </object>\n  <object type="model" name="Box" id = \'2\'>\n   <components>\n    <component p:path="/3D/Objects/object_1.model" objectid="4" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>\n    <component p:path="/3D/Objects/object_1.model" objectid=\'5\' p:UUID="bbbb"/>\n   </components>\n  </object>\n </resources>\n <build>\n  <item objectid="1" p:UUID="cccc"/>\n  <item objectid="2"/>\n </build>\n</model>\n'
const PARTS =
  '<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n <resources>\n  <object id="3" type="model">\n   <mesh><vertices/><triangles/></mesh>\n  </object>\n\t<object id="4" type="other">\n   <mesh><vertices/><triangles/></mesh>\n  </object>  \t\n  <object id="5" type="other"><mesh/></object>\n </resources>\n</model>\n'
const CFG =
  '<?xml version="1.0" encoding="UTF-8"?>\n<config>\n  <object id="1" auto_drop="1">\n    <metadata key="name" value="Box"/>\n    <part id="3" subtype="normal_part">\n      <metadata key="name" value="Box"/>\n    </part>\n  </object>\n  <object id="2">\n    <metadata key="name" value="Box"/>\n    <part id="4" subtype="normal_part">\n      <metadata key="name" value="Box"/>\n    </part>\n    <part id="5" subtype="negative_part">\n      <metadata key="name" value="Embedder Magnet (embedded)"/>\n    </part>\n  </object>\n</config>\n'
const ONE =
  '<model><resources><object id="1" type="model"><mesh/></object></resources></model>'
const CRLF =
  '<config>\r\n  <object id="7">\r\n    <part id="8" subtype="negative_part">\r\n    </part>\r\n  </object>\r\n</config>\r\n'

function value<T>(r: XmlEditResult<T>): T {
  if (!r.ok) throw new Error(`refused: ${r.refusal.code} ${r.refusal.detail}`)
  return r.value
}
function refusal<T>(r: XmlEditResult<T>) {
  if (r.ok) throw new Error('expected a refusal')
  return r.refusal
}
const whole = (t: string): XmlSpan => [0, t.length]

describe('embedder XML object spans (source _object_span)', () => {
  it('selects the object with the id, whatever attributes and quoting it carries', () => {
    expect(value(objectSpan(MAIN, '2'))).toEqual([423, 691])
    const [a, b] = value(objectSpan(MAIN, '2'))
    expect(MAIN.slice(a, b)).toBe(
      '<object type="model" name="Box" id = \'2\'>\n   <components>\n    <component p:path="/3D/Objects/object_1.model" objectid="4" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>\n    <component p:path="/3D/Objects/object_1.model" objectid=\'5\' p:UUID="bbbb"/>\n   </components>\n  </object>',
    )
    expect(value(objectSpan(MAIN, '1'))).toEqual([220, 420])
    expect(value(objectSpan(CFG, '1'))).toEqual([50, 223])
    expect(value(objectSpan(CRLF, '7'))).toEqual([12, 96])
  })

  it('refuses missing and self-closing targets with the source xml_layout detail', () => {
    expect(refusal(objectSpan(MAIN, '9'))).toEqual({
      code: 'not_found',
      sourceCode: 'xml_layout',
      message:
        'O trecho esperado não foi encontrado no XML do projeto. Nada foi alterado.',
      detail: 'object 9 not found where expected',
    })
    expect(refusal(objectSpan('<r><object id="1"/></r>', '1')).detail).toBe(
      'object 1 not found where expected',
    )
    // component objectid="3" and item objectid="1" never count as object ids
    expect(refusal(objectSpan(MAIN, '3')).code).toBe('not_found')
  })

  it('refuses duplicated ids instead of taking the first (source returned [3, 36])', () => {
    const dup =
      '<r><object id="1" name="A"></object><object id="1" name="B"></object></r>'
    expect(refusal(objectSpan(dup, '1'))).toMatchObject({
      code: 'ambiguous',
      sourceCode: null,
    })
  })

  it('ignores objects inside comments and CDATA (deviation: source matched them)', () => {
    const text =
      '<r><!-- <object id="2"> --><![CDATA[<object id="2"></object>]]><object id="2" name="real"></object></r>'
    const [a, b] = value(objectSpan(text, '2'))
    expect(text.slice(a, b)).toBe('<object id="2" name="real"></object>')
    expect(
      refusal(objectSpan('<r><!-- <object id="2"></object></r>', '2')).code,
    ).toBe('malformed')
  })

  it('refuses malformed, unterminated, nested, DTD and invalid ids', () => {
    expect(refusal(objectSpan('<r><object id="1"><mesh/></r>', '1')).code).toBe(
      'malformed',
    )
    expect(refusal(objectSpan('<r><object id="1"', '1')).code).toBe('malformed')
    expect(
      refusal(
        objectSpan(
          '<r><object id="1"><object id="2"></object></object></r>',
          '1',
        ),
      ).code,
    ).toBe('malformed')
    expect(
      refusal(
        objectSpan(
          '<!DOCTYPE r [<!ENTITY x SYSTEM "file:///etc/passwd">]><r><object id="1">&x;</object></r>',
          '1',
        ),
      ).code,
    ).toBe('unsupported_dtd')
    for (const id of ['01', '-1', 'abc', '', '1 ', '99999999999999999']) {
      expect(refusal(objectSpan(MAIN, id)).code).toBe('invalid_id')
    }
  })

  it('bounds input size', () => {
    expect(refusal(objectSpan('x'.repeat(MAX_XML_CHARS + 1), '1')).code).toBe(
      'too_large',
    )
    expect(
      refusal(
        objectSpan(`<r><object id="1"${' '.repeat(70000)}></object></r>`, '1'),
      ).code,
    ).toBe('too_large')
  })
})

describe('embedder XML insertion (source _insert_before)', () => {
  it('inserts whole lines before the last closing tag inside the span', () => {
    const span = value(objectSpan(MAIN, '2'))
    const tag =
      '    <component p:path="/3D/Objects/object_1.model" objectid="6" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>\n'
    expect(value(insertBefore(MAIN, span, '</components>', tag))).toBe(
      '<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06">\n <resources>\n  <object id="1" p:UUID="aaaa" type="model" name="Box">\n   <components>\n    <component p:path="/3D/Objects/object_1.model" objectid="3" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>\n   </components>\n  </object>\n  <object type="model" name="Box" id = \'2\'>\n   <components>\n    <component p:path="/3D/Objects/object_1.model" objectid="4" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>\n    <component p:path="/3D/Objects/object_1.model" objectid=\'5\' p:UUID="bbbb"/>\n    <component p:path="/3D/Objects/object_1.model" objectid="6" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>\n   </components>\n  </object>\n </resources>\n <build>\n  <item objectid="1" p:UUID="cccc"/>\n  <item objectid="2"/>\n </build>\n</model>\n',
    )
    const mesh = '  <object id="6" type="other">\n   <mesh/>\n  </object>\n'
    expect(value(insertBefore(PARTS, whole(PARTS), '</resources>', mesh))).toBe(
      '<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n <resources>\n  <object id="3" type="model">\n   <mesh><vertices/><triangles/></mesh>\n  </object>\n\t<object id="4" type="other">\n   <mesh><vertices/><triangles/></mesh>\n  </object>  \t\n  <object id="5" type="other"><mesh/></object>\n  <object id="6" type="other">\n   <mesh/>\n  </object>\n </resources>\n</model>\n',
    )
    const cfgSpan = value(objectSpan(CFG, '2'))
    const part = '    <part id="6" subtype="negative_part">\n    </part>\n'
    expect(value(insertBefore(CFG, cfgSpan, '</object>', part))).toBe(
      '<?xml version="1.0" encoding="UTF-8"?>\n<config>\n  <object id="1" auto_drop="1">\n    <metadata key="name" value="Box"/>\n    <part id="3" subtype="normal_part">\n      <metadata key="name" value="Box"/>\n    </part>\n  </object>\n  <object id="2">\n    <metadata key="name" value="Box"/>\n    <part id="4" subtype="normal_part">\n      <metadata key="name" value="Box"/>\n    </part>\n    <part id="5" subtype="negative_part">\n      <metadata key="name" value="Embedder Magnet (embedded)"/>\n    </part>\n    <part id="6" subtype="negative_part">\n    </part>\n  </object>\n</config>\n',
    )
  })

  it('inserts right before the tag in one-line XML', () => {
    expect(
      value(insertBefore(ONE, whole(ONE), '</resources>', '<object id="2"/>')),
    ).toBe(
      '<model><resources><object id="1" type="model"><mesh/></object><object id="2"/></resources></model>',
    )
  })

  it('refuses a closing tag outside the span', () => {
    const span = value(objectSpan(MAIN, '1'))
    expect(
      refusal(insertBefore(MAIN, span, '</resources>', 'x\n')),
    ).toMatchObject({
      code: 'not_found',
      sourceCode: 'xml_layout',
      detail: '</resources> not found where expected',
    })
  })

  it('skips closing tags inside comments (deviation)', () => {
    const text = '<r>\n <a>\n </a>\n <!-- </a> -->\n</r>'
    expect(value(insertBefore(text, whole(text), '</a>', '  <b/>\n'))).toBe(
      '<r>\n <a>\n  <b/>\n </a>\n <!-- </a> -->\n</r>',
    )
  })

  it('refuses invalid spans, closings and oversized results', () => {
    expect(refusal(insertBefore(ONE, [5, 2], '</resources>', '')).code).toBe(
      'invalid_input',
    )
    expect(
      refusal(insertBefore(ONE, [0, ONE.length + 1], '</resources>', '')).code,
    ).toBe('invalid_input')
    expect(refusal(insertBefore(ONE, [0.5, 3], '</resources>', '')).code).toBe(
      'invalid_input',
    )
    expect(refusal(insertBefore(ONE, whole(ONE), 'resources', '')).code).toBe(
      'invalid_input',
    )
    expect(refusal(insertBefore(ONE, whole(ONE), '</a></b>', '')).code).toBe(
      'invalid_input',
    )
    expect(
      refusal(
        insertBefore(
          ONE,
          whole(ONE),
          '</resources>',
          'x'.repeat(MAX_XML_CHARS),
        ),
      ).code,
    ).toBe('too_large')
  })
})

describe('embedder XML removal (source _remove call-site patterns)', () => {
  it('removes a component by objectid inside the owner span', () => {
    const span = value(objectSpan(MAIN, '2'))
    expect(
      value(removeEntry(MAIN, span, { kind: 'component', objectId: '5' })),
    ).toBe(
      '<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06">\n <resources>\n  <object id="1" p:UUID="aaaa" type="model" name="Box">\n   <components>\n    <component p:path="/3D/Objects/object_1.model" objectid="3" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>\n   </components>\n  </object>\n  <object type="model" name="Box" id = \'2\'>\n   <components>\n    <component p:path="/3D/Objects/object_1.model" objectid="4" transform="1 0 0 0 1 0 0 0 1 0 0 0"/>\n   </components>\n  </object>\n </resources>\n <build>\n  <item objectid="1" p:UUID="cccc"/>\n  <item objectid="2"/>\n </build>\n</model>\n',
    )
  })

  it('removes a mesh object with surrounding spaces, tabs and one newline', () => {
    expect(
      value(removeEntry(PARTS, whole(PARTS), { kind: 'object', id: '4' })),
    ).toBe(
      '<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n <resources>\n  <object id="3" type="model">\n   <mesh><vertices/><triangles/></mesh>\n  </object>\n  <object id="5" type="other"><mesh/></object>\n </resources>\n</model>\n',
    )
    expect(
      value(removeEntry(PARTS, whole(PARTS), { kind: 'object', id: '5' })),
    ).toBe(
      '<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n <resources>\n  <object id="3" type="model">\n   <mesh><vertices/><triangles/></mesh>\n  </object>\n\t<object id="4" type="other">\n   <mesh><vertices/><triangles/></mesh>\n  </object>  \t\n </resources>\n</model>\n',
    )
  })

  it('removes a settings part and keeps CRLF bytes as the source does', () => {
    const span = value(objectSpan(CFG, '2'))
    expect(value(removeEntry(CFG, span, { kind: 'part', id: '5' }))).toBe(
      '<?xml version="1.0" encoding="UTF-8"?>\n<config>\n  <object id="1" auto_drop="1">\n    <metadata key="name" value="Box"/>\n    <part id="3" subtype="normal_part">\n      <metadata key="name" value="Box"/>\n    </part>\n  </object>\n  <object id="2">\n    <metadata key="name" value="Box"/>\n    <part id="4" subtype="normal_part">\n      <metadata key="name" value="Box"/>\n    </part>\n  </object>\n</config>\n',
    )
    expect(
      value(
        removeEntry(CRLF, value(objectSpan(CRLF, '7')), {
          kind: 'part',
          id: '8',
        }),
      ),
    ).toBe('<config>\r\n  <object id="7">\r\n\r\n  </object>\r\n</config>\r\n')
  })

  it('refuses entries outside the span, duplicates and invalid targets', () => {
    const span = value(objectSpan(MAIN, '1'))
    expect(
      refusal(removeEntry(MAIN, span, { kind: 'component', objectId: '5' })),
    ).toMatchObject({
      code: 'not_found',
      sourceCode: 'xml_layout',
      detail: 'entry not found for removal',
    })
    const dup = '<o>\n  <part id="5"></part>\n  <part id="5"></part>\n</o>'
    expect(
      refusal(removeEntry(dup, whole(dup), { kind: 'part', id: '5' })).code,
    ).toBe('ambiguous')
    expect(
      refusal(removeEntry(MAIN, whole(MAIN), { kind: 'part', id: 'x' })).code,
    ).toBe('invalid_id')
    expect(
      refusal(
        removeEntry(MAIN, whole(MAIN), { kind: 'mesh', id: '1' } as never),
      ).code,
    ).toBe('invalid_input')
  })

  it('leaves every byte outside the removed entry unchanged', () => {
    const span = value(objectSpan(CFG, '2'))
    const out = value(removeEntry(CFG, span, { kind: 'part', id: '4' }))
    const cut = CFG.indexOf('    <part id="4"')
    expect(out.slice(0, cut)).toBe(CFG.slice(0, cut))
    expect(out.slice(cut)).toBe(CFG.slice(CFG.indexOf('    <part id="5"')))
  })
})

describe('embedder XML id allocation (source _max_id)', () => {
  it('takes the largest id/objectid across snapshots', () => {
    expect(value(maxId([MAIN, PARTS, CFG]))).toBe(5)
    expect(value(nextId([MAIN, PARTS, CFG]))).toBe(6)
    expect(
      value(
        maxId([
          '<a p:id="99" pid="50" objectid="12"/><b id = \'7\'/><c id="13\'/><d xid="40"/>',
        ]),
      ),
    ).toBe(13)
    expect(value(maxId([]))).toBe(0)
    expect(value(maxId(['<model/>']))).toBe(0)
  })

  it('refuses unsafe or non-ASCII id values and unbounded inputs', () => {
    expect(refusal(maxId(['<a id="99999999999999999999"/>'])).code).toBe(
      'invalid_id',
    )
    expect(refusal(maxId(['<a id="\u0661"/>'])).code).toBe('invalid_id')
    expect(refusal(nextId([`<a id="${Number.MAX_SAFE_INTEGER}"/>`])).code).toBe(
      'invalid_id',
    )
    expect(
      refusal(maxId(Array.from({ length: MAX_ID_TEXTS + 1 }, () => ''))),
    ).toMatchObject({ code: 'too_large' })
    expect(refusal(maxId([1 as never])).code).toBe('invalid_input')
  })
})
