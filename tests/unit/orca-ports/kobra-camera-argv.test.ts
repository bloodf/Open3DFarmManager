// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570
import { describe, expect, it } from 'vitest'
import { kobraCameraArgv } from '../../../packages/shared/src/orca-kobra/kobra-camera-argv'

describe('Kobra camera argv', () => {
  it('matches the RTSP command, including the default executable', () => {
    expect(kobraCameraArgv('RTSP://camera/stream')).toEqual([
      'ffmpeg',
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'warning',
      '-fflags',
      'nobuffer',
      '-flags',
      'low_delay',
      '-timeout',
      '10000000',
      '-probesize',
      '32',
      '-analyzeduration',
      '0',
      '-rtsp_transport',
      'tcp',
      '-i',
      'RTSP://camera/stream',
      '-an',
      '-vf',
      'fps=10,scale=640:-2',
      '-f',
      'image2pipe',
      '-vcodec',
      'mjpeg',
      '-q:v',
      '5',
      '-flush_packets',
      '1',
      'pipe:1',
    ])
  })
  it.each(['http://x', 'HTTPS://x'])(
    'matches the HTTP command for %s',
    (url) => {
      expect(kobraCameraArgv(url, '/custom/ffmpeg')).toEqual([
        '/custom/ffmpeg',
        '-nostdin',
        '-hide_banner',
        '-loglevel',
        'warning',
        '-fflags',
        'nobuffer',
        '-flags',
        'low_delay',
        '-timeout',
        '10000000',
        '-use_wallclock_as_timestamps',
        '1',
        '-probesize',
        '500000',
        '-analyzeduration',
        '500000',
        '-i',
        url,
        '-an',
        '-vf',
        'fps=10,scale=640:-2',
        '-f',
        'image2pipe',
        '-vcodec',
        'mjpeg',
        '-q:v',
        '5',
        '-flush_packets',
        '1',
        'pipe:1',
      ])
    },
  )
  it.each([
    null,
    42,
    '',
    'rtsp://',
    'http://',
    'https://',
    'ftp://x',
    ' rtsp://x',
  ])('rejects %s', (url) => {
    expect(() => kobraCameraArgv(url)).toThrow('not a camera stream URL')
  })
  it('preserves nonempty suffixes and explicit empty executable', () => {
    expect(kobraCameraArgv('http:// ', '')[0]).toBe('')
    expect(kobraCameraArgv('http://://x')).toContain('http://://x')
    expect(kobraCameraArgv('rtsp://?')[18]).toBe('rtsp://?')
  })
})
