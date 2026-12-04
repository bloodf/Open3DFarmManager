import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { build } from 'esbuild'
import { compileScript, parse } from 'vue/compiler-sfc'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import {
  createRenderer,
  h,
  nextTick,
  shallowReactive,
  type Component,
} from 'vue'
import type { PrinterFile } from '../../../apps/farm/app/utils/files-view-session.ts'
import { MAX_PRINTER_DOWNLOAD_BYTES } from '../../../packages/farm-protocol/src/file-list.ts'

const panelPath = resolve(
  'apps/farm/app/components/printer-detail/FileManagerPanel.vue',
)
let FileManagerPanel: Component

beforeAll(async () => {
  const bundle = await build({
    entryPoints: [panelPath],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['vue'],
    write: false,
    plugins: [
      {
        name: 'vue-sfc',
        setup(builder) {
          builder.onLoad({ filter: /\.vue$/ }, ({ path }) => {
            const { descriptor, errors } = parse(readFileSync(path, 'utf8'), {
              filename: path,
            })
            expect(errors).toEqual([])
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
  const output = { exports: { default: {} as Component } }
  new Function('require', 'module', bundle.outputFiles[0]!.text)(
    createRequire(import.meta.url),
    output,
  )
  FileManagerPanel = output.exports.default
}, 60_000)

class ViewNode {
  children: ViewNode[] = []
  parent: ViewNode | null = null
  props: Record<string, unknown> = {}
  listeners = new Map<string, () => void>()
  _value: unknown

  constructor(
    readonly tag: string,
    public text = '',
  ) {}

  addEventListener(event: string, handler: () => void) {
    this.listeners.set(event, handler)
  }

  get content(): string {
    return this.text + this.children.map((child) => child.content).join('')
  }

  find(predicate: (node: ViewNode) => boolean): ViewNode | undefined {
    if (predicate(this)) return this
    for (const child of this.children) {
      const found = child.find(predicate)
      if (found) return found
    }
  }
}

const renderer = createRenderer<ViewNode, ViewNode>({
  createElement: (tag) => new ViewNode(tag),
  createText: (text) => new ViewNode('#text', text),
  createComment: () => new ViewNode('#comment'),
  setText: (node, text) => (node.text = text),
  setElementText: (node, text) => {
    node.text = text
    node.children = []
  },
  parentNode: (node) => node.parent,
  nextSibling: (node) =>
    node.parent?.children[node.parent.children.indexOf(node) + 1] ?? null,
  remove: (node) => {
    const parent = node.parent
    if (parent) parent.children.splice(parent.children.indexOf(node), 1)
    node.parent = null
  },
  insert: (node, parent, anchor) => {
    const oldParent = node.parent
    if (oldParent)
      oldParent.children.splice(oldParent.children.indexOf(node), 1)
    const index = anchor
      ? parent.children.indexOf(anchor)
      : parent.children.length
    parent.children.splice(index, 0, node)
    node.parent = parent
  },
  patchProp: (node, key, _, value) => {
    node.props[key] = value
    if (key === 'value') node._value = value
  },
})

const gcode = [
  'M83',
  'G1 X0 Y0',
  ';LAYER_CHANGE',
  'T0',
  'G1 X20 Y0 E1',
  'T2',
  'G1 X20 Y10 E1',
].join('\n')
const file = (name: string, size = gcode.length): PrinterFile => ({
  name,
  size,
  modified: 0,
})
const downloaded = (contents: string) => ({
  ok: true as const,
  files: [],
  download: btoa(contents),
})
const missing = { ok: true as const, files: [] }

function mount(files: PrinterFile[], responses: Record<string, unknown>) {
  const listFiles = vi.fn(
    async (_printer: string, _directory?: string, path?: string) =>
      path ? responses[path] : { ok: true, files },
  )
  const sendFile = vi.fn()
  const issueControlCommand = vi.fn()
  const close = vi.fn()
  const dispose = vi.fn()
  const connect = vi.fn(async (_signal: AbortSignal) => ({
    listFiles,
    sendFile,
    issueControlCommand,
    close,
    dispose,
  }))
  const props = shallowReactive({
    printerKey: 'u1-first',
    model: 'Snapmaker U1',
    agentId: 'test-bridge',
    farmId: 'test-farm',
    canSave: false,
    enabled: true,
    canEdit: true,
    canPrint: true,
    connect,
    onPrint: vi.fn(),
    onFileOp: vi.fn(),
  })
  const root = new ViewNode('root')
  const app = renderer.createApp({ render: () => h(FileManagerPanel, props) })
  app.mount(root)
  const button = (label: string) => {
    const found = root.find(
      (node) => node.tag === 'button' && node.content.trim() === label,
    )
    expect(found).toBeDefined()
    return found!
  }
  return {
    root,
    props,
    listFiles,
    connect,
    sendFile,
    issueControlCommand,
    dispose,
    button,
    unmount: () => app.unmount(),
    click(label: string) {
      const target = button(label)
      expect(target.props.disabled).toBe(false)
      const click = target.props.onClick as () => void
      click()
    },
    async select(name: string) {
      const target = root.find(
        (node) => node.tag === 'input' && node.props.value === name,
      )
      expect(target?.props.disabled).toBe(false)
      target?.listeners.get('change')?.()
      await nextTick()
    },
  }
}

const previewButton = 'Prévia do G-code'
const caption = 'Vista superior do G-code'

describe('selected U1 file preview', () => {
  it('reads one explicitly requested file and renders tool identities and bounded geometry', async () => {
    const view = mount([file('part.gcode')], {
      'part.gcode': downloaded(gcode),
    })
    try {
      expect(view.connect).not.toHaveBeenCalled()
      expect(view.button(previewButton).props.disabled).toBe(true)
      view.click('Atualizar arquivos')
      await vi.waitFor(() =>
        expect(view.root.content).toContain('Arquivos atualizados.'),
      )
      await view.select('part.gcode')
      expect(view.listFiles.mock.calls).toEqual([['u1-first', '']])

      view.click(previewButton)
      await vi.waitFor(() => expect(view.root.content).toContain(caption))
      expect(view.listFiles.mock.calls).toEqual([
        ['u1-first', ''],
        ['u1-first', undefined, 'part.gcode'],
      ])
      const diagram = view.root.find((node) => node.tag === 'svg')!
      expect(diagram.props.viewBox).toBe('0 0 200 110')
      expect(
        diagram.children.filter((node) => node.tag === 'path'),
      ).toHaveLength(2)
      expect(view.root.content).toContain('T0')
      expect(view.root.content).toContain('T2')
      expect(view.issueControlCommand).not.toHaveBeenCalled()
      expect(view.sendFile).not.toHaveBeenCalled()
      expect(view.props.onPrint).not.toHaveBeenCalled()
      expect(view.props.onFileOp).not.toHaveBeenCalled()
      await vi.waitFor(() => expect(view.dispose).toHaveBeenCalledTimes(2))
    } finally {
      view.unmount()
    }
  })

  it('explains unsupported, oversized, malformed, empty and missing files', async () => {
    const view = mount(
      [
        file('bundle.3mf'),
        file('large.gcode', MAX_PRINTER_DOWNLOAD_BYTES + 1),
        file('bad.gcode'),
        file('empty.gcode'),
        file('gone.gcode'),
        file('unreachable.gcode'),
        file('long-line.gcode'),
      ],
      {
        'bad.gcode': downloaded('\x00not G-code'),
        'empty.gcode': downloaded('G28'),
        'gone.gcode': missing,
        get 'unreachable.gcode'() {
          throw Error('Connection closed')
        },
        'long-line.gcode': downloaded(`G28\n;${'a'.repeat(4096)}`),
      },
    )
    try {
      view.click('Atualizar arquivos')
      await vi.waitFor(() =>
        expect(view.root.content).toContain('Arquivos atualizados.'),
      )
      await view.select('bundle.3mf')
      expect(view.button(previewButton).props.disabled).toBe(true)
      expect(view.root.content).toContain(
        'A prévia aceita arquivos G-code de texto',
      )
      await view.select('large.gcode')
      expect(view.button(previewButton).props.disabled).toBe(true)
      expect(view.root.content).toContain(
        'A prévia aceita arquivos de até 128 KiB.',
      )
      expect(view.listFiles).toHaveBeenCalledOnce()

      for (const [name, reason] of [
        ['bad.gcode', 'O arquivo não contém G-code de texto válido.'],
        [
          'empty.gcode',
          'O G-code não contém camadas com trajetórias que a prévia possa mostrar.',
        ],
        ['gone.gcode', 'Não foi possível obter o arquivo pela conexão direta.'],
        [
          'unreachable.gcode',
          'Não foi possível obter o arquivo pela conexão direta.',
        ],
        [
          'long-line.gcode',
          'O G-code excede os limites de processamento da prévia.',
        ],
      ] as const) {
        await view.select(name)
        view.click(previewButton)
        await vi.waitFor(() => expect(view.root.content).toContain(reason))
        expect(view.root.content).not.toContain(caption)
      }
    } finally {
      view.unmount()
    }
  })

  it('cancels an old file and printer request and resets on loss of the direct connection', async () => {
    const oldFile = Promise.withResolvers<unknown>()
    const oldPrinter = Promise.withResolvers<unknown>()
    const view = mount(
      [file('old.gcode'), file('current.gcode'), file('pending.gcode')],
      {
        'old.gcode': oldFile.promise,
        'current.gcode': downloaded(gcode),
        'pending.gcode': oldPrinter.promise,
      },
    )
    try {
      view.click('Atualizar arquivos')
      await vi.waitFor(() =>
        expect(view.root.content).toContain('Arquivos atualizados.'),
      )
      await view.select('old.gcode')
      view.click(previewButton)
      await vi.waitFor(() => expect(view.listFiles).toHaveBeenCalledTimes(2))
      await view.select('current.gcode')
      expect(view.connect.mock.calls[1]?.[0].aborted).toBe(true)

      view.click(previewButton)
      await vi.waitFor(() => expect(view.root.content).toContain(caption))
      oldFile.resolve(downloaded('G28'))
      await vi.waitFor(() => expect(view.dispose).toHaveBeenCalledTimes(3))
      expect(view.root.content).toContain(caption)

      view.props.enabled = false
      await nextTick()
      expect(view.root.content).not.toContain(caption)
      expect(view.button(previewButton).props.disabled).toBe(true)
      view.props.enabled = true
      await nextTick()

      await view.select('pending.gcode')
      view.click(previewButton)
      await vi.waitFor(() => expect(view.listFiles).toHaveBeenCalledTimes(4))
      view.props.printerKey = 'u1-second'
      await nextTick()
      expect(view.connect.mock.calls[3]?.[0].aborted).toBe(true)
      oldPrinter.resolve(downloaded(gcode))
      await vi.waitFor(() => expect(view.dispose).toHaveBeenCalledTimes(4))
      expect(view.root.content).not.toContain(caption)
      expect(view.root.content).not.toContain('pending.gcode')
      expect(view.button(previewButton).props.disabled).toBe(true)
      expect(view.listFiles).toHaveBeenCalledTimes(4)
    } finally {
      view.unmount()
    }
  })

  it('closes the direct session when the file panel unmounts', async () => {
    const pending = Promise.withResolvers<unknown>()
    const view = mount([file('part.gcode')], { 'part.gcode': pending.promise })
    view.click('Atualizar arquivos')
    await vi.waitFor(() =>
      expect(view.root.content).toContain('Arquivos atualizados.'),
    )
    await view.select('part.gcode')
    view.click(previewButton)
    await vi.waitFor(() => expect(view.listFiles).toHaveBeenCalledTimes(2))

    view.unmount()
    expect(view.connect.mock.calls[1]?.[0].aborted).toBe(true)
    pending.resolve(downloaded(gcode))
    await vi.waitFor(() => expect(view.dispose).toHaveBeenCalledTimes(2))
    expect(view.root.content).not.toContain(caption)
  })
})
