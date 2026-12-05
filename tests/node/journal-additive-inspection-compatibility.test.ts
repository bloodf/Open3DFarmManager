import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  openCommandJournal,
  closeCommandJournal,
} from '../../packages/connector/src/control/command-journal.ts'

for (const version of [20, 21]) {
  for (const mutation of [
    {
      name: 'orphan receipt',
      sql: "INSERT INTO replay_inspections VALUES('orphan','inspection','writer',1000,'{}')",
      error: /Invalid command journal inspection history/,
    },
    {
      name: 'extra index',
      sql: 'CREATE INDEX imported_inspection ON replay_inspections(writer_id)',
      error: /Invalid command journal schema/,
    },
    {
      name: 'tampered inspection table',
      sql: 'ALTER TABLE replay_inspections ADD COLUMN imported TEXT',
      error: /Invalid command journal schema/,
    },
  ]) {
    test(`v${version} additive inspection rejects ${mutation.name} without migrating`, () => {
      const directory = mkdtempSync(
        join(tmpdir(), 'journal-additive-negative-'),
      )
      try {
        const journal = openCommandJournal({ directory, clock: () => 1000 })
        closeCommandJournal(journal)
        const path = join(directory, 'pause-commands.sqlite')
        const database = new DatabaseSync(path)
        try {
          database.exec('PRAGMA foreign_keys=OFF')
          if (version === 20)
            database.exec('DROP TABLE original_browser_provenance')
          database.exec(`PRAGMA user_version=${version}`)
          database.exec(mutation.sql)
        } finally {
          database.close()
        }
        assert.throws(() => {
          const reopened = openCommandJournal({ directory, clock: () => 1000 })
          closeCommandJournal(reopened)
        }, mutation.error)
        const unchanged = new DatabaseSync(path)
        try {
          assert.equal(
            unchanged.prepare('PRAGMA user_version').get()?.user_version,
            version,
          )
          if (version === 20)
            assert.equal(
              unchanged
                .prepare(
                  "SELECT name FROM sqlite_schema WHERE name='original_browser_provenance'",
                )
                .get(),
              undefined,
            )
          if (mutation.name === 'orphan receipt')
            assert.equal(
              unchanged
                .prepare('SELECT count(*) AS n FROM replay_inspections')
                .get()?.n,
              1,
            )
        } finally {
          unchanged.close()
        }
      } finally {
        rmSync(directory, { recursive: true, force: true })
      }
    })
  }
}
