import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readAgentRuntimeConfig } from '../../packages/connector/src/config/runtime.ts'
import { createRuntimeActivator } from '../../packages/connector/src/runtime/configuration-activation.ts'
import { collectableRuntime } from '../../packages/connector/src/runtime/configuration-snapshot.ts'

const cleanups: Array<() => unknown> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const scope = { farm_id: randomUUID(), agent_id: randomUUID() }

/** A hand-written runtime of a version that provisioning never writes. */
function manualRuntime(version: 3 | 4, section: Record<string, unknown>) {
  const assignmentId = randomUUID()
  return {
    assignmentId,
    runtime: {
      version,
      collection: {
        version,
        allowedOrigins: [],
        printers: [],
        ...section,
      },
      assignments: [
        { assignment_id: assignmentId, ...scope, printer_key: 'manual' },
      ],
      telemetry: {
        endpoint: 'https://example.test',
        audience: 'https://example.test',
      },
    },
  }
}

const creality = () =>
  manualRuntime(4, {
    creality: { printers: [{ printerKey: 'manual', host: '127.0.0.1' }] },
  })
const bambu = () =>
  manualRuntime(3, {
    bambu: { printers: [{ printerKey: 'manual', serial: 'FIXTURE' }] },
  })

describe('configuration snapshot of runtime versions 3 and 4', () => {
  it.each([
    ['Bambu', bambu],
    ['Creality', creality],
  ])(
    'keeps a committed %s runtime when the pending assignment is stored elsewhere',
    (_name, fixture) => {
      const { runtime } = fixture()
      // Native onboarding keeps its assignments in a sidecar file, so a
      // pending id there matches nothing in the committed runtime.
      expect(collectableRuntime(runtime, new Set([randomUUID()]))).toEqual(
        runtime,
      )
    },
  )

  it.each([
    ['Bambu', bambu],
    ['Creality', creality],
  ])(
    'refuses to rewrite a %s runtime that would need an assignment hidden',
    (_name, fixture) => {
      const { runtime, assignmentId } = fixture()
      runtime.assignments.push({
        assignment_id: randomUUID(),
        ...scope,
        printer_key: 'other',
      })
      expect(() =>
        collectableRuntime(runtime, new Set([assignmentId])),
      ).toThrow()
    },
  )

  it('activates a committed runtime the strict reader accepts', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'snapshot-boundaries-'))
    cleanups.push(() => rmSync(directory, { recursive: true, force: true }))
    const { runtime } = creality()
    const runtimeConfigPath = join(directory, 'runtime.json')
    writeFileSync(runtimeConfigPath, JSON.stringify(runtime), { mode: 0o600 })
    expect(
      readAgentRuntimeConfig(runtimeConfigPath, scope).assignments,
    ).toHaveLength(1)
    const snapshotPath = join(directory, 'snapshot.json')
    const starts: string[] = []
    const activator = createRuntimeActivator({
      runtimeConfigPath,
      scope,
      snapshotPath,
      start: async (signal, path) => {
        starts.push(path)
        await new Promise<void>((resolve) =>
          signal.addEventListener('abort', () => resolve(), { once: true }),
        )
      },
    })
    cleanups.push(activator.stop)
    expect(await activator.reload()).toBe('activated')
    await Promise.resolve()
    expect(starts).toEqual([snapshotPath])
    expect(JSON.parse(readFileSync(snapshotPath, 'utf8'))).toEqual(runtime)
  })
})
