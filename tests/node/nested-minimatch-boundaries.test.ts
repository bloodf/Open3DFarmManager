import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test, { after, before } from 'node:test'
import { pathToFileURL } from 'node:url'

// GHSA-c859-jr93-m5j4 (escape() must match only the literal) and
// GHSA-g3hv-75wg-m249 (bounded `**/..` preprocessing). Everything is resolved
// through archiver and readdir-glob, so an unrelated root copy of minimatch
// cannot satisfy these checks.
type Options = {
  windowsPathsNoEscape?: boolean
  magicalBraces?: boolean
  noext?: boolean
  optimizationLevel?: number
  braceExpandMax?: number
}
type Minimatch = {
  minimatch(path: string, pattern: string, options?: Options): boolean
  escape(text: string, options?: Options): string
  Minimatch: new (
    pattern: string,
    options?: Options,
  ) => { match(path: string): boolean }
}
type Globber = {
  on(event: 'match', listener: (match: { relative: string }) => void): Globber
  on(event: 'error', listener: (error: Error) => void): Globber
  on(event: 'end', listener: () => void): Globber
}
type ReaddirGlob = {
  ReaddirGlob: new (cwd: string, options: object) => Globber
}

const fromArchiver = createRequire(
  createRequire(import.meta.url).resolve('archiver'),
)
const readdirGlobCjsPath = fromArchiver.resolve('readdir-glob')
const fromReaddirGlob = createRequire(readdirGlobCjsPath)
const minimatchCjsPath = fromReaddirGlob.resolve('minimatch')
const cjs = fromReaddirGlob('minimatch') as Minimatch
// readdir-glob's ESM entry imports the package's separate ESM build.
const esm = (await import(
  pathToFileURL(join(dirname(minimatchCjsPath), '../esm/index.js')).href
)) as Minimatch
const globbers = {
  require: fromArchiver('readdir-glob') as ReaddirGlob,
  import: (
    (await import(
      pathToFileURL(join(dirname(readdirGlobCjsPath), 'index.mjs')).href
    )) as { default: ReaddirGlob }
  ).default,
}

test('readdir-glob resolves the patched minimatch', () => {
  const manifest = fromReaddirGlob('minimatch/package.json') as {
    version: string
    license: string
  }
  assert.equal(manifest.version, '11.0.10')
  assert.equal(manifest.license, 'BlueOak-1.0.0')
})

for (const [entry, library] of Object.entries({ require: cjs, import: esm })) {
  const { minimatch, escape } = library
  const literalOnly = (
    pattern: string,
    literal: string,
    others: string[],
    options: Options = {},
  ) => {
    assert.equal(
      minimatch(literal, pattern, options),
      true,
      `${pattern} must match ${literal}`,
    )
    for (const other of others)
      assert.equal(
        minimatch(other, pattern, options),
        false,
        `${pattern} must not match ${other}`,
      )
  }

  test(`${entry}: escaped leading ! and # stay literal`, () => {
    for (const options of [{}, { windowsPathsNoEscape: true }]) {
      literalOnly(
        escape('!secret.txt', options),
        '!secret.txt',
        ['passwd', 'secret.txt', '.env.production'],
        options,
      )
      literalOnly(
        escape('#notes.md', options),
        '#notes.md',
        ['notes.md', 'passwd'],
        options,
      )
    }
    const windows = { windowsPathsNoEscape: true }
    literalOnly(escape('!a', windows), '!a', ['a', 'b'], windows)
    // Without extglob support the Windows encoding must fail closed.
    for (const path of ['a', 'b', 'passwd'])
      assert.equal(
        minimatch(path, escape('!a', windows), { ...windows, noext: true }),
        false,
      )
  })

  test(`${entry}: escaped backslash survives brace expansion`, () => {
    literalOnly(`${escape('x\\*')}.{js,ts}`, 'x\\*.js', [
      'x\\anything.js',
      'x',
      'a',
      'passwd',
    ])
    assert.equal(
      minimatch('x\\anything', escape('x\\*{,}')),
      false,
      'user text must not supply a live wildcard',
    )
    const braces = { magicalBraces: true }
    literalOnly(`${escape('\\{', braces)}.{js,ts}`, '\\{.js', ['{.js'], braces)
  })

  test(`${entry}: Windows escaped braces stay literal`, () => {
    const options = { windowsPathsNoEscape: true, magicalBraces: true }
    const pattern = escape('x{a,b}', options)
    literalOnly(pattern, 'x{a,b}', ['xa', 'xb', 'x', 'a', 'passwd'], options)
    literalOnly(`${pattern}.{js,ts}`, 'x{a,b}.js', ['xa.js', 'x.js'], options)
  })

  test(`${entry}: sentinel characters cannot disable the protection`, () => {
    const privateUse = String.fromCharCode(
      ...Array.from({ length: 0xf8ff - 0xe000 + 1 }, (_, i) => 0xe000 + i),
    )
    literalOnly(
      `${escape(`x\\*${privateUse}`)}.{js,ts}`,
      `x\\*${privateUse}.js`,
      [`x\\ZZZ${privateUse}.js`],
    )
  })

  test(`${entry}: optimization level 2 bounds '**/..' splitting`, () => {
    // Eight segments would make at most a few hundred rows without the limit.
    const pattern = '**/../a/b/'.repeat(8) + 'c'
    assert.throws(
      () =>
        new library.Minimatch(pattern, {
          optimizationLevel: 2,
          braceExpandMax: 32,
        }),
      RangeError,
    )
    const ordinary = new library.Minimatch('x/**/../a/b', {
      optimizationLevel: 2,
      braceExpandMax: 32,
    })
    assert.equal(ordinary.match('x/a/b'), true)
    assert.equal(ordinary.match('x/a/c'), false)
  })
}

