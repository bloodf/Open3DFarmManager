import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  CURRENT_CONFIG_SCHEMA_VERSION,
  migrateConfig,
  readVersionedRuntimeConfig,
} from '../../packages/connector/src/config/version.ts'

const fixtures = [
  {
    name: 'Anycubic LAN',
    version: 5,
    collection: {
      anycubic: {
        printers: [
          {
            printerKey: 'anycubic',
            host: '192.168.1.10',
            port: 9883,
            modelId: 'model',
            deviceId: 'device',
            username: 'operator',
            passwordFile: '/private/anycubic.json',
            caFile: '/private/anycubic-ca.pem',
          },
        ],
      },
    },
  },
  {
    name: 'Creality',
    version: 4,
    collection: {
      creality: {
        printers: [
          {
            printerKey: 'creality',
            host: '192.168.1.11',
            port: 9999,
            httpPort: 80,
          },
        ],
      },
    },
  },
  {
    name: 'Bambu',
    version: 3,
    collection: {
      bambu: {
        printers: [
          {
            printerKey: 'bambu',
            host: '192.168.1.12',
            port: 8883,
            serial: 'serial',
            credentialFile: '/private/bambu.json',
            caFile: '/private/bambu-ca.pem',
            control: true,
          },
        ],
      },
    },
  },
  {
    name: 'KobraLink',
    version: 2,
    collection: {
      kobralink: {
        allowedOrigins: ['http://127.0.0.1:8000'],
        printers: [
          {
            backend: 'kobralink',
            version: 2,
            bridgeInstance: 'bridge',
            origin: 'http://127.0.0.1:8000',
            deviceId: 'device',
            id: 'id',
            printerKey: 'kobra',
            revision: 3,
            credentialFile: '/private/kobra.json',
          },
        ],
      },
    },
  },
  {
    name: 'Moonraker API key',
    version: 1,
    collection: {
      printers: [
        {
          printerKey: 'moon-key',
          origin: 'http://127.0.0.1:7125',
          apiKeyFile: '/private/moon-key.json',
        },
      ],
    },
  },
  {
    name: 'Moonraker user and password',
    version: 1,
    collection: {
      printers: [
        {
          printerKey: 'moon-user',
          origin: 'http://127.0.0.1:7126',
          apiKeyFile: '/private/moon-user-password.json',
        },
      ],
    },
  },
]

for (const { name, ...fixture } of fixtures) {
  for (const schemaVersion of [undefined, 1, CURRENT_CONFIG_SCHEMA_VERSION]) {
    test(`${name} survives schema ${schemaVersion ?? 'legacy'} reads and migration`, () => {
      const dir = mkdtempSync(join(tmpdir(), 'config-bindings-'))
      try {
        const path = join(dir, 'config.json')
        const runtime = {
          ...fixture,
          assignments: [{ assignment_id: 'assignment', printer_key: name }],
        }
        const input =
          schemaVersion === undefined ? runtime : { ...runtime, schemaVersion }
        const original = JSON.stringify(input)
        writeFileSync(path, original, { mode: 0o600 })
        assert.deepEqual(migrateConfig(input), {
          ...runtime,
          schemaVersion: CURRENT_CONFIG_SCHEMA_VERSION,
        })
        assert.deepEqual(readVersionedRuntimeConfig(path, false), runtime)
        assert.equal(readFileSync(path, 'utf8'), original)
        assert.deepEqual(readVersionedRuntimeConfig(path), runtime)
        assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), {
          ...runtime,
          schemaVersion: CURRENT_CONFIG_SCHEMA_VERSION,
        })
        if (schemaVersion !== CURRENT_CONFIG_SCHEMA_VERSION)
          assert.equal(readFileSync(`${path}.bak`, 'utf8'), original)
        assert.deepEqual(readVersionedRuntimeConfig(path), runtime)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })
  }
}
