// SPDX-License-Identifier: MIT
import { readFile } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { build } from 'esbuild'
import { compileScript, compileTemplate, parse } from 'vue/compiler-sfc'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { launchBrowser, type Browser } from '../helpers/browser'

describe('library detail deletion contexts', { timeout: 30_000 }, () => {
  let browser: Browser
  let script: string
  beforeAll(async () => {
    const bundle = await build({
      stdin: {
        resolveDir: process.cwd(),
        contents: `
          import { createApp, h, nextTick, ref } from 'vue'
          import Detail from './apps/farm/app/components/library/LibraryDetail.vue'
          const item = ref({ id: 'a', title: 'Item A', tags: [], archived: false })
          const farm = ref('farm-a'), opened = ref(false), changes = ref(0)
          const calls = [], deferred = [], reads = []
          const holdReads = ref(false), failReads = ref(false)
          globalThis.control = { item, farm, opened, changes, calls, deferred, reads, holdReads, failReads }
          globalThis.$fetch = (url, options = {}) => {
            calls.push({ url, options })
            if (options.method === 'DELETE') {
              return new Promise((resolve, reject) => deferred.push({ resolve, reject }))
            }
            if (url.endsWith('/versions')) {
              if (failReads.value) return Promise.reject(new Error('read failed'))
              if (holdReads.value) return new Promise((resolve, reject) => reads.push({ resolve, reject }))
              return Promise.resolve({ versions: [{
              id: item.value.id + '-version', itemId: item.value.id, versionNumber: 1,
              sizeBytes: 10, storageLocation: 'server', originalName: item.value.id + '.gcode',
              kind: 'gcode', plateCount: 1, metadata: {}, createdAt: 1, deletedAt: null, purgedAt: null,
            }] })
            }
            return Promise.resolve({})
          }
          createApp({ render: () => h(Detail, {
            modelValue: opened.value, 'onUpdate:modelValue': value => opened.value = value,
            farmId: farm.value, item: item.value, canManage: true, canUpload: false,
            mode: 'server', connectors: [], onChanged: () => changes.value++,
          }) }).mount('#app')
          nextTick(() => { opened.value = true })
        `,
      },
      bundle: true,
      write: false,
      outfile: 'app.js',
      plugins: [
        {
          name: 'vue-sfc',
          setup(b) {
            b.onLoad({ filter: /\.vue$/ }, async ({ path }) => {
              const { descriptor, errors } = parse(
                await readFile(path, 'utf8'),
                { filename: path },
              )
              if (errors.length) throw new Error(errors.join('\n'))
              const id = `data-v-${basename(path, '.vue')}`
              let code: string
              if (descriptor.scriptSetup) {
                code = compileScript(descriptor, {
                  id,
                  inlineTemplate: true,
                  genDefaultAs: 'component',
                }).content
              } else {
                const template = compileTemplate({
                  filename: path,
                  id,
                  source: descriptor.template?.content ?? '',
                })
                if (template.errors.length)
                  throw new Error(template.errors.join('\n'))
                code = `${template.code}\nconst component = { render }`
              }
              return {
                loader: 'ts',
                resolveDir: dirname(path),
                contents: `${code}\nexport default component`,
              }
            })
          },
        },
      ],
    })
    script = bundle.outputFiles[0]!.text
    browser = await launchBrowser({ args: ['--disable-background-networking'] })
  })
  afterAll(async () => {
    await browser?.close()
  })

  async function setup() {
    const page = await browser.newPage({
      viewport: { width: 375, height: 800 },
    })
    await page.setContent(
      '<html lang="pt-BR"><body><div id="app"></div></body></html>',
    )
    await page.addScriptTag({ content: script })
    await page.getByText('a.gcode').waitFor()
    return page
  }
  async function confirm(page: Awaited<ReturnType<typeof setup>>) {
    await page.getByRole('button', { name: 'Excluir versão v1' }).click()
    await page.getByRole('button', { name: 'Confirmar exclusão' }).click()
  }
  it('sends one request for repeated confirmation and focuses the success announcement', async () => {
    const page = await setup()
    try {
      await page.getByRole('button', { name: 'Excluir versão v1' }).click()
      await page
        .getByRole('button', { name: 'Confirmar exclusão' })
        .evaluate((button: HTMLButtonElement) => {
          button.click()
          button.click()
        })
      expect(
        await page.evaluate(
          () =>
            (globalThis as any).control.calls.filter(
              (c: any) => c.options.method === 'DELETE',
            ).length,
        ),
      ).toBe(1)
      expect(await page.getByRole('status').innerText()).toContain('Excluindo')
      await page.evaluate(() =>
        (globalThis as any).control.deferred[0].resolve({
          deleted: true,
          deletedAt: 2,
        }),
      )
      await page.getByText(/Versão excluída/).waitFor()
      await expect
        .poll(() =>
          page.evaluate(() => document.activeElement?.getAttribute('role')),
        )
        .toBe('status')
      expect(
        await page.evaluate(() => (globalThis as any).control.changes.value),
      ).toBe(1)
    } finally {
      await page.close()
    }
  })
  it('shows an uncertain error in the original context without automatic retry', async () => {
    const page = await setup()
    try {
      await confirm(page)
      await page.evaluate(() =>
        (globalThis as any).control.deferred[0].reject(new Error('timeout')),
      )
      await page
        .getByRole('alert')
        .getByText(/verificar a situação/)
        .waitFor()
      expect(
        await page.evaluate(
          () =>
            (globalThis as any).control.calls.filter(
              (c: any) => c.options.method === 'DELETE',
            ).length,
        ),
      ).toBe(1)
      expect(
        await page.evaluate(() => (globalThis as any).control.changes.value),
      ).toBe(0)
    } finally {
      await page.close()
    }
  })
  for (const outcome of ['resolve', 'reject'] as const) {
    for (const change of ['item', 'farm', 'close'] as const) {
      it(`isolates late ${outcome} after ${change} changes`, async () => {
        const page = await setup()
        try {
          await confirm(page)
          await page.evaluate((change) => {
            const c = (globalThis as any).control
            if (change === 'item')
              c.item.value = {
                id: 'b',
                title: 'Item B',
                tags: [],
                archived: false,
              }
            else if (change === 'farm') c.farm.value = 'farm-b'
            else c.opened.value = false
          }, change)
          if (change === 'close') {
            await page.getByRole('dialog').waitFor({ state: 'hidden' })
            await page.evaluate(() => {
              ;(globalThis as any).control.opened.value = true
            })
          }
          await page
            .getByText(change === 'item' ? 'b.gcode' : 'a.gcode')
            .waitFor()
          const before = await page.evaluate(
            () => (globalThis as any).control.calls.length,
          )
          await page.evaluate(
            (outcome) =>
              (globalThis as any).control.deferred[0][outcome](
                outcome === 'reject'
                  ? new Error('late')
                  : { deleted: true, deletedAt: 2 },
              ),
            outcome,
          )
          await page.evaluate(
            () => new Promise((resolve) => setTimeout(resolve, 0)),
          )
          expect(
            await page.evaluate(() => (globalThis as any).control.calls.length),
          ).toBe(before + (outcome === 'resolve' && change === 'close' ? 1 : 0))
          expect(
            await page.evaluate(
              () => (globalThis as any).control.changes.value,
            ),
          ).toBe(outcome === 'resolve' && change !== 'farm' ? 1 : 0)
          if (change === 'item' || change === 'farm') {
            expect(
              await page.getByText(/Excluindo|verificar a situação/).count(),
            ).toBe(0)
          }
          expect(
            await page
              .getByText(/Versão excluída|confirmar a exclusão/)
              .count(),
          ).toBe(outcome === 'reject' && change === 'close' ? 1 : 0)
        } finally {
          await page.close()
        }
      })
    }
  }
  it('clears old versions and actions before another item loads and after its read fails', async () => {
    const page = await setup()
    try {
      await page.getByRole('button', { name: 'Excluir versão v1' }).click()
      await page.evaluate(() => {
        const c = (globalThis as any).control
        c.holdReads.value = true
        c.item.value = { id: 'b', title: 'Item B', tags: [], archived: false }
      })
      await page.getByRole('dialog', { name: 'Item B' }).waitFor()
      expect(await page.getByText('a.gcode').count()).toBe(0)
      expect(
        await page.getByRole('button', { name: 'Confirmar exclusão' }).count(),
      ).toBe(0)
      expect(
        await page.getByRole('button', { name: /Imprimir de novo/ }).count(),
      ).toBe(0)
      await page.evaluate(() =>
        (globalThis as any).control.reads[0].reject(new Error('read failed')),
      )
      await page.getByText('Histórico indisponível').waitFor()
      expect(await page.getByText('a.gcode').count()).toBe(0)
      expect(
        await page.getByRole('button', { name: 'Excluir versão v1' }).count(),
      ).toBe(0)
    } finally {
      await page.close()
    }
  })
  for (const outcome of ['resolve', 'reject'] as const) {
    it(`preserves pending operations on reopen and reconciles ${outcome}`, async () => {
      const page = await setup()
      try {
        await confirm(page)
        await page.evaluate(() => {
          ;(globalThis as any).control.opened.value = false
        })
        await page.getByRole('dialog').waitFor({ state: 'hidden' })
        await page.evaluate(() => {
          ;(globalThis as any).control.opened.value = true
        })
        await page.getByText('a.gcode').waitFor()
        expect(
          await page
            .getByRole('button', { name: 'Excluir versão v1' })
            .isDisabled(),
        ).toBe(true)
        expect(await page.getByRole('status').innerText()).toContain(
          'Excluindo',
        )
        await page.evaluate(
          (outcome) =>
            (globalThis as any).control.deferred[0][outcome](
              outcome === 'resolve'
                ? { deleted: true, deletedAt: 2 }
                : new Error('timeout'),
            ),
          outcome,
        )
        if (outcome === 'reject') {
          await page.getByText(/verificar a situação/).waitFor()
          expect(
            await page
              .getByRole('button', { name: 'Excluir versão v1' })
              .isDisabled(),
          ).toBe(true)
          await page
            .getByRole('button', { name: 'Atualizar histórico' })
            .click()
        }
        await expect
          .poll(() =>
            page.getByRole('button', { name: 'Excluir versão v1' }).isEnabled(),
          )
          .toBe(true)
        expect(
          await page.evaluate(
            () =>
              (globalThis as any).control.calls.filter(
                (c: any) => c.options.method === 'DELETE',
              ).length,
          ),
        ).toBe(1)
        expect(
          await page.evaluate(() => (globalThis as any).control.changes.value),
        ).toBe(outcome === 'resolve' ? 1 : 0)
        expect(await page.getByText(/Excluindo|Versão excluída/).count()).toBe(
          0,
        )
      } finally {
        await page.close()
      }
    })
  }
  for (const code of [401, 403, 409]) {
    it(`keeps definite HTTP ${code} refusal and recovery`, async () => {
      const page = await setup()
      try {
        await confirm(page)
        await page.evaluate(
          (code) =>
            (globalThis as any).control.deferred[0].reject({
              response: { status: code },
              data: { message: 'Recusa conhecida da API.' },
            }),
          code,
        )
        await page.getByText('Recusa conhecida da API.').waitFor()
        expect(
          await page
            .getByRole('button', { name: 'Atualizar histórico' })
            .count(),
        ).toBe(0)
        expect(
          await page
            .getByRole('button', { name: 'Excluir versão v1' })
            .isEnabled(),
        ).toBe(true)
        expect(
          await page.evaluate(() => (globalThis as any).control.changes.value),
        ).toBe(0)
        expect(
          await page.evaluate(
            () =>
              (globalThis as any).control.calls.filter(
                (c: any) => c.options.method === 'DELETE',
              ).length,
          ),
        ).toBe(1)
      } finally {
        await page.close()
      }
    })
  }
  it('requires reconciliation for malformed successful deletion responses', async () => {
    const page = await setup()
    try {
      await confirm(page)
      await page.evaluate(() =>
        (globalThis as any).control.deferred[0].resolve({}),
      )
      await page.getByText(/verificar a situação/).waitFor()
      expect(
        await page
          .getByRole('button', { name: 'Excluir versão v1' })
          .isDisabled(),
      ).toBe(true)
      expect(
        await page.evaluate(() => (globalThis as any).control.changes.value),
      ).toBe(0)
      expect(
        await page.evaluate(
          () =>
            (globalThis as any).control.calls.filter(
              (c: any) => c.options.method === 'DELETE',
            ).length,
        ),
      ).toBe(1)
    } finally {
      await page.close()
    }
  })

  it('keeps an uncertain operation through a failed reopen read until a successful reconciliation', async () => {
    const page = await setup()
    try {
      await confirm(page)
      await page.evaluate(() => {
        ;(globalThis as any).control.opened.value = false
      })
      await page.getByRole('dialog').waitFor({ state: 'hidden' })
      await page.evaluate(() => {
        const c = (globalThis as any).control
        c.deferred[0].reject(new Error('timeout'))
        c.failReads.value = true
        c.opened.value = true
      })
      await page.getByText('Histórico indisponível').waitFor()
      expect(
        await page.getByRole('button', { name: 'Atualizar histórico' }).count(),
      ).toBe(1)
      expect(
        await page.getByRole('button', { name: 'Excluir versão v1' }).count(),
      ).toBe(0)
      await page.evaluate(() => {
        ;(globalThis as any).control.failReads.value = false
      })
      await page.getByRole('button', { name: 'Atualizar histórico' }).click()
      await page.getByText('a.gcode').waitFor()
      expect(
        await page
          .getByRole('button', { name: 'Excluir versão v1' })
          .isEnabled(),
      ).toBe(true)
      expect(
        await page.getByRole('button', { name: 'Atualizar histórico' }).count(),
      ).toBe(0)
      expect(
        await page.evaluate(
          () =>
            (globalThis as any).control.calls.filter(
              (c: any) => c.options.method === 'DELETE',
            ).length,
        ),
      ).toBe(1)
      expect(
        await page.evaluate(() => (globalThis as any).control.changes.value),
      ).toBe(0)
    } finally {
      await page.close()
    }
  })
  it('restores the keyed pending operation after switching away and back', async () => {
    const page = await setup()
    try {
      await confirm(page)
      await page.evaluate(() => {
        ;(globalThis as any).control.item.value = {
          id: 'b',
          title: 'Item B',
          tags: [],
          archived: false,
        }
      })
      await page.getByText('b.gcode').waitFor()
      expect(
        await page
          .getByRole('button', { name: 'Excluir versão v1' })
          .isEnabled(),
      ).toBe(true)
      expect(
        await page.getByText(/Excluindo|verificar a situação/).count(),
      ).toBe(0)
      await page.evaluate(() => {
        ;(globalThis as any).control.item.value = {
          id: 'a',
          title: 'Item A',
          tags: [],
          archived: false,
        }
      })
      await page.getByText('a.gcode').waitFor()
      expect(
        await page
          .getByRole('button', { name: 'Excluir versão v1' })
          .isDisabled(),
      ).toBe(true)
      await page.evaluate(() =>
        (globalThis as any).control.deferred[0].resolve({
          deleted: true,
          deletedAt: 2,
        }),
      )
      await expect
        .poll(() =>
          page.getByRole('button', { name: 'Excluir versão v1' }).isEnabled(),
        )
        .toBe(true)
      expect(await page.getByText(/Excluindo|Versão excluída/).count()).toBe(0)
      expect(
        await page.evaluate(() => (globalThis as any).control.changes.value),
      ).toBe(1)
      expect(
        await page.evaluate(
          () =>
            (globalThis as any).control.calls.filter(
              (c: any) => c.options.method === 'DELETE',
            ).length,
        ),
      ).toBe(1)
    } finally {
      await page.close()
    }
  })

  it('invalidates once when a successful deletion settles while closed', async () => {
    const page = await setup()
    try {
      await confirm(page)
      await page.evaluate(() => {
        ;(globalThis as any).control.opened.value = false
      })
      await page.getByRole('dialog').waitFor({ state: 'hidden' })
      const before = await page.evaluate(
        () => (globalThis as any).control.calls.length,
      )
      await page.evaluate(() =>
        (globalThis as any).control.deferred[0].resolve({
          deleted: true,
          deletedAt: 2,
        }),
      )
      await expect
        .poll(() =>
          page.evaluate(() => (globalThis as any).control.changes.value),
        )
        .toBe(1)
      expect(
        await page.evaluate(() => (globalThis as any).control.calls.length),
      ).toBe(before)
      expect(await page.getByRole('dialog').isVisible()).toBe(false)
      await page.evaluate(() => {
        ;(globalThis as any).control.opened.value = true
      })
      await page.getByText('a.gcode').waitFor()
      expect(
        await page
          .getByRole('button', { name: 'Excluir versão v1' })
          .isEnabled(),
      ).toBe(true)
      expect(
        await page
          .getByText(/Excluindo|Versão excluída|verificar a situação/)
          .count(),
      ).toBe(0)
      expect(
        await page.evaluate(() => (globalThis as any).control.changes.value),
      ).toBe(1)
    } finally {
      await page.close()
    }
  })
  it('does not reconcile uncertainty with a read started before deletion settled', async () => {
    const page = await setup()
    try {
      await confirm(page)
      await page.evaluate(() => {
        ;(globalThis as any).control.opened.value = false
      })
      await page.getByRole('dialog').waitFor({ state: 'hidden' })
      await page.evaluate(() => {
        const c = (globalThis as any).control
        c.holdReads.value = true
        c.opened.value = true
      })
      await expect
        .poll(() =>
          page.evaluate(() => (globalThis as any).control.reads.length),
        )
        .toBe(1)
      await page.evaluate(() =>
        (globalThis as any).control.deferred[0].reject(new Error('timeout')),
      )
      await page.evaluate(() =>
        (globalThis as any).control.reads[0].resolve({
          versions: [
            {
              id: 'a-version',
              itemId: 'a',
              versionNumber: 1,
              sizeBytes: 10,
              storageLocation: 'server',
              originalName: 'a.gcode',
              kind: 'gcode',
              plateCount: 1,
              metadata: {},
              createdAt: 1,
              deletedAt: null,
              purgedAt: null,
            },
          ],
        }),
      )
      await page.getByText('a.gcode').waitFor()
      expect(
        await page
          .getByRole('button', { name: 'Excluir versão v1' })
          .isDisabled(),
      ).toBe(true)
      expect(
        await page.getByRole('button', { name: 'Atualizar histórico' }).count(),
      ).toBe(1)
      expect(
        await page.evaluate(
          () =>
            (globalThis as any).control.calls.filter(
              (c: any) => c.options.method === 'DELETE',
            ).length,
        ),
      ).toBe(1)
      expect(
        await page.evaluate(() => (globalThis as any).control.changes.value),
      ).toBe(0)
    } finally {
      await page.close()
    }
  })
})
