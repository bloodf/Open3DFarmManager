import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'

const hashes = {
  'android-arm64':
    '208d985a2e8af557e50dc7041a7cb93d10d545c863e6b9ea8b0731c9fcd0ab0b',
  'darwin-arm64':
    'b90522e3211f9d8152a906a0a86638d26c5b7ea6d29d03760ac3532dc081d42c',
  'darwin-x64':
    'd755503846c945fd17a4408199b456a2e568ac78acf51e86ac3b3d352e528e6a',
  'linux-arm64-gnu':
    'efe91fae1c49d91983da38767ffdfa6d86036db450c6ddbb1063d4f3f82b7f49',
  'linux-arm64-musl':
    'd7a645d6a409421384f2e570f6cf78dc4b44a84b67ea12ee9253841f3f3c0246',
  'linux-x64-gnu':
    '2b7c325bd57d1f3315c8633ccd4ffb675d67adc9587ce767620c94c2020487c4',
  'linux-x64-musl':
    'd6dcc20b0b33af736827f6059a53cb24d3a56aa9afdf6a67fafaa700d9faec1a',
  'win32-arm64-msvc':
    'cbcb3a1f20cbbe3f4ca7240976d21a3e03486c4e16c5c50aad861e46492a2c4a',
  'win32-x64-msvc':
    '0e42570b87cd1d657f619640b179c96268683b6b0f213b1ccffb91f5e7bf1f63',
}
export function verifyNative(name, bytes) {
  const actual = createHash('sha256').update(bytes).digest('hex')
  if (!hashes[name] || actual !== hashes[name])
    throw new Error(`Unverified node-datachannel binary: ${name} (${actual})`)
}
export function verifyInstalledNative() {
  const require = createRequire(import.meta.url)
  const wrapperEntry = require.resolve('node-datachannel')
  const wrapperRequire = createRequire(wrapperEntry)
  const wrapperRoot = resolve(dirname(wrapperEntry), '../../..')
  const wrapper = JSON.parse(
    readFileSync(join(wrapperRoot, 'package.json'), 'utf8'),
  )
  if (wrapper.version !== '0.33.7') {
    throw new Error(`Unverified node-datachannel version: ${wrapper.version}`)
  }

  // Both ESM and CJS loaders try these local builds before the npm prebuilt.
  for (const root of [wrapperRoot, join(wrapperRoot, 'dist')]) {
    for (const directory of ['build', 'build/Release', 'build/Debug']) {
      const candidate = join(root, directory, 'node_datachannel.node')
      if (existsSync(candidate))
        throw new Error(`Unverified local node-datachannel build: ${candidate}`)
    }
  }

  const libc =
    process.platform === 'linux'
      ? wrapperRequire('detect-libc').familySync()
      : null
  const suffix =
    process.platform === 'linux'
      ? libc === 'glibc'
        ? '-gnu'
        : libc === 'musl'
          ? '-musl'
          : '-unknown'
      : process.platform === 'win32'
        ? '-msvc'
        : ''
  const name = `${process.platform}-${process.arch}${suffix}`
  const platformPackage = `@node-datachannel/${name}`
  const bindingPath = wrapperRequire.resolve(platformPackage)
  const manifest = JSON.parse(
    readFileSync(join(dirname(bindingPath), 'package.json'), 'utf8'),
  )
  if (
    manifest.name !== platformPackage ||
    manifest.version !== wrapper.version
  ) {
    throw new Error(
      `Unverified node-datachannel package: ${manifest.name}@${manifest.version}`,
    )
  }
  verifyNative(name, readFileSync(bindingPath))
}
