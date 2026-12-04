import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { build } from 'esbuild'
import { describe, expect, it, vi } from 'vitest'
import { compileScript, parse } from 'vue/compiler-sfc'
import { gateKobraXSetup } from '../../../apps/farm/app/utils/kobra-x-setup-mode.ts'
import { createFarmData } from '../../../apps/farm/app/utils/printer-setup-farm.ts'
import { createPrinterDiscovery } from '../../../apps/farm/app/utils/printer-setup-discovery.ts'
import { createPrinterSetupState } from '../../../apps/farm/app/utils/printer-setup-state.ts'
import { validateKobraXTargetInput } from '../../../apps/farm/app/utils/kobralink-onboarding.ts'

const require = createRequire(import.meta.url)
const bridgeReason =
  'A ponte KobraLink não está disponível para novas configurações da Kobra X. Use a conexão direta com certificado de cliente MQTT.'

describe('direct-only new Kobra X setup', () => {
  it('accepts only the direct mode at the public setup gate', () => {
    expect(gateKobraXSetup('native')).toEqual({ ok: true, mode: 'native' })
    expect(gateKobraXSetup('kobralink-bridge')).toEqual({
      ok: false,
      error: bridgeReason,
    })
    for (const malformed of [undefined, null, '', false, 0, {}, [], 'NATIVE']) {
      expect(gateKobraXSetup(malformed)).toEqual({
        ok: false,
        error:
          'Escolha a conexão direta com certificado de cliente MQTT para preparar a Kobra X.',
      })
    }
  })

  it('renders the real certificate form with a single accessible direct choice', async () => {
    const { outputFiles } = await build({
      stdin: {
        contents: `import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import Component from './KobraXFields.vue';
import { createPrinterSetupState, printerSetupKey } from '../../utils/printer-setup-state.ts';
export function render() {
  const app = createSSRApp(Component);
  app.provide(printerSetupKey, createPrinterSetupState());
  return renderToString(app);
}`,
        resolveDir: resolve('apps/farm/app/components/printer-setup'),
        loader: 'ts',
      },
      bundle: true,
      platform: 'node',
      format: 'cjs',
      write: false,
      plugins: [
        {
          name: 'real-setup-sfc',
          setup(builder) {
            builder.onLoad({ filter: /\.vue$/ }, ({ path }) => {
              const { descriptor, errors } = parse(readFileSync(path, 'utf8'), {
                filename: path,
              })
              if (errors.length) throw errors[0]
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
    const module: { exports: { render?: () => Promise<string> } } = {
      exports: {},
    }
    new Function('require', 'module', outputFiles[0]!.text)(require, module)
    const html = await module.exports.render!()
    expect(html.match(/type="radio"/g)).toHaveLength(1)
    expect(html).toContain('id="kobra-mode-native"')
    expect(html).toContain('value="native"')
    expect(html).not.toContain('value="kobralink-bridge"')
    expect(html).toContain(
      'aria-describedby="kobra-mode-native-help kobra-mode-direct-only-help"',
    )
    expect(html).toContain(
      `id="kobra-mode-direct-only-help">${bridgeReason}</p>`,
    )
    expect(html).toContain('id="kobra-cert-file"')
    expect(html).toContain(
      'Certificado de cliente MQTT do Anycubic Slicer Next',
    )
  })

  it('keeps farm resets native without deleting an uncertain legacy operation', () => {
    const state = createPrinterSetupState()
    const legacy = validateKobraXTargetInput({
      ipv4: '192.168.1.50',
      mode: 'kobralink-bridge',
    })
    expect(legacy).toEqual({
      ok: true,
      target: {
        v: 1,
        protocol: 'config-v1',
        backend: 'kobralink-anycubic',
        model: { family: 'anycubic-kobra-x', provisional: true },
        endpoint: { ipv4: '192.168.1.50', port: 18910 },
        bridge: { kind: 'connector-managed' },
      },
      displayLabel: '',
      expectedDeviceId: undefined,
    })
    if (!legacy.ok) throw new Error(legacy.error)
    state.kobraOperation.value = {
      accountId: 'account-a',
      operationId: 'operation-a',
      farmId: 'farm-a',
      agentId: 'connector-a',
      keyId: 'key-a',
      target: legacy.target,
      targetSha256: 'legacy-hash',
      expectedRevision: 1,
      displayLabel: 'Kobra antiga',
      preparedReceipt: null,
      preparedReceiptSha256: null,
    }
    const operation = state.kobraOperation.value
    state.kobraStage.value = 'awaiting-reconcile'
    state.kobraUnknownNotice.value = 'Resultado não confirmado.'
    const next = vi.fn(() => 2)
    const closeKobraSession = vi.fn()
    const data = createFarmData(
      state,
      {
        generation: () => 1,
        next,
        controller: () => undefined,
        setController: vi.fn(),
      },
      {
        closeLiveFeeds: vi.fn(),
        startLiveStatusFeed: vi.fn(),
        closeKobraSession,
      },
    )
    data.clearKobraContext(false, true)
    expect(state.kobraSetupMode.value).toBe('native')
    expect(state.kobraStage.value).toBe('awaiting-reconcile')
    expect(state.kobraUnknownNotice.value).toBe('Resultado não confirmado.')
    expect(state.kobraOperation.value).toBe(operation)
    expect(state.kobraOperation.value.target.backend).toBe('kobralink-anycubic')
    expect(next).toHaveBeenCalledOnce()
    expect(closeKobraSession).toHaveBeenCalledOnce()
  })

  it('selects each discovered printer with direct setup and no connection dispatch', () => {
    const state = createPrinterSetupState()
    const openSession = vi.fn()
    const closeSession = vi.fn()
    const discovery = createPrinterDiscovery(
      state,
      () => undefined,
      closeSession,
      openSession,
    )
    for (const host of ['192.168.1.50', '192.168.1.51']) {
      discovery.selectDiscovery({ vendor: 'kobra-x', host })
      expect(state.kobraIp.value).toBe(host)
      expect(state.kobraSetupMode.value).toBe('native')
      expect(state.onboardingFamily.value).toBe('anycubic-kobra-x')
      expect(state.kobraOperation.value).toBeNull()
    }
    expect(closeSession).toHaveBeenCalledTimes(2)
    expect(openSession).not.toHaveBeenCalled()
  })
})
