import { describe, expect, it, vi } from 'vitest'
import type { FileListResult } from '../../packages/farm-protocol/src/file-list.ts'
import {
  createKobraFilePicker,
  selectedPreview,
  type KobraFilePickerContext,
} from '../../apps/farm/app/utils/kobra-file-picker.ts'
import { filePickerBinding } from '../../apps/farm/app/utils/moonraker-file-picker-availability.ts'

// Literal Moonraker detail frame capabilities as normalised by the Connector.
const moonrakerFrame = {
  printerKey: 'printer_1',
  capabilities: ['console', 'files', 'heaters'] as const,
}

describe('file picker availability', () => {
  it('offers Moonraker only for a live frame of this printer listing files', () => {
    expect(
      filePickerBinding({
        frame: {
          ...moonrakerFrame,
          capabilities: [...moonrakerFrame.capabilities],
        },
        printerKey: 'printer_1',
        live: true,
      }),
    ).toBe('moonraker')
  })

  it('refuses a missing or revoked files capability', () => {
    expect(
      filePickerBinding({
        frame: {
          printerKey: 'printer_1',
          capabilities: ['console', 'heaters'],
        },
        printerKey: 'printer_1',
        live: true,
      }),
    ).toBeUndefined()
    expect(
      filePickerBinding({
        frame: undefined,
        printerKey: 'printer_1',
        live: true,
      }),
    ).toBeUndefined()
  })

  it('refuses a stale, degraded or foreign Moonraker binding', () => {
    const frame = { printerKey: 'printer_1', capabilities: ['files' as const] }
    expect(
      filePickerBinding({ frame, printerKey: 'printer_1', live: false }),
    ).toBeUndefined()
    expect(
      filePickerBinding({ frame, printerKey: 'printer_2', live: true }),
    ).toBeUndefined()
  })

  it('never treats another vendor advertising files as Moonraker', () => {
    for (const vendor of ['bambu', 'creality', 'anycubic'] as const)
      expect(
        filePickerBinding({
          frame: { printerKey: 'printer_1', vendor, capabilities: ['files'] },
          printerKey: 'printer_1',
          live: true,
        }),
      ).toBeUndefined()
  })

  it('keeps the Kobra X rule unchanged', () => {
    for (const live of [true, false])
      expect(
        filePickerBinding({
          frame: {
            printerKey: 'printer_9',
            vendor: 'kobra-x',
            capabilities: [],
          },
          printerKey: 'printer_1',
          live,
        }),
      ).toBe('kobra-x')
  })
})

describe('Moonraker read through the existing picker controller', () => {
  const context: KobraFilePickerContext = {
    farmId: 'farm_1',
    assignmentId: 'assignment_1',
    agentId: 'agent_1',
    printerKey: 'printer_1',
    keyId: 'key_1',
  }
  // Literal generic files.list result as the Moonraker list target returns it.
  const literal: FileListResult = {
    type: 'files.list.result',
    request_id: 'request_1',
    printer_key: 'printer_1',
    ok: true,
    files: [
      { name: 'subdir', size: 0, modified: 1700000, directory: true },
      {
        name: 'benchy.gcode',
        size: 4096,
        modified: 1700000,
        estimatedTime: 3723,
        layers: 218,
      },
      { name: 'cube.gcode', size: 512, modified: 1700001 },
    ],
  }

  it('lists once, closes the session, never selects or commands', async () => {
    const session = {
      listFiles: vi.fn(async (_key: string) => literal),
      sendFile: vi.fn(),
      issueControlCommand: vi.fn(),
      close: vi.fn(),
      dispose: vi.fn(async () => {}),
    }
    const connect = vi.fn(async () => session)
    const picker = createKobraFilePicker({
      connect,
      changed: () => {},
      pickerFileRemoved: () => {},
    })
    picker.setContext(context)
    await picker.refresh()

    expect(connect).toHaveBeenCalledTimes(1)
    expect(session.listFiles).toHaveBeenCalledTimes(1)
    expect(session.listFiles).toHaveBeenCalledWith('printer_1')
    expect(session.close).toHaveBeenCalled()
    expect(session.dispose).toHaveBeenCalledTimes(1)
    expect(session.sendFile).not.toHaveBeenCalled()
    expect(session.issueControlCommand).not.toHaveBeenCalled()
    expect(picker.state.rows.map((row) => row.name)).toEqual([
      'benchy.gcode',
      'cube.gcode',
    ])
    expect(picker.state.selectedName).toBe('')

    expect(picker.select('benchy.gcode')).toBe('benchy.gcode')
    expect(selectedPreview(picker.state)).toEqual({
      name: 'benchy.gcode',
      duration: '1 h 2 min 3 s',
      layers: '218 camadas',
    })
    expect(session.issueControlCommand).not.toHaveBeenCalled()
    picker.dispose()
  })
})
