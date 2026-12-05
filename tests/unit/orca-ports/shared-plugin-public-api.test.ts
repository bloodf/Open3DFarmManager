// SPDX-License-Identifier: AGPL-3.0-or-later
import { describe, expect, it } from 'vitest'
import {
  classifyUsageApplication,
  describeSpoolmanError,
  prepareU1Gcode,
  U1GcodeRefusal,
  rfidSkip,
  rfidUnskip,
  filamentDensity,
  history_export_period_start,
  history_period_start,
  kobraCameraArgv,
  kobraDiscoverySearchPacket,
  kobraDiscoveryLanAddress,
  kobraDiscoveryHeaders,
  isKobraDiscoveryPrinterReply,
  KOBRA_MQTT_MAX_LENGTH,
  KOBRA_MQTT_MAX_PACKET,
  MqttError,
  encodeKobraMqttLength,
  decodeKobraMqttLength,
  splitKobraMqttPackets,
  parseKobraMqttPublish,
  type MqttPacket,
  kobraUsageAckPrinterIdent,
  kobraUsageIdentityJobKey,
  kobraUsageIdentityPrinterIdent,
  openEdgeCount,
  ORGANIZER_MAX_COPIES,
  ORGANIZER_NEST_MAX_COPIES,
  organizerErrorEn,
  sameU1Printer,
  type HistoryExportLocalClock,
  type HistoryPeriodLocalClock,
} from '../../../packages/shared/src/index.ts'

const localtime = () => ({
  year: 2024,
  month: 12,
  day: 31,
  hour: 23,
  minute: 59,
  second: 59,
})
const year_start = (year: number) => (year === 2024 ? 1704085200 : 0)

