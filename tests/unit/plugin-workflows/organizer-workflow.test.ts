// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Heitor Ramon
// Ported from bloodf/orca_organizer@c22d4d34cf408bccfe095c7208592604d95680ac
import { describe, expect, it, vi } from 'vitest'
import {
  arrangeBedWorkflow,
  type BedWorkflowInput,
} from '../../../apps/farm/app/utils/plate-arranger/bed-workflow.ts'
const identity = { project: 'projeto-1', revision: 'v1', plate: 1 }
const item = { printable: true, partCount: 1, filaments: [1], painted: false }
function project(
  config: Record<string, unknown> = {},
  text = '#',
  sourceItems: unknown[] = [item],
): BedWorkflowInput {
  return {
    text,
    spacing: 0,
    rotate: false,
    geometry: {
      kind: 'project',
      expected: identity,
      cellMm: 1,
      source: JSON.stringify({
        identity,
        config: { printable_area: ['0x0', '4x0', '4x4', '0x4'], ...config },
        items: sourceItems,
      }),
    },
  }
}
describe('operator bed workflow', () => {
  it('preserves the explicit rectangle workflow and reports every unplaced object', () => {
    const result = arrangeBedWorkflow({
      text: '##\n\n#\n\n#',
      spacing: 0,
      rotate: false,
      geometry: { kind: 'rectangle', width: 1, height: 1 },
    })
    expect(result.placed).toEqual([
      { index: 1, angle: 0, cells: [{ x: 0, y: 0 }] },
    ])
    expect(result.failed).toEqual([0, 2])
  })
  it('connects source bed exclusions and local origin to the placement search', () => {
    const result = arrangeBedWorkflow(
      project({
        printable_area: ['10x20', '14x20', '14x24', '10x24'],
        bed_exclude_area: ['10x20', '11x20', '11x21', '10x21'],
      }),
    )
    expect(result.origin).toEqual([10, 20])
    expect(result.blocked).toEqual([{ x: 0, y: 0 }])
    expect(result.placed).toEqual([
      { index: 0, angle: 0, cells: [{ x: 1, y: 0 }] },
    ])
    expect(result.identity).toEqual(identity)
  })
  it('reserves the source estimated prime tower and its brim', () => {
    const result = arrangeBedWorkflow(
      project(
        {
          enable_prime_tower: true,
          wipe_tower_x: [0],
          wipe_tower_y: [0],
          prime_tower_width: 1,
          prime_tower_brim_width: '0',
          filament_prime_volume: 0.1,
          layer_height: 1,
        },
        '#\n\n#',
        [item, { ...item, filaments: [2] }],
      ),
    )
    expect(result.blocked).toEqual([{ x: 0, y: 0 }])
    expect(result.placed.map((part) => part.cells)).toEqual([
      [{ x: 1, y: 0 }],
      [{ x: 2, y: 0 }],
    ])
  })
  it('enforces full-cell containment across a concave notch and thin exclusions', () => {
    const result = arrangeBedWorkflow(
      project(
        {
          printable_area: [
            '0x0',
            '4x0',
            '4x4',
            '2.6x4',
            '2.6x1.2',
            '2.4x1.2',
            '2.4x4',
            '0x4',
          ],
          bed_exclude_area: ['0.4x0', '0.6x0', '0.6x4', '0.4x4'],
        },
        '##\n##',
      ),
    )
    expect(result.allowed?.filter((cell) => cell.x === 2)).toEqual([
      { x: 2, y: 0 },
    ])
    expect(result.blocked).toEqual([
      { x: 0, y: 0 },
      { x: 0, y: 1 },
      { x: 0, y: 2 },
      { x: 0, y: 3 },
    ])
    expect(result.failed).toEqual([0])
  })
  it('rejects missing and malformed source without a rectangle fallback', () => {
    for (const source of [
      '',
      '{',
      '{}',
      JSON.stringify({ identity, config: {}, items: [item] }),
      JSON.stringify({
        identity,
        config: { printable_area: ['0x0', '4x0', '4x4', '0x4'] },
      }),
    ]) {
      const input = project()
      if (input.geometry.kind === 'project') input.geometry.source = source
      expect(() => arrangeBedWorkflow(input)).toThrow()
    }
    for (const config of [
      { printable_area: ['0x0', 'NaNx0', '4x4'] },
      { printable_area: ['0x0', '4x4', '0x4', '4x0'] },
      { print_sequence: 'by object', extruder_clearance_radius: 'NaN' },
      { print_sequence: 'by object', extruder_clearance_radius: 3 },
    ])
      expect(() => arrangeBedWorkflow(project(config))).toThrow()
  })
  it('rejects stale revision, project and plate identity switches', () => {
    for (const expected of [
      { ...identity, revision: 'v2' },
      { ...identity, project: 'outro' },
      { ...identity, plate: 2 },
    ]) {
      const input = project()
      if (input.geometry.kind === 'project') input.geometry.expected = expected
      expect(() => arrangeBedWorkflow(input)).toThrow('não correspondem')
    }
  })
  it('rejects missing tower positions, missing per-object materials and excessive grids', () => {
    expect(() =>
      arrangeBedWorkflow(
        project({ enable_prime_tower: true }, '#\n\n#', [
          item,
          { ...item, filaments: [2] },
        ]),
      ),
    ).toThrow('torre')
    expect(() => arrangeBedWorkflow(project({}, '#', []))).toThrow('cada peça')
    const input = project()
    if (input.geometry.kind === 'project') input.geometry.cellMm = 0.01
    expect(() => arrangeBedWorkflow(input)).toThrow('48')
  })
})

