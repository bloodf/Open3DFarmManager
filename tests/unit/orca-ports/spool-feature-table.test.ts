import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { describe, expect, it } from 'vitest'
import { createSSRApp, h, type Component } from 'vue'
import { compileScript, parse } from 'vue/compiler-sfc'
import { renderToString } from 'vue/server-renderer'
import { formatGrams } from '../../../apps/farm/app/utils/spool-features-format'

const require = createRequire(import.meta.url)

async function renderTable() {
  const path = resolve(
    'apps/farm/app/components/spool-library/FeatureTable.vue',
  )
  const { descriptor, errors } = parse(readFileSync(path, 'utf8'), {
    filename: path,
  })
  if (errors.length) throw errors[0]
  const script = compileScript(descriptor, { id: path, inlineTemplate: true })
  const { outputFiles } = await build({
    stdin: {
      contents: script.content,
      loader: 'ts',
      resolveDir: process.cwd(),
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['vue'],
    write: false,
  })
  const module: { exports: { default?: Component } } = { exports: {} }
  new Function('require', 'module', outputFiles[0]!.text)(require, module)
  return renderToString(
    createSSRApp({
      render: () =>
        h(
          module.exports.default!,
          {
            caption: 'Material',
            columns: [
              { id: 'name', label: 'Nome' },
              { id: 'weight', label: 'Peso' },
            ],
          },
          {
            default: () =>
              h('tr', [h('td', 'PLA'), h('td', formatGrams(null))]),
          },
        ),
    }),
  )
}

describe('spool feature table source parity', () => {
  it('keeps unknown weights distinct from zero', () => {
    expect(formatGrams(null)).toBe('—')
    expect(formatGrams(undefined)).toBe('—')
    expect(formatGrams(Number.NaN)).toBe('—')
    expect(formatGrams(0)).toBe('0 g')
    expect(formatGrams(12.5)).toBe('12,5 g')
  })

  it('renders a labelled region and ordered table headings with its supplied row', async () => {
    const html = await renderTable()
    expect(html).toMatch(
      /role="region"[^>]*tabindex="0"[^>]*aria-labelledby="([^"]+)"/,
    )
    const captionId = html.match(/aria-labelledby="([^"]+)"/)?.[1]
    expect(html).toContain(`<caption id="${captionId}">Material</caption>`)
    expect(html).toContain('<th scope="col">Nome</th><th scope="col">Peso</th>')
    expect(html).toContain('<tr><td>PLA</td><td>—</td></tr>')
  })
})