describe('shared package entrypoint', () => {
  it('serves embedder geometry and material helpers', () => {
    const positions = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1]
    expect(openEdgeCount([{ positions, indices: [0, 1, 2] }])).toBe(3)
    expect(openEdgeCount([{ positions, indices: [0, 1, 2, 2, 1, 0] }])).toBe(0)
    expect(filamentDensity('0.199', 'petg-cf')).toBe(1.27)
    expect(filamentDensity('invalid', 'unknown', 2)).toBe(2)
  })

  it('serves Kobra helpers and keeps both usage identity variants apart', () => {
    expect(() => kobraCameraArgv('ftp://x')).toThrow('not a camera stream URL')
    expect(kobraUsageAckPrinterIdent(' HTTP://Printer:80/path ')).toBe(
      'printer:80',
    )
    expect(kobraUsageIdentityPrinterIdent('cloud:ABC')).toBe('cloud:abc')
    expect(kobraUsageIdentityPrinterIdent(null)).toBe('')
    expect(kobraUsageIdentityJobKey(' /Gcodes/Dir\\Part.GCode/ ')).toBe(
      'dir/part.gcode',
    )
  })

  it('serves passive Kobra discovery helpers', () => {
    const reply = new TextEncoder().encode(
      'HTTP/1.1 200 OK\r\nST: ac:3dprinter\r\nLocation: http://192.168.1.8:18910/\r\nST: ignored\r\n\r\n',
    )
    expect(
      new TextDecoder().decode(kobraDiscoverySearchPacket('ac:3dprinter')),
    ).toBe(
      'M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ac:3dprinter\r\n\r\n',
    )
    expect(kobraDiscoveryLanAddress('192.168.1.8')).toBe(true)
    expect(kobraDiscoveryLanAddress('8.8.8.8')).toBe(false)
    expect({ ...kobraDiscoveryHeaders(reply) }).toEqual({
      ST: 'ac:3dprinter',
      LOCATION: 'http://192.168.1.8:18910/',
    })
    expect(isKobraDiscoveryPrinterReply(reply)).toBe(true)
    expect(
      isKobraDiscoveryPrinterReply(new TextEncoder().encode('unrelated')),
    ).toBe(false)
  })

  it('serves Kobra MQTT framing helpers', () => {
    expect(KOBRA_MQTT_MAX_LENGTH).toBe(268435455)
    expect(KOBRA_MQTT_MAX_PACKET).toBe(4194304)
    expect(Array.from(encodeKobraMqttLength(128))).toEqual([128, 1])
    expect(decodeKobraMqttLength([128, 1], 0)).toEqual([128, 2])
    expect(() => decodeKobraMqttLength([128, 128, 128, 128], 0)).toThrow(
      MqttError,
    )
    const bytes = [0x30, 5, 0, 1, 0x61, 0x68, 0x69, 0x30]
    const packets: MqttPacket[] = splitKobraMqttPackets(bytes)
    expect(packets).toEqual([[3, 0, Uint8Array.from([0, 1, 0x61, 0x68, 0x69])]])
    expect(bytes).toEqual([0x30])
    expect(parseKobraMqttPublish(0, packets[0]![2])).toEqual([
      'a',
      Uint8Array.from([0x68, 0x69]),
    ])
  })

  it('serves organizer messages and both copy limits', () => {
    expect(ORGANIZER_MAX_COPIES).toBe(300)
    expect(ORGANIZER_NEST_MAX_COPIES).toBe(300)
    expect(
      organizerErrorEn({ code: 'plate_gone', plate: 2, plates: 1 })[0],
    ).toBe('Plate 2 does not exist: the project has 1 plate.')
    expect(() => organizerErrorEn({ code: 'bad_copies' })).toThrow()
  })

  it('serves both spooler period helpers under distinct names', () => {
    const periodClock: HistoryPeriodLocalClock = { localtime, year_start }
    const exportClock: HistoryExportLocalClock = { localtime, year_start }
    expect(history_period_start('90', 10000000, periodClock)).toBe(2224000)
    expect(history_period_start('unknown', 10000000, periodClock)).toBe(7408000)
    expect(history_export_period_start('year', 1735707599, exportClock)).toBe(
      1704085200,
    )
    expect(history_export_period_start('all', 10000000, exportClock)).toBe(0)
    expect(history_export_period_start(null, 10000000, exportClock)).toBe(
      7408000,
    )
  })

  it('serves U1 printer matching', () => {
    expect(sameU1Printer(' "HTTP://Printer.Local/" ', 'printer.local')).toBe(
      true,
    )
    expect(sameU1Printer('printer.local:80', 'printer.local')).toBe(false)
  })
  it('classifies usage evidence and describes spoolman errors', () => {
    expect(
      classifyUsageApplication({
        kind: 'failure',
        failure: { kind: 'http', status: 400 },
      }),
    ).toBe('refused')
    expect(
      classifyUsageApplication({
        kind: 'failure',
        failure: { kind: 'http', status: 500 },
      }),
    ).toBe('uncertain')
    expect(
      describeSpoolmanError({ kind: 'runtime', message: 'denied' }),
    ).toEqual({ kind: 'refusal', message: 'denied' })
  })

  it('prepares U1 whole-bed mesh and probing fan policies', () => {
    expect(
      prepareU1Gcode(
        ['PRINT_START', 'BED_MESH_CALIBRATE MESH_MIN=0,0 Z_OFFSET=-.25'],
        {
          purifier: 'off',
          version: '1',
          wholeBedMesh: true,
          fanOffProbing: true,
        },
      ).lines,
    ).toEqual([
      '; u1control: version 1',
      'PRINT_START',
      '; u1control: whole-bed mesh (was: BED_MESH_CALIBRATE MESH_MIN=0,0 Z_OFFSET=-.25)',
      'M107 ; u1control: fan off while probing',
      'BED_MESH_CALIBRATE PROBE_COUNT=11,11 Z_OFFSET=-.25',
    ])
    expect(() =>
      prepareU1Gcode(['PRINT_START\nG28 Z'], { purifier: 'off', version: '1' }),
    ).toThrow(U1GcodeRefusal)
  })

  it('skips and clears RFID tags through the root', () => {
    expect(rfidSkip({}, 'p', 'aa:aa:aa:aa')).toEqual({
      rfid_skip: { p: ['AAAAAAAA'] },
    })
    expect(rfidSkip({}, '', 'AAAAAAAA')).toBeNull()
    expect(rfidUnskip()).toEqual({ rfid_skip: {} })
  })
})
