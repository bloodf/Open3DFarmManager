import { readFile } from 'node:fs/promises'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { describe, expect, it } from 'vitest'

const page = new URL(
  '../../../apps/farm/app/pages/impressoras/[printerKey].vue',
  import.meta.url,
)

async function renderDescription(
  action: string,
  args: Record<string, unknown>,
) {
  const source = await readFile(page, 'utf8')
  const description = source.match(
    /<p id="pause-dialog-description">[\s\S]*?<\/p>/,
  )?.[0]
  if (!description) throw new Error('Confirmation description not found')
  return renderToString(
    createSSRApp({
      data: () => ({
        pauseTarget: { action, args },
        loadFilamentConfirmationLabel: 'Entrada 1',
      }),
      template: description,
    }),
  )
}

describe('macro confirmation', () => {
  it('names the selected macro and keeps the no-retry warning', async () => {
    const html = await renderDescription('run_macro', { name: 'PARK' })
    expect(html).toContain('Macro selecionada: <strong>PARK</strong>.')
    expect(html).toContain('não será repetido automaticamente')
  })

  it('escapes the selected name and does not show it for other actions', async () => {
    const html = await renderDescription('run_macro', { name: '<PARK & HOME>' })
    expect(html).toContain('<strong>&lt;PARK &amp; HOME&gt;</strong>')
    expect(await renderDescription('pause', { name: 'PARK' })).not.toContain(
      'Macro selecionada:',
    )
  })
})
