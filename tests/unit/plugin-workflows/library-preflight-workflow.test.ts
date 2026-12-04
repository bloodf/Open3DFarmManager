// SPDX-License-Identifier: AGPL-3.0-or-later
import { readFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { compileScript, parse } from 'vue/compiler-sfc'
import {
  createSSRApp,
  createRenderer,
  h,
  nextTick,
  shallowRef,
  type Component,
} from 'vue'
import { renderToString } from 'vue/server-renderer'
import { beforeAll, describe, expect, it } from 'vitest'
import { readLibraryGcodeMetadata } from '../../../packages/shared/src/print-file/metadata.ts'

const require = createRequire(import.meta.url)
let Metadata: Component
beforeAll(async () => {
  const output = await build({
    entryPoints: ['apps/farm/app/components/library/LibraryMetadata.vue'],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'esm',
    plugins: [
      {
        name: 'vue-component',
        setup(builder) {
          builder.onResolve({ filter: /^vue$/ }, () => ({
            path: pathToFileURL(require.resolve('vue')).href,
            external: true,
          }))
          builder.onLoad({ filter: /\.vue$/ }, async ({ path }) => {
            const { descriptor } = parse(await readFile(path, 'utf8'), {
              filename: path,
            })
            const compiled = compileScript(descriptor, {
              id: 'metadata',
              inlineTemplate: true,
            })
            return {
              contents: compiled.content,
              loader: 'ts',
              resolveDir: dirname(path),
            }
          })
        },
      },
    ],
  })
  const module = await import(
    `data:text/javascript;base64,${Buffer.from(output.outputFiles[0]!.text).toString('base64')}`
  )
  Metadata = module.default
})
const render = (metadata: unknown) =>
  renderToString(createSSRApp({ render: () => h(Metadata, { metadata }) }))
async function prepare(text: string) {
  const bytes = new TextEncoder().encode(text)
  const reads: number[] = []
  const metadata = await readLibraryGcodeMetadata({
    size: bytes.length,
    async read(offset, length) {
      reads.push(length)
      return bytes.slice(offset, offset + length)
    },
  })
  expect(reads.every((length) => length <= 1024 * 1024 + 256 * 1024)).toBe(true)
  return metadata
}

describe('library metadata preparation workflow', () => {
  it('reads only bounded windows of a large source, never the entire blob', async () => {
    const size = 100 * 1024 * 1024
    const reads: { offset: number; length: number }[] = []
    const metadata = await readLibraryGcodeMetadata({
      size,
      async read(offset, length) {
        reads.push({ offset, length })
        const bytes = new Uint8Array(length)
        bytes.set(
          new TextEncoder().encode(
            offset === 0
              ? '; thumbnail begin 300x300 12\n'
              : '; CONFIG_BLOCK_END\n',
          ),
        )
        return bytes
      },
    })
    expect(reads).toEqual([
      { offset: 0, length: 256 * 1024 },
      { offset: size - 256 * 1024, length: 256 * 1024 },
      { offset: 0, length: 1024 * 1024 },
      { offset: size - 256 * 1024, length: 256 * 1024 },
    ])
    const html = await render(metadata)
    expect(html).toContain('Verificação limitada do G-code concluída')
    expect(html).not.toContain('Bloco de configuração ausente')
  })
  it('connects bounded source checks to the public metadata component', async () => {
    const html = await render(
      await prepare('; CONFIG_BLOCK_END\n; thumbnail begin 300x300 12\n'),
    )
    expect(html).toContain('Verificação limitada do G-code concluída')
    expect(html).not.toContain('Bloco de configuração ausente')
    expect(html).not.toContain('Prévia ausente')
    expect(html).toContain('Perfil do fatiador não verificado')
    expect(html).toContain('não comprova compatibilidade')
  })
  it('separates missing config, absent preview and non-PNG preview', async () => {
    const missing = await render(await prepare('G28\n'))
    expect(missing).toContain('Bloco de configuração ausente')
    expect(missing).toContain('Prévia ausente')
    const jpg = await render(
      await prepare('; CONFIG_BLOCK_END\n; thumbnail_JPG begin 300x300 12\n'),
    )
    expect(jpg).toContain('não é PNG')
    expect(jpg).not.toContain('Prévia ausente')
  })
  it('does not turn unknown, malformed or obsolete evidence into missing findings', async () => {
    for (const metadata of [
      {},
      {
        preparation: {
          revision: 1,
          status: 'checked',
          findings: [{ code: 'invented' }],
        },
      },
      { preparation: { revision: 0, status: 'checked', findings: [] } },
    ]) {
      const html = await render(metadata)
      expect(html).toContain('não informada para esta versão')
      expect(html).not.toContain('Bloco de configuração ausente')
      expect(html).not.toContain('Prévia ausente')
    }
  })
  it('shows unavailable reads without claiming absent evidence', async () => {
    const metadata = await readLibraryGcodeMetadata({
      size: 100,
      async read() {
        return new Uint8Array()
      },
    })
    const html = await render(metadata)
    expect(html).toContain('Verificação do G-code indisponível')
    expect(html).not.toContain('Bloco de configuração ausente')
  })
  it('uses only current version evidence after identity switches without retaining warnings', async () => {
    type Node = { text: string; children: Node[]; parent: Node | null }
    const node = (text = ''): Node => ({ text, children: [], parent: null })
    const remove = (child: Node) => {
      if (child.parent)
        child.parent.children = child.parent.children.filter(
          (item) => item !== child,
        )
      child.parent = null
    }
    const renderer = createRenderer<Node, Node>({
      createElement: () => node(),
      createText: node,
      createComment: () => node(),
      setText: (item, text) => {
        item.text = text
      },
      setElementText: (item, text) => {
        item.text = text
        item.children = []
      },
      parentNode: (item) => item.parent,
      nextSibling: (item) => {
        const siblings = item.parent?.children
        return siblings?.[siblings.indexOf(item) + 1] ?? null
      },
      patchProp: () => {},
      remove,
      insert: (child, parent, anchor) => {
        remove(child)
        const index = anchor ? parent.children.indexOf(anchor) : -1
        parent.children.splice(
          index < 0 ? parent.children.length : index,
          0,
          child,
        )
        child.parent = parent
      },
    })
    const metadata = shallowRef<unknown>(await prepare('G28'))
    const root = node()
    const app = renderer.createApp({
      render: () => h(Metadata, { metadata: metadata.value }),
    })
    const text = (item: Node): string =>
      item.text + item.children.map(text).join(' ')
    app.mount(root)
    try {
      expect(text(root)).toContain('Bloco de configuração ausente')
      metadata.value = { printerModel: 'Outra versão' }
      await nextTick()
      expect(text(root)).toContain('Outra versão')
      expect(text(root)).toContain('não informada para esta versão')
      expect(text(root)).not.toContain('Bloco de configuração ausente')
      metadata.value = await prepare(
        '; CONFIG_BLOCK_END\n; thumbnail begin 300x300 12\n',
      )
      await nextTick()
      expect(text(root)).toContain('Verificação limitada do G-code concluída')
      expect(text(root)).not.toContain('Prévia ausente')
    } finally {
      app.unmount()
    }
  })
})
