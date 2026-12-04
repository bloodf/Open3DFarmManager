import assert from 'node:assert/strict'
import { createRequire, SourceMap } from 'node:module'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import * as esm from 'terser'

// GHSA-6jpm-p5cq-9q44: an input source map's sourcesContent must not reach the
// output unless includeSources is requested. All content here is synthetic.
const marker = 'SYNTHETIC-ORIGINAL-ONLY-CONTENT'
const original = [
  `// ${marker}`,
  'function add(first: number, second: number) { return first + second }',
  'globalThis.total = add(2, 3)',
  '',
].join('\n')
const generated = [
  'function add(first, second) { return first + second }',
  'globalThis.total = add(2, 3)',
  '',
].join('\n')
const inputMap = {
  version: 3 as const,
  sources: ['original.ts'],
  names: [],
  // Generated lines 1 and 2 map to original lines 2 and 3.
  mappings: 'AACA;AACA',
  sourcesContent: [original],
}

// The package ships separate ESM sources and a CommonJS bundle; check both.
const entryPoints = {
  import: esm,
  require: createRequire(import.meta.url)('terser') as typeof esm,
}
const inputMapForms = { object: inputMap, string: JSON.stringify(inputMap) }
const optOuts = { omitted: {}, false: { includeSources: false } }

function readMap(map: unknown) {
  assert.ok(map, 'minify must return a source map')
  return typeof map === 'string' ? JSON.parse(map) : map
}

function readInlineMap(code: string) {
  const encoded =
    /\/\/# sourceMappingURL=data:application\/json[^,]*base64,(\S+)\s*$/.exec(
      code,
    )?.[1]
  assert.ok(encoded, 'minify must append an inline source map')
  return JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'))
}

function assertWorkingOutput(code: string, map: ReturnType<typeof readMap>) {
  assert.ok(
    code.split('\n')[0]!.length < generated.length,
    'output must be minified',
  )
  const context: { total?: number } = {}
  runInNewContext(code, context)
  assert.equal(context.total, 5)

  assert.equal(map.version, 3)
  assert.deepEqual(map.sources, ['original.ts'])
  const column = code.indexOf('globalThis')
  assert.notEqual(column, -1)
  const entry = new SourceMap(map).findEntry(0, column)
  assert.ok(
    'originalSource' in entry,
    'output position must map back to the input',
  )
  assert.equal(entry.originalSource, 'original.ts')
  assert.equal(entry.originalLine, 2)
}

function assertNoSourceContent(map: ReturnType<typeof readMap>) {
  assert.equal(map.sourcesContent, undefined)
  assert.ok(
    !JSON.stringify(map).includes(marker),
    'map must not carry input source content',
  )
}

for (const [entryPoint, terser] of Object.entries(entryPoints)) {
  for (const [form, content] of Object.entries(inputMapForms)) {
    for (const [optOut, options] of Object.entries(optOuts)) {
      test(`${entryPoint}: ${form} input map, includeSources ${optOut}, stays private`, async () => {
        const external = await terser.minify(
          { 'generated.js': generated },
          { sourceMap: { content, ...options } },
        )
        assert.ok(external.code)
        assert.ok(!external.code.includes(marker))
        assertNoSourceContent(readMap(external.map))
        assertWorkingOutput(external.code, readMap(external.map))

        const inline = await terser.minify(
          { 'generated.js': generated },
          { sourceMap: { content, url: 'inline', ...options } },
        )
        assert.ok(inline.code)
        assertNoSourceContent(readInlineMap(inline.code))
        assertNoSourceContent(readMap(inline.map))
        assertWorkingOutput(inline.code, readInlineMap(inline.code))
      })
    }

    test(`${entryPoint}: ${form} input map, includeSources true, keeps content`, async () => {
      const result = await terser.minify(
        { 'generated.js': generated },
        { sourceMap: { content, includeSources: true, url: 'inline' } },
      )
      assert.ok(result.code)
      assert.deepEqual(readMap(result.map).sourcesContent, [original])
      assert.deepEqual(readInlineMap(result.code).sourcesContent, [original])
      assertWorkingOutput(result.code, readMap(result.map))
    })
  }

  test(`${entryPoint}: minify_sync does not carry input source content`, () => {
    const result = terser.minify_sync(
      { 'generated.js': generated },
      { sourceMap: { content: inputMap, includeSources: false } },
    )
    assert.ok(result.code)
    assertNoSourceContent(readMap(result.map))
    assertWorkingOutput(result.code, readMap(result.map))
  })
}
