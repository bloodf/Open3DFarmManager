// SPDX-License-Identifier: GPL-3.0-or-later
// Ported from bloodf/orca_organizer@c22d4d34cf408bccfe095c7208592604d95680ac
import { describe, expect, it } from 'vitest'
import {
  organizerBed,
  primeTower,
  type OrganizerConfig,
  type PrimeTowerItem,
} from '../../../packages/shared/src/orca-organizer/organizer-prime-tower'

const items: readonly PrimeTowerItem[] = [
  { printable: true, partCount: 1, filaments: [1, 2], painted: false },
]
const config = { enable_prime_tower: true, wipe_tower_x: 10, wipe_tower_y: 20 }
const tower = (cfg: OrganizerConfig = config, input = items, plate = 1) =>
  primeTower({ config: cfg, items: input, plate })

describe('upstream prime tower occupancy', () => {
  it('reserves the default square with brim as ordered triangles in mm', () => {
    expect(tower()).toEqual([
      [
        [7, 17],
        [48, 17],
        [48, 58],
      ],
      [
        [7, 17],
        [48, 58],
        [7, 58],
      ],
    ])
  })
  it('estimates depth from distinct slots, maximum purge and layer height', () => {
    expect(
      tower(
        {
          ...config,
          prime_tower_width: 10,
          prime_tower_brim_width: 1,
          filament_prime_volume: [10, 20],
          layer_height: 0.5,
        },
        [
          {
            printable: true,
            partCount: 1,
            filaments: [1, 2, 3, 3],
            painted: false,
          },
        ],
      ),
    ).toEqual([
      [
        [9, 19],
        [21, 19],
        [21, 29],
      ],
      [
        [9, 19],
        [21, 29],
        [9, 29],
      ],
    ])
    expect(
      tower({
        ...config,
        prime_tower_width: 10,
        prime_volume: 100,
        layer_height: 0.5,
      }),
    ).toEqual([
      [
        [7, 17],
        [23, 17],
        [23, 43],
      ],
      [
        [7, 17],
        [23, 43],
        [7, 43],
      ],
    ])
  })
  it('filters blank per-plate entries before selecting and falls back to first', () => {
    const cfg = {
      ...config,
      wipe_tower_x: ['', 10, null, 30],
      wipe_tower_y: [20, 40],
    }
    expect(tower(cfg, items, 2)).toEqual([
      [
        [27, 37],
        [68, 37],
        [68, 78],
      ],
      [
        [27, 37],
        [68, 78],
        [27, 78],
      ],
    ])
    expect(tower(cfg, items, 3)).toEqual(tower())
  })
  it('rotates about the tower origin before translating', () => {
    const result = tower({ ...config, wipe_tower_rotation_angle: 90 })
    expect(
      result
        ?.flat()
        .flatMap((point) => point)
        .map((value) => Math.round(value)),
    ).toEqual([13, 17, 13, 58, -28, 58, 13, 17, -28, 58, -28, 17])
  })
  it('preserves no-reservation states and enables painted single-slot geometry', () => {
    expect(tower({ ...config, enable_prime_tower: ['false'] })).toBeNull()
    expect(tower(config, [])).toBeNull()
    expect(
      tower(config, [
        { printable: false, partCount: 1, filaments: [1, 2], painted: true },
      ]),
    ).toBeNull()
    expect(
      tower(config, [
        { printable: true, partCount: 0, filaments: [1, 2], painted: true },
      ]),
    ).toBeNull()
    expect(
      tower(config, [
        { printable: true, partCount: 1, filaments: [1], painted: false },
      ]),
    ).toBeNull()
    expect(tower({ ...config, wipe_tower_x: [] })).toBeNull()
    expect(
      tower(config, [
        { printable: true, partCount: 1, filaments: [1], painted: true },
      ]),
    ).toEqual(tower())
  })
  it('retains Python numeric-zero defaults and rejects invalid settings', () => {
    expect(
      tower({
        ...config,
        prime_tower_width: 0,
        prime_tower_brim_width: 0,
        layer_height: 0,
      }),
    ).toEqual(tower())
    for (const patch of [
      { enable_prime_tower: 'maybe' },
      { prime_tower_width: '0' },
      { prime_tower_brim_width: -1 },
      { layer_height: Infinity },
      { wipe_tower_x: 'oops' },
      { filament_prime_volume: [-1] },
    ])
      expect(() => tower({ ...config, ...patch })).toThrow()
    expect(() => tower(config, items, 0)).toThrow('plate')
  })
})
describe('upstream bed polygons', () => {
  it('preserves coordinate order, negative coordinates and unknown short polygons', () => {
    expect(
      organizerBed({
        printable_area: ['-1x0', '20x0', '0x30'],
        bed_exclude_area: ['1x2', '3x4', '5x6'],
      }),
    ).toEqual({
      printable: [
        [-1, 0],
        [20, 0],
        [0, 30],
      ],
      excludes: [
        [
          [1, 2],
          [3, 4],
          [5, 6],
        ],
      ],
    })
    expect(organizerBed({ printable_area: ['0x0', '1x1'] })).toEqual({
      printable: null,
      excludes: [],
    })
    expect(() => organizerBed({ printable_area: ['bad'] })).toThrow()
  })
})