// A small Vue host exercises the real page's form/input events without a browser.
type HostNode = {
  tag: string
  children: HostNode[]
  props: Record<string, unknown>
  parent?: HostNode
  getRootNode: () => { activeElement: null }
  addEventListener: () => void
  tagName: string
  options: HostNode[]
  value?: unknown
}
const node = (tag: string): HostNode => ({
  tag,
  children: [],
  props: {},
  getRootNode: () => ({ activeElement: null }),
  addEventListener() {},
  tagName: tag.toUpperCase(),
  options: [],
})
async function page() {
  const [
    { readFileSync },
    { dirname, resolve },
    { createRequire },
    { build },
    { compileScript, parse },
    { createRenderer, nextTick },
  ] = await Promise.all([
    import('node:fs'),
    import('node:path'),
    import('node:module'),
    import('esbuild'),
    import('vue/compiler-sfc'),
    import('vue'),
  ])
  const filename = resolve('apps/farm/app/pages/tools/plate-arranger.vue')
  const bundle = await build({
    stdin: {
      contents: `export { default } from ${JSON.stringify(filename)}`,
      loader: 'ts',
      resolveDir: dirname(filename),
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['vue'],
    write: false,
    plugins: [
      {
        name: 'page-sfc',
        setup(builder) {
          builder.onLoad({ filter: /\.vue$/ }, ({ path }) => {
            if (path.endsWith('/Button.vue'))
              return {
                contents: 'export default { render() { return null } }',
                loader: 'js',
              }
            const { descriptor } = parse(readFileSync(path, 'utf8'), {
              filename: path,
            })
            return {
              contents: compileScript(descriptor, {
                id: path,
                inlineTemplate: true,
              }).content,
              loader: 'ts',
              resolveDir: dirname(path),
            }
          })
        },
      },
    ],
  })
  const output = bundle.outputFiles[0]
  if (!output) throw new Error('Missing compiled page')
  const loaded: { exports: { default?: import('vue').Component } } = {
    exports: {},
  }
  new Function('require', 'module', output.text)(
    createRequire(import.meta.url),
    loaded,
  )
  if (!loaded.exports.default) throw new Error('Missing page component')
  const renderer = createRenderer<HostNode, HostNode>({
    createElement: node,
    createText: () => node('text'),
    createComment: () => node('comment'),
    setText() {},
    setElementText() {},
    patchProp(el, key, _previous, value: unknown) {
      el.props[key] = value
    },
    parentNode: (el) => el.parent ?? null,
    nextSibling: () => null,
    insert(el, parent, anchor) {
      if (el.parent)
        el.parent.children = el.parent.children.filter((child) => child !== el)
      el.parent = parent
      const index = anchor ? parent.children.indexOf(anchor) : -1
      if (index < 0) parent.children.push(el)
      else parent.children.splice(index, 0, el)
    },
    remove(el) {
      if (el.parent)
        el.parent.children = el.parent.children.filter((child) => child !== el)
    },
  })
  const root = node('root'),
    app = renderer.createApp(loaded.exports.default)
  app.mount(root)
  function find(
    predicate: (el: HostNode) => boolean,
    parent = root,
  ): HostNode | undefined {
    if (predicate(parent)) return parent
    for (const child of parent.children) {
      const found = find(predicate, child)
      if (found) return found
    }
  }
  async function event(
    el: HostNode | undefined,
    name: string,
    value?: unknown,
  ) {
    const handler = el?.props[name]
    if (typeof handler !== 'function') throw new Error(`Missing event ${name}`)
    handler(value)
    await nextTick()
  }
  return { find, event, unmount: () => app.unmount() }
}
it('clears the real page result after source, identity, geometry and raster inputs change', async () => {
  vi.stubGlobal('Document', class {})
  vi.stubGlobal('ShadowRoot', class {})
  vi.stubGlobal('document', {
    activeElement: null,
    createElement: () => node('template'),
  })
  const view = await page()
  let failure: unknown
  try {
    await view.event(
      view.find((el) => el.tag === 'select'),
      'onUpdate:modelValue',
      'project',
    )
    for (const id of ['shapes', 'project-geometry']) {
      await view.event(
        view.find((el) => el.tag === 'form'),
        'onSubmit',
        { preventDefault() {} },
      )
      expect(
        view.find(
          (el) => el.props['aria-label'] === 'Resultado da organização',
        ),
      ).toBeDefined()
      const input = view.find((el) => el.props.id === id)
      await view.event(input, 'onUpdate:modelValue', input?.value)
      // A real input change must differ; the valid example can be restored by adding whitespace.
      await view.event(
        input,
        'onUpdate:modelValue',
        `${String(input?.value)}\n`,
      )
      expect(
        view.find(
          (el) => el.props['aria-label'] === 'Resultado da organização',
        ),
      ).toBeUndefined()
    }
    const inputs = ['text', 'text', 'number', 'number']
    for (const [index] of inputs.entries()) {
      await view.event(
        view.find((el) => el.tag === 'form'),
        'onSubmit',
        { preventDefault() {} },
      )
      expect(
        view.find(
          (el) => el.props['aria-label'] === 'Resultado da organização',
        ),
      ).toBeDefined()
      const fieldset = view.find((el) => el.tag === 'fieldset')
      const fields =
        fieldset?.children
          .flatMap((child) => child.children)
          .filter((child) => child.tag === 'input') ?? []
      const field = fields[index]
      const original = field?.value
      await view.event(
        field,
        'onUpdate:modelValue',
        index >= 2 ? Number(original) + 1 : `${String(original)}-novo`,
      )
      expect(
        view.find(
          (el) => el.props['aria-label'] === 'Resultado da organização',
        ),
      ).toBeUndefined()
      await view.event(
        field,
        'onUpdate:modelValue',
        index >= 2 ? Number(original) : original,
      )
    }
    await view.event(
      view.find((el) => el.tag === 'form'),
      'onSubmit',
      { preventDefault() {} },
    )
    await view.event(
      view.find((el) => el.tag === 'select'),
      'onUpdate:modelValue',
      'rectangle',
    )
    expect(
      view.find((el) => el.props['aria-label'] === 'Resultado da organização'),
    ).toBeUndefined()
  } catch (cause) {
    failure = cause
  } finally {
    try {
      view.unmount()
    } catch (cause) {
      failure ??= cause
    }
    vi.unstubAllGlobals()
  }
  if (failure) throw failure
})
