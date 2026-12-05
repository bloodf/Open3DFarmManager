import { test } from 'node:test'
import assert from 'node:assert/strict'
import { listMoonrakerFiles } from '../../packages/connector/src/moonraker/files.ts'

test('lists newest valid files, bounds names and tolerates missing metadata', async () => {
  const calls: Array<[string, object]> = []
  const client = {
    async request(method: string, params: object): Promise<unknown> {
      calls.push([method, params])
      if (method === 'server.files.list')
        return [
          { path: 'old.gcode', size: 3, modified: 1 },
          { path: `new\u0000${'x'.repeat(300)}`, size: 5, modified: 2 },
          { path: 'bad', size: -1, modified: 3 },
        ]
      if ('filename' in params && params.filename === 'old.gcode')
        throw Error('missing')
      return { estimated_time: 42 }
    },
  }
  const files = await listMoonrakerFiles(client, { limit: 200 })
  assert.equal(files.length, 2)
  assert.equal(files[0]?.name.length, 255)
  assert.equal(files[0]?.estimatedTime, 42)
  assert.deepEqual(files[1], { name: 'old.gcode', size: 3, modified: 1 })
  assert.deepEqual(calls[0], ['server.files.list', { root: 'gcodes' }])
})

test('limits oversized lists after sorting', async () => {
  const client = {
    async request(method: string): Promise<unknown> {
      if (method === 'server.files.list')
        return Array.from({ length: 250 }, (_, i) => ({
          path: `${i}.gcode`,
          size: i,
          modified: i,
        }))
      return {}
    },
  }
  const files = await listMoonrakerFiles(client, { limit: 500 })
  assert.equal(files.length, 200)
  assert.equal(files[0]?.name, '249.gcode')
  assert.equal(files[199]?.name, '50.gcode')
})

test('requests estimates only for selected entries when metadata is off', async () => {
  const metadataCalls: string[] = []
  let listed: readonly { name: string }[] = []
  const client = {
    async request(method: string, params: object): Promise<unknown> {
      if (method === 'server.files.list')
        return Array.from({ length: 200 }, (_, i) => ({
          path: `${i}.gcode`,
          size: i,
          modified: i,
        }))
      const filename = (params as { filename: string }).filename
      metadataCalls.push(filename)
      if (filename === '199.gcode') return { estimated_time: 0 }
      if (filename === '198.gcode') return { estimated_time: 'soon' }
      if (filename === '197.gcode') return { estimated_time: -1 }
      if (filename === '196.gcode') return {}
      if (filename === '195.gcode') throw Error('refused')
      return {
        estimated_time: 3600,
        thumbnails: [{ relative_path: '../x.png', size: 'bad' }],
      }
    },
  }
  const files = await listMoonrakerFiles(client, {
    limit: 200,
    metadata: false,
    estimates: (entries) => {
      listed = entries
      return [0, 1, 2, 3, 4, 5, 5, -1, 1.5, 200, 999]
    },
  })
  assert.equal(listed.length, 200)
  assert.equal(listed[0]?.name, '199.gcode')
  assert.deepEqual(metadataCalls.toSorted(), [
    '194.gcode',
    '195.gcode',
    '196.gcode',
    '197.gcode',
    '198.gcode',
    '199.gcode',
  ])
  assert.equal(files.length, 200)
  assert.deepEqual(files[0], {
    name: '199.gcode',
    size: 199,
    modified: 199,
    estimatedTime: 0,
  })
  assert.deepEqual(files[1], { name: '198.gcode', size: 198, modified: 198 })
  assert.deepEqual(files[2], { name: '197.gcode', size: 197, modified: 197 })
  assert.deepEqual(files[3], { name: '196.gcode', size: 196, modified: 196 })
  assert.deepEqual(files[4], { name: '195.gcode', size: 195, modified: 195 })
  assert.deepEqual(files[5], {
    name: '194.gcode',
    size: 194,
    modified: 194,
    estimatedTime: 3600,
  })
  assert.deepEqual(files[6], { name: '193.gcode', size: 193, modified: 193 })
  assert.equal(
    files.filter((file) => 'thumbnail' in file).length,
    0,
    'estimate-only reads never fetch previews',
  )
})

test('metadata off without a selector sends no metadata requests', async () => {
  const methods: string[] = []
  const client = {
    async request(method: string): Promise<unknown> {
      methods.push(method)
      return [{ path: 'a.gcode', size: 1, modified: 1 }]
    },
  }
  const files = await listMoonrakerFiles(client, {
    limit: 200,
    metadata: false,
  })
  assert.deepEqual(methods, ['server.files.list'])
  assert.deepEqual(files, [{ name: 'a.gcode', size: 1, modified: 1 }])
})

test('directory entries never receive estimate requests', async () => {
  const metadataCalls: string[] = []
  const client = {
    async request(method: string, params: object): Promise<unknown> {
      if (method === 'server.files.get_directory')
        return {
          dirs: [{ dirname: 'sub', size: 0, modified: 9 }],
          files: [{ filename: 'part.gcode', size: 2, modified: 3 }],
        }
      metadataCalls.push((params as { filename: string }).filename)
      return { estimated_time: 12 }
    },
  }
  const files = await listMoonrakerFiles(client, {
    limit: 200,
    metadata: false,
    directory: 'plates',
    estimates: () => [0, 1],
  })
  assert.deepEqual(metadataCalls, ['plates/part.gcode'])
  assert.deepEqual(files, [
    { name: 'plates/sub', size: 0, modified: 9, directory: true },
    { name: 'plates/part.gcode', size: 2, modified: 3, estimatedTime: 12 },
  ])
})
