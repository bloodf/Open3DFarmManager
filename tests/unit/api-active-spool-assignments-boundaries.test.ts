import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openFarmActiveSpoolAssignments } from '../../apps/farm/server/utils/active-spool-assignments'

const target = { printerKey: 'printer-a', slot: 'ams:0:0', spoolId: 7 }

describe('farm active spool assignment custody', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'farm-active-spools-'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('keeps identical printer and tool keys apart across data directories', async () => {
    // Sibling names sharing a prefix, neither of which exists yet.
    const firstDir = join(root, 'farm-1')
    const secondDir = join(root, 'farm-10')
    const first = openFarmActiveSpoolAssignments(firstDir)
    const second = openFarmActiveSpoolAssignments(secondDir)

    await first.assign(target)
    expect(await second.list()).toEqual([])

    await second.assign({ ...target, spoolId: 42 })
    expect(
      await openFarmActiveSpoolAssignments(firstDir).listForPrinter(
        target.printerKey,
      ),
    ).toEqual([target])

    await second.clear(target.printerKey, target.slot)
    expect(await openFarmActiveSpoolAssignments(firstDir).list()).toEqual([
      target,
    ])
    expect(await openFarmActiveSpoolAssignments(secondDir).list()).toEqual([])
  })

  it.each([
    ['without', ''],
    ['with', '/'],
  ])(
    'shares the Connector file for a data directory %s a trailing slash',
    async (_, suffix) => {
      const dataDir = join(root, 'data')
      await mkdir(dataDir)
      // The layout the Connector uses when no assignments file is configured.
      await writeFile(
        join(dataDir, 'active-spool-assignments.json'),
        JSON.stringify({ version: 1, assignments: [target] }),
      )
      const store = openFarmActiveSpoolAssignments(`${dataDir}${suffix}`)
      expect(await store.list()).toEqual([target])

      await store.assign({ ...target, spoolId: 42 })
      expect(await openFarmActiveSpoolAssignments(dataDir).list()).toEqual([
        { ...target, spoolId: 42 },
      ])
      expect(await readdir(dataDir)).toEqual(['active-spool-assignments.json'])
      expect(await readdir(root)).toEqual(['data'])
    },
  )
})
