import { chmod, mkdtemp, realpath } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'

// Chromium binds its process-singleton Unix socket under TMPDIR and aborts when
// the path does not fit sockaddr_un.sun_path: 108 bytes on Linux and 104 on
// macOS, including the final NUL.
const SOCKET_PATH_BYTES = { linux: 107, darwin: 103 } as const
/** Longest tail the browser appends (branded Chrome uses a shorter name). */
export const BROWSER_SOCKET_SUFFIX =
  '/.org.chromium.Chromium.XXXXXX/SingletonSocket'
const PREFIX = 'o3b-'

/**
 * Creates a unique owner-only directory to hand to a browser process as TMPDIR,
 * independent of how long the caller's own TMPDIR or work root is. The default
 * base is the system's sticky `/tmp`. Throws before creating anything when the
 * browser's socket path could not fit. The caller owns and removes the result.
 */
export async function createBrowserTempDirectory(
  base = '/tmp',
  platform: NodeJS.Platform = process.platform,
): Promise<string> {
  if (platform !== 'linux' && platform !== 'darwin')
    throw new Error(
      `Browser temporary directory is unsupported on ${platform}; use Linux or macOS`,
    )
  if (!isAbsolute(base))
    throw new Error('Browser temporary base must be an absolute path')
  // Measure the real path: macOS resolves /tmp to /private/tmp.
  const prefix = join(await realpath(base), PREFIX)
  const bytes = Buffer.byteLength(prefix + 'XXXXXX' + BROWSER_SOCKET_SUFFIX)
  const limit = SOCKET_PATH_BYTES[platform]
  if (bytes > limit)
    throw new Error(
      `Browser socket path would need ${bytes} bytes, over the ${platform} limit of ${limit}: use a shorter temporary base than ${base}`,
    )
  const directory = await mkdtemp(prefix)
  await chmod(directory, 0o700)
  return directory
}