let fixture = ''
// Backslash is a path separator on Windows, so that file name is POSIX only.
const backslashNames = process.platform === 'win32' ? [] : ['x\\*.js']
const files = [
  'a.js',
  'b.ts',
  '.hidden.js',
  'Upper.JS',
  '!secret.txt',
  '#notes.md',
  'passwd',
  'sub/c.js',
  'sub/d.txt',
  'sub/deep/e.js',
  'skipped/f.js',
  ...backslashNames,
]

before(() => {
  fixture = mkdtempSync(join(tmpdir(), 'nested-minimatch-'))
  for (const file of files) {
    mkdirSync(dirname(join(fixture, file)), { recursive: true })
    writeFileSync(join(fixture, file), '')
  }
})

after(() => {
  if (fixture) rmSync(fixture, { recursive: true, force: true })
})

for (const [entry, library] of Object.entries(globbers)) {
  const glob = (options: object) =>
    new Promise<string[]>((resolve, reject) => {
      const matches: string[] = []
      new library.ReaddirGlob(fixture, options)
        .on('match', (match) => matches.push(match.relative))
        .on('error', reject)
        .on('end', () => resolve(matches.sort()))
    })
  const expectMatches = async (options: object, expected: string[]) =>
    assert.deepEqual(
      await glob(options),
      [...expected].sort(),
      JSON.stringify(options),
    )

  test(`${entry}: readdir-glob keeps normal pattern behaviour`, async () => {
    const visibleJs = [
      'a.js',
      'skipped/f.js',
      'sub/c.js',
      'sub/deep/e.js',
      ...backslashNames,
    ]
    await expectMatches({ pattern: '**/*.js' }, visibleJs)
    await expectMatches({ pattern: '**/*.js', dot: true }, [
      ...visibleJs,
      '.hidden.js',
    ])
    await expectMatches({ pattern: '**/*.js', nocase: true }, [
      ...visibleJs,
      'Upper.JS',
    ])
    await expectMatches({ pattern: '*.{js,ts}' }, [
      'a.js',
      'b.ts',
      ...backslashNames,
    ])
    await expectMatches({ pattern: ['sub/*', 'passwd'], nodir: true }, [
      'passwd',
      'sub/c.js',
      'sub/d.txt',
    ])
    await expectMatches({ pattern: 'sub/**', mark: true }, [
      'sub/',
      'sub/c.js',
      'sub/d.txt',
      'sub/deep/',
      'sub/deep/e.js',
    ])
    await expectMatches({ pattern: '*.js', matchBase: true }, visibleJs)
    await expectMatches({ pattern: '**', noglobstar: true, nodir: true }, [
      'Upper.JS',
      'a.js',
      'b.ts',
      '!secret.txt',
      '#notes.md',
      'passwd',
      ...backslashNames,
    ])
  })

  test(`${entry}: readdir-glob applies ignore and skip`, async () => {
    await expectMatches(
      {
        pattern: '**/*.js',
        ignore: [
          'sub/deep/**',
          'a.js',
          '.*',
          ...(backslashNames[0] ? ['x*'] : []),
        ],
        skip: 'skipped',
        dot: true,
      },
      ['sub/c.js'],
    )
  })

  test(`${entry}: escaped file names select only themselves`, async () => {
    for (const name of ['!secret.txt', '#notes.md'])
      await expectMatches({ pattern: cjs.escape(name), nodir: true }, [name])
    for (const name of backslashNames)
      await expectMatches(
        { pattern: `${cjs.escape(name.slice(0, -3))}.{js,ts}`, nodir: true },
        [name],
      )
  })
}
