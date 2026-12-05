// SPDX-License-Identifier: GPL-3.0-only
// Ported from bloodf/kobracontrol@94c76fd64d3600c7a43801a0540c799c0d6f9570

/** Return the upstream camera command arguments without starting a process. */
export function kobraCameraArgv(url: unknown, ffmpeg = 'ffmpeg'): string[] {
  if (
    typeof url !== 'string' ||
    !/^(rtsp|http|https):\/\//i.test(url) ||
    url.indexOf('://') + 3 === url.length
  )
    throw new Error('not a camera stream URL')

  const inputFlags = url.toLowerCase().startsWith('rtsp://')
    ? ['-probesize', '32', '-analyzeduration', '0', '-rtsp_transport', 'tcp']
    : [
        '-use_wallclock_as_timestamps',
        '1',
        '-probesize',
        '500000',
        '-analyzeduration',
        '500000',
      ]
  return [
    ffmpeg,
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
    ...inputFlags,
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
  ]
}
