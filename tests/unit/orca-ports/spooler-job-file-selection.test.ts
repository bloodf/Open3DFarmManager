// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/spooler@084e3da36b57d3cbe24fe173d6a4cb448cba7030

import { describe, expect, it } from 'vitest'
import fixtures from '../../../third_party/orca-ports/spooler-job-file-selection/source-fixtures.json'
import {
  selectSpoolerJobFile,
  spoolerJobFolders,
  spoolerJobNames,
  type SpoolerJobFolder,
  type SpoolerJobListing,
} from '../../../packages/shared/src/orca-spooler/spooler-job-file-selection'

const encoder = new TextEncoder()

function snapshots(
  listings: Partial<
    Record<SpoolerJobFolder, string | readonly number[] | Uint8Array>
  >,
): SpoolerJobListing[] {
  return spoolerJobFolders.map((folder) => {
    const listing = listings[folder]
    if (listing === undefined) return { kind: 'unavailable', folder }
    const bytes =
      typeof listing === 'string'
        ? encoder.encode(listing)
        : listing instanceof Uint8Array
          ? listing
          : Uint8Array.from(listing)
    return { kind: 'listed', folder, bytes }
  })
}

describe('Spooler job file selection', () => {
  it.each(fixtures)('$description', ({ job, listings, names, path }) => {
    expect(spoolerJobNames(job)).toEqual(names)
    expect(selectSpoolerJobFile(job, snapshots(listings))).toEqual(
      path === null ? { kind: 'not-found' } : { kind: 'found', path },
    )
  })

  it('refuses sparse, duplicated and out-of-order folder snapshots', () => {
    const job = { name: 'Part' }
    const listings = snapshots({ '/cache': 'Part.3mf' })
    expect(selectSpoolerJobFile(job, listings.slice(1))).toEqual({
      kind: 'refused',
      reason: 'listing-order',
    })
    expect(
      selectSpoolerJobFile(job, [
        { kind: 'unavailable', folder: '/cache' },
        ...listings.slice(1),
      ]),
    ).toEqual({
      kind: 'refused',
      reason: 'listing-order',
    })
    expect(selectSpoolerJobFile(job, [...listings].reverse())).toEqual({
      kind: 'refused',
      reason: 'listing-order',
    })
  })

  it('accepts the exact source byte cap and refuses an oversized earlier folder', () => {
    const listing = new Uint8Array(4 * 1024 * 1024).fill(32)
    listing.set(encoder.encode('Part.3mf\n'))
    expect(
      selectSpoolerJobFile({ name: 'Part' }, snapshots({ '/': listing })),
    ).toEqual({
      kind: 'found',
      path: '/Part.3mf',
    })
    expect(
      selectSpoolerJobFile(
        { name: 'Part' },
        snapshots({
          '/': new Uint8Array(4 * 1024 * 1024 + 1),
          '/cache': 'Part.3mf',
        }),
      ),
    ).toEqual({ kind: 'refused', reason: 'listing-size', folder: '/' })
  })

  it('refuses when the total bytes across examined folders exceed the limit', () => {
    const listing = new Uint8Array(4 * 1024 * 1024).fill(32)
    expect(
      selectSpoolerJobFile(
        { name: 'Part' },
        snapshots({
          '/': listing,
          '/cache': listing,
          '/model': listing,
          '/sdcard': listing,
          '/sdcard/cache': 'Part.3mf',
        }),
      ),
    ).toEqual({
      kind: 'refused',
      reason: 'total-listing-size',
      folder: '/sdcard/cache',
    })
  })

  it('counts even empty lines toward the total entry limit before choosing a match', () => {
    const listing = '\n'.repeat(50_000)
    expect(
      selectSpoolerJobFile(
        { name: 'Part' },
        snapshots({
          '/': listing,
          '/cache': listing,
          '/model': 'Part.3mf',
        }),
      ),
    ).toEqual({
      kind: 'refused',
      reason: 'listing-entry-count',
      folder: '/model',
    })
  })

  it('refuses oversized job fields before attempting selection', () => {
    expect(
      selectSpoolerJobFile({ file: 'x'.repeat(4097) }, snapshots({})),
    ).toEqual({
      kind: 'refused',
      reason: 'job-size',
    })
  })
})
