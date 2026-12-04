import { describe, expect, it } from 'vitest'
import {
  planEmbedderExportStem,
  type EmbedderExportStemInput,
} from '../../../packages/shared/src/orca-embedder/embedder-export-stem'

const snapshots: EmbedderExportStemInput = {
  projectPath: 'Part.3mf',
  storage: { kind: 'posix' },
  timestamp: '20261204-205900',
  jobTag: 'ab12cd',
  attempt: 1,
}

describe('planEmbedderExportStem', () => {
  it('keeps the original basename after chained copy suffixes, including Unicode decimal digits', () => {
    expect(
      planEmbedderExportStem({
        ...snapshots,
        projectPath:
          'C:\\private/parent\\  Pe\u0001ça-embedder-٢٠٢٦١٢٠٤-٢٠٥٩-ab12cd-٣-embedder-20261204-210000.3mf',
        attempt: 99,
      }),
    ).toEqual({
      kind: 'planned',
      stem: 'Peça',
      filename: 'Peça-embedder-20261204-205900-ab12cd-99.3mf',
    })
  })

  it('uses Python extension and whitespace semantics', () => {
    expect(
      planEmbedderExportStem({
        ...snapshots,
        projectPath: '/private/\u0085...config.3mf',
      }),
    ).toEqual({
      kind: 'planned',
      stem: '...config',
      filename: '...config-embedder-20261204-205900-ab12cd.3mf',
    })
    expect(
      planEmbedderExportStem({ ...snapshots, projectPath: '...hidden' }),
    ).toEqual({
      kind: 'planned',
      stem: '...hidden',
      filename: '...hidden-embedder-20261204-205900-ab12cd.3mf',
    })
    expect(
      planEmbedderExportStem({
        ...snapshots,
        projectPath: 'Test-embedder-20261204-2059\u0000.3mf',
      }),
    ).toEqual({
      kind: 'planned',
      stem: 'Test-embedder-20261204-2059',
      filename:
        'Test-embedder-20261204-2059-embedder-20261204-205900-ab12cd.3mf',
    })
  })

  it('uses untitled for a missing project path or a basename without a stem', () => {
    const expected = {
      kind: 'planned',
      stem: 'untitled',
      filename: 'untitled-embedder-20261204-205900-ab12cd.3mf',
    }
    expect(planEmbedderExportStem({ ...snapshots, projectPath: null })).toEqual(
      expected,
    )
    expect(
      planEmbedderExportStem({ ...snapshots, projectPath: '/private/' }),
    ).toEqual(expected)
    expect(
      planEmbedderExportStem({ ...snapshots, projectPath: '\u0085\u0000.3mf' }),
    ).toEqual(expected)
  })

  it('clips POSIX stems at a whole code point and reserves room for the longest retry', () => {
    const fitted = 'é'.repeat(100) + 'AB'
    const projectPath = fitted + '😀X.3mf'
    expect(planEmbedderExportStem({ ...snapshots, projectPath })).toEqual({
      kind: 'planned',
      stem: fitted,
      filename: fitted + '-embedder-20261204-205900-ab12cd.3mf',
    })
    expect(
      planEmbedderExportStem({ ...snapshots, projectPath, attempt: 99 }),
    ).toEqual({
      kind: 'planned',
      stem: fitted,
      filename: fitted + '-embedder-20261204-205900-ab12cd-99.3mf',
    })
  })

  it('counts UTF-16 units against the Windows full path and component limits', () => {
    expect(
      planEmbedderExportStem({
        ...snapshots,
        projectPath: 'A😀B.3mf',
        storage: { kind: 'windows', folderUnits: 204 },
      }),
    ).toEqual({
      kind: 'planned',
      stem: 'A😀',
      filename: 'A😀-embedder-20261204-205900-ab12cd.3mf',
    })
    const fitted = '界'.repeat(203)
    expect(
      planEmbedderExportStem({
        ...snapshots,
        projectPath: fitted + 'X.3mf',
        storage: { kind: 'windows', folderUnits: 3 },
      }),
    ).toEqual({
      kind: 'planned',
      stem: fitted,
      filename: fitted + '-embedder-20261204-205900-ab12cd.3mf',
    })
  })

  it('refuses a split surrogate pair and clips the default stem when necessary', () => {
    expect(
      planEmbedderExportStem({
        ...snapshots,
        projectPath: '😀.3mf',
        storage: { kind: 'windows', folderUnits: 206 },
      }),
    ).toEqual({ kind: 'refused', reason: 'path_too_long' })
    expect(
      planEmbedderExportStem({
        ...snapshots,
        projectPath: '/private/\u0000.3mf',
        storage: { kind: 'windows', folderUnits: 199 },
      }),
    ).toEqual({
      kind: 'planned',
      stem: 'untitled',
      filename: 'untitled-embedder-20261204-205900-ab12cd.3mf',
    })
    expect(
      planEmbedderExportStem({
        ...snapshots,
        projectPath: '/private/\u0000.3mf',
        storage: { kind: 'windows', folderUnits: 200 },
      }),
    ).toEqual({
      kind: 'planned',
      stem: 'untitle',
      filename: 'untitle-embedder-20261204-205900-ab12cd.3mf',
    })
  })

  it.each([
    { timestamp: '20261204-2059' },
    { jobTag: '/ab12c' },
    { attempt: 0 },
    { attempt: 1.5 },
    { attempt: 100 },
    { storage: { kind: 'windows' as const, folderUnits: 0 } },
    { projectPath: '\ud800.3mf' },
    { projectPath: 'a'.repeat(32_768) },
  ])('refuses a malformed or oversized snapshot', (overrides) => {
    expect(planEmbedderExportStem({ ...snapshots, ...overrides })).toEqual({
      kind: 'refused',
      reason: 'invalid_input',
    })
  })
})
