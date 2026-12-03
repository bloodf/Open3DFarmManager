// SPDX-License-Identifier: MIT
// #348: npm workspaces are the only package manager. Static checks run by
// default; the install check needs the registry and is opt-in.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../', import.meta.url))
const read = (path) => readFileSync(join(root, path), 'utf8')
const json = (path) => JSON.parse(read(path))
const manifests = [
  'package.json',
  'apps/farm/package.json',
  'packages/connector/package.json',
  'packages/farm-protocol/package.json',
  'packages/shared/package.json',
  'packages/sim-cams/package.json',
  'packages/sim-tools/package.json',
  'packages/webrtc-experiment/package.json',
]
const tracked = spawnSync('git', ['-C', root, 'ls-files', '-z'], {
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
})
assert.equal(tracked.status, 0, tracked.stderr)
const files = tracked.stdout
  .split('\0')
  .filter(Boolean)
  .filter((path) => existsSync(join(root, path)))
const isDocument = (path) => path.endsWith('.md') || path.startsWith('docs/')
const thisTest = 'tests/node/e16-348.test.mjs'
// Spelled in pieces so this file never matches its own scan.
const legacy = `pn${'pm'}`
const keep = () => (text) => text
// Lines of one file whose pattern hits remain after `classify` removes the
// spans it proves are not a real use.
const hitsIn = (lines, pattern, classify = keep) => {
  const remaining = classify(lines)
  return lines.flatMap((text, index) => {
    return pattern.test(remaining(text, index)) ? [index + 1] : []
  })
}
const scan = (pattern, { skip = () => false, classify = keep } = {}) =>
  files
    .filter((path) => !isDocument(path) && path !== thisTest && !skip(path))
    .flatMap((path) => {
      let text
      try {
        text = read(path)
      } catch {
        return []
      }
      if (text.includes('\0')) return []
      const hits = hitsIn(text.split('\n'), pattern, classify)
      return hits.map((line) => `${path}:${line}`)
    })

// A test that denies the legacy manager is not a use of it. Only two exact
// shapes are removed before scanning: the denied regex literal of an
// `assert.doesNotMatch(subject, /.../flags)` call, and a "(no <manager>)"
// suffix in a test title. Everything else on the line is still scanned.
const legacyDenial =
  /\bassert\.doesNotMatch\(\s*[\w.]+,\s*\/(?:[^/\\\n]|\\.)+\/[a-z]*\s*\)/g
const legacyTitle = new RegExp(
  String.raw`^(\s*(?:test|it)\(\s*'[^'\n]*?)\s*\(no ${legacy}\)([^'\n]*')`,
)
const withoutLegacyDenials = () => (text) =>
  text.replace(legacyDenial, '').replace(legacyTitle, '$1$2')

// Package-local node_modules text that does not reach into this checkout's
// packages: a whole-line comment; a path joined onto a scratch directory the
// same file created with mkdtemp/createRunDir (or a same-named subdirectory
// of one); and an entry of a generated-path inventory that the file removes
// from the checkout only after filtering out every path that already existed.
const ownedFilter =
  /\bconst (\w+) = (\w+)\.filter\(\s*\(name\) => !existsSync\(join\(root, name\)\),?\s*\)/g
const rootRemoval = /for \(const name of ([^)]+)\)\s*removePath\(join\(root,/g
const inventoryEntry = /^\s*'[^'\n]+',?\s*$/
const joinedCall = /\bjoin\(\s*([\w$]+)\s*,\s*'[^'\n]*'\s*\)/g
const nestedPath = /'([\w$]+)\/[^'\n]*'/g
// Scratch names are read from the file's real syntax with the workspace's
// TypeScript parser, so comments and strings bind nothing. A name is scratch
// only when every binding of it anywhere in the file is a scratch binding: a
// mkdtemp/createRunDir result, an uninitialized let/var given only such
// results, or (for a child) `const name = join(scratchParent, 'name')`. Any
// other declaration, parameter, import, function or class name, destructuring,
// loop or catch variable, assignment or update of the name makes it and every
// name derived from it ambiguous, and a file that does not parse cleanly
// exempts nothing.
const requireFromRoot = createRequire(join(root, 'package.json'))
let typescript
const scratchCalls = new Set(['mkdtempSync', 'mkdtemp', 'lib.createRunDir'])
const bindingFacts = (ts, source) => {
  const facts = new Map()
  const add = (name, kind, parent) =>
    facts.set(name, [...(facts.get(name) ?? []), { kind, parent }])
  const addEvery = (node) => {
    if (ts.isIdentifier(node)) add(node.text, 'other')
    else ts.forEachChild(node, addEvery)
  }
  const unwrap = (node) =>
    ts.isAwaitExpression(node) || ts.isParenthesizedExpression(node)
      ? unwrap(node.expression)
      : node
  const isScratchCall = (node) => {
    let call = unwrap(node)
    if (
      ts.isCallExpression(call) &&
      ts.isIdentifier(call.expression) &&
      call.expression.text === 'realpath' &&
      call.arguments.length === 1
    )
      call = unwrap(call.arguments[0])
    return (
      ts.isCallExpression(call) &&
      scratchCalls.has(call.expression.getText(source))
    )
  }
  const childParent = (node, name) => {
    if (!node || !ts.isCallExpression(node)) return undefined
    const [parent, segment] = node.arguments
    const isChild =
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'join' &&
      node.arguments.length === 2 &&
      ts.isIdentifier(parent) &&
      ts.isStringLiteral(segment) &&
      segment.text === name
    return isChild ? parent.text : undefined
  }
  const isLoop = (node) =>
    ts.isForInStatement(node) || ts.isForOfStatement(node)
  const declare = (node) => {
    if (!ts.isIdentifier(node.name)) return addEvery(node.name)
    const name = node.name.text
    const list = node.parent
    const declared = ts.isVariableDeclarationList(list)
    const isConst = declared && (list.flags & ts.NodeFlags.Const) !== 0
    const looped = !declared || isLoop(list.parent)
    const parent = isConst ? childParent(node.initializer, name) : undefined
    if (looped) add(name, 'other')
    else if (!node.initializer) add(name, isConst ? 'other' : 'neutral')
    else if (isScratchCall(node.initializer)) add(name, 'root')
    else if (parent) add(name, 'child', parent)
    else add(name, 'other')
  }
  // Only a name or a destructuring pattern is rebound; a property is not.
  const rebound = (node) => {
    if (ts.isParenthesizedExpression(node)) return rebound(node.expression)
    if (ts.isIdentifier(node)) return node.text
    if (ts.isObjectLiteralExpression(node) || ts.isArrayLiteralExpression(node))
      addEvery(node)
    return undefined
  }
  const rebind = (node) => {
    const name = rebound(node)
    if (name) add(name, 'other')
  }
  const assign = (node) => {
    const name = rebound(node.left)
    const scratch =
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      isScratchCall(node.right)
    if (name) add(name, scratch ? 'root' : 'other')
  }
  const named = [
    ts.isFunctionDeclaration,
    ts.isFunctionExpression,
    ts.isClassDeclaration,
    ts.isClassExpression,
    ts.isEnumDeclaration,
    ts.isModuleDeclaration,
    ts.isImportClause,
    ts.isNamespaceImport,
    ts.isImportSpecifier,
    ts.isImportEqualsDeclaration,
  ]
  const isAssignment = (node) =>
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
    node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
  const updates = [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken]
  const isUpdate = (node) =>
    (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
    updates.includes(node.operator)
  const visit = (node) => {
    if (ts.isVariableDeclaration(node)) declare(node)
    else if (ts.isParameter(node)) addEvery(node.name)
    else if (named.some((is) => is(node)) && node.name) addEvery(node.name)
    else if (isAssignment(node)) assign(node)
    else if (isUpdate(node)) rebind(node.operand)
    else if (isLoop(node) && !ts.isVariableDeclarationList(node.initializer))
      rebind(node.initializer)
    ts.forEachChild(node, visit)
  }
  visit(source)
  return facts
}
const scratchNames = (text) => {
  const ts = (typescript ??= requireFromRoot('typescript'))
  const source = ts.createSourceFile(
    'scan.ts',
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  )
  const joinable = new Set()
  const children = new Set()
  const diagnostics = source.parseDiagnostics
  if (!Array.isArray(diagnostics) || diagnostics.length) {
    return { joinable, children }
  }
  const facts = bindingFacts(ts, source)
  const kindOf = (name, seen) => {
    const all = facts.get(name) ?? []
    if (!all.length || seen.includes(name)) return undefined
    const scratch = ({ kind }) => kind === 'root' || kind === 'neutral'
    if (all.every(scratch) && all.some(({ kind }) => kind === 'root'))
      return 'root'
    const derived = all.every(
      ({ kind, parent }) =>
        kind === 'child' && kindOf(parent, [...seen, name]) !== undefined,
    )
    return derived ? 'child' : undefined
  }
  for (const name of facts.keys()) {
    const kind = kindOf(name, [])
    if (kind) joinable.add(name)
    if (kind === 'child') children.add(name)
  }
  return { joinable, children }
}
const ownedInventories = (text) => {
  const removals = [...text.matchAll(rootRemoval)].map(([, list]) => list)
  return [...text.matchAll(ownedFilter)]
    .filter(([, owned]) => removals.includes(owned))
    .filter(([, , all]) => !removals.some((list) => list.includes(all)))
    .map(([, , all]) => all)
}
const withoutScratchAndOwnedPaths = (lines) => {
  const text = lines.join('\n')
  let names
  const scratch = () => (names ??= scratchNames(text))
  const inventory = new Set()
  for (const name of ownedInventories(text)) {
    const start = lines.indexOf(`const ${name} = [`)
    if (start < 0) continue
    const end = lines.indexOf(']', start)
    for (let index = start + 1; index < end; index++) {
      if (inventoryEntry.test(lines[index])) inventory.add(index)
    }
  }
  return (line, index) => {
    if (inventory.has(index) || /^\s*\/\//.test(line)) return ''
    return line
      .replace(joinedCall, (call, name) =>
        scratch().joinable.has(name) ? '' : call,
      )
      .replace(nestedPath, (path, name) =>
        scratch().children.has(name) ? '' : path,
      )
  }
}


test('legacy manager files and pin are gone; package-lock.json is committed', () => {
  assert.equal(existsSync(join(root, `${legacy}-lock.yaml`)), false)
  assert.equal(existsSync(join(root, `${legacy}-workspace.yaml`)), false)
  assert.ok(files.includes('package-lock.json'))
  const rootManifest = json('package.json')
  assert.equal(rootManifest.packageManager, undefined)
  assert.deepEqual(rootManifest.workspaces, ['apps/*', 'packages/*'])
  const lock = json('package-lock.json')
  assert.equal(lock.lockfileVersion, 3)
})

test('workspace dependencies use the npm range * and resolve to local packages', () => {
  const lock = json('package-lock.json')
  for (const path of manifests) {
    const manifest = json(path)
    for (const group of ['dependencies', 'devDependencies']) {
      for (const [name, range] of Object.entries(manifest[group] ?? {})) {
        assert.notEqual(
          String(range).startsWith('workspace:'),
          true,
          `${path} ${name}`,
        )
        if (name.startsWith('@open3dfarmmanager/')) {
          assert.equal(range, '*', `${path} ${name}`)
          assert.equal(lock.packages[`node_modules/${name}`]?.link, true, name)
        }
      }
    }
  }
})

test('typescript stays hoisted with its JavaScript API so vue-tsc resolves it, and no package-local node_modules are locked', () => {
  const lock = json('package-lock.json')
  const rootManifest = json('package.json')
  assert.match(rootManifest.devDependencies.typescript, /^6\./)
  assert.equal(rootManifest.devDependencies.typescript7, 'npm:typescript@7.0.2')
  assert.match(rootManifest.scripts.typecheck, /typescript7\/bin\/tsc/)
  for (const key of Object.keys(lock.packages)) {
    assert.doesNotMatch(key, /^(?:apps|packages)\/[^/]+\/node_modules\//, key)
  }
})

// Only this verified, exact npm self-selection may precede project installs.
const npmSelection = [
  "node --input-type=module -e \"const r = await fetch('https://registry.npmjs.org/npm/-/npm-11.19.1.tgz'); if (!r.ok) throw Error('npm download failed'); const b = Buffer.from(await r.arrayBuffer()); const { createHash } = await import('node:crypto'); if (createHash('sha512').update(b).digest('base64') !== 'ztsxKxt/kkIaAs+2i0GU6I+DRmUdrNasxTZKJe9TCdSjKxlhah/4r/hl5ygMD6XAg1qZ9c2TNomR4qgOydp10g==') throw Error('npm integrity mismatch'); const { writeFileSync } = await import('node:fs'); writeFileSync('/tmp/openfarm-npm-11.19.1.tgz', b, { flag: 'wx', mode: 0o600 });\"",
  'npm install --global --ignore-scripts /tmp/openfarm-npm-11.19.1.tgz',
  'test "$(npm --version)" = 11.19.1',
]
const withoutNpmSelection = (text) => {
  const lines = text.split('\n')
  return lines
    .filter((line, index) => {
      if (line.trim() !== npmSelection[1]) return true
      return !(
        lines[index - 1]?.trim() === npmSelection[0] &&
        lines[index + 1]?.trim() === npmSelection[2]
      )
    })
    .join('\n')
}

test('install is script-free and CI installs from the lockfile with npm', () => {
  const canonical = npmSelection.join('\n')
  assert.doesNotMatch(withoutNpmSelection(canonical), /npm (?:install|i)\b/)
  for (const invalid of [
    canonical.replace('--ignore-scripts ', ''),
    canonical.replace('npm install --global', 'npm install'),
    canonical.replace('openfarm-npm-11.19.1.tgz', 'openfarm-npm-11.21.3.tgz'),
    canonical.replace(npmSelection[0], 'true'),
    canonical.replace('sha512', 'sha256'),
    canonical.replace('ztsxKxt/', 'incorrect/'),
    canonical.replace(npmSelection[2], 'true'),
    canonical.replace(npmSelection[1], npmSelection[1] + ' --force'),
    canonical.replace(npmSelection[1], npmSelection[1] + ' && echo extra'),
    canonical.replace(
      npmSelection[1],
      'npm install --global --ignore-scripts npm@11.19.1',
    ),
    canonical.replace(npmSelection[1], 'npm install --ignore-scripts'),
    canonical.replace(
      npmSelection[1],
      'npm install --global --ignore-scripts npm',
    ),
    canonical.replace(
      npmSelection[1],
      'npm install --global --ignore-scripts npm@11.21.3',
    ),
    canonical.replace('npm install', 'npm i'),
  ]) {
    assert.match(withoutNpmSelection(invalid), /npm (?:install|i)\b/, invalid)
  }
  assert.equal(read('.npmrc').trim(), 'ignore-scripts=true')
  const config = spawnSync('npm', ['config', 'get', 'ignore-scripts'], {
    cwd: root,
    encoding: 'utf8',
  })
  assert.equal(config.stdout.trim(), 'true')
  for (const workflow of ['ci.yml', 'sim.yml']) {
    const text = read(`.github/workflows/${workflow}`)
    assert.equal(text.includes(legacy), false)
    assert.match(text, /npm ci --ignore-scripts/)
    assert.doesNotMatch(withoutNpmSelection(text), /npm (?:install|i)\b/)
  }
  const dockerfile = read('apps/farm/Dockerfile')
  assert.match(dockerfile, /COPY package\.json package-lock\.json \.npmrc/)
  assert.match(dockerfile, /RUN npm ci --ignore-scripts/)
  assert.match(read('scripts/local-ci.sh'), /npm ci --ignore-scripts/)
})

test('no tracked non-document file mentions the legacy manager', () => {
  const pattern = new RegExp(`\\b${legacy}\\b`)
  const hits = (lines) => hitsIn(lines, pattern, withoutLegacyDenials)
  // Denials of the manager are not uses of it.
  assert.deepEqual(
    hits([
      `  assert.doesNotMatch(sandbox, /${legacy} run sandbox/)`,
      `test('README keeps npm (no ${legacy})', () => {`,
      `  assert.doesNotMatch(section, /${legacy}/i)`,
    ]),
    [],
  )
  // Real use, affirmation, or text beside a denial is still rejected.
  assert.deepEqual(
    hits([
      `${legacy} install --frozen-lockfile`,
      `  run: ${legacy} run check:all`,
      `  assert.match(text, /${legacy} run/)`,
      `test('runs ${legacy} install', () => {`,
      `  assert.doesNotMatch(x, /npm/); spawnSync('${legacy}', ['i'])`,
      `  assert.doesNotMatch(x, /${legacy}/) // then ${legacy} install`,
      `  "packageManager": "${legacy}@9.0.0"`,
      `const title = 'build (no ${legacy})'`,
    ]),
    [1, 2, 3, 4, 5, 6, 7, 8],
  )
  assert.deepEqual(scan(pattern, { classify: withoutLegacyDenials }), [])
})

test('no tracked file reaches into package-local node_modules', () => {
  const pattern = /packages\/[a-z-]+\/node_modules|apps\/farm\/node_modules/
  const hits = (lines) => hitsIn(lines, pattern, withoutScratchAndOwnedPaths)
  const local = 'apps/farm/node_modules'
  const inventory = (filter, removal) => [
    'const generatedNames = [',
    "  'apps/farm/.nuxt',",
    `  '${local}',`,
    ']',
    filter,
    `for (const name of ${removal}) removePath(join(root, name))`,
  ]
  const owned =
    'const ownedGenerated = generatedNames.filter((name) => !existsSync(join(root, name)))'
  // Explanations, scratch fixtures and owned generated paths are not access.
  assert.deepEqual(
    hits([
      `    // the farm workspace resolves nuxt instead of assuming ${local}.`,
      "  root = await realpath(await mkdtemp(join(tmpdir(), 'x-')))",
      `  await fakeNuxt(join(root, '${local}'), '4.1.0')`,
      "  const deps = join(root, 'deps')",
      `  for (const dir of ['deps/${local}/a']) mkdirSync(join(root, dir))`,
      `  writeFileSync(join(deps, '${local}/a/index.js'), 'nested')`,
    ]),
    [],
  )
  assert.deepEqual(hits(inventory(owned, 'ownedGenerated')), [])
  // Hard-coded access to this checkout is still rejected.
  assert.deepEqual(
    hits([
      "const root = fileURLToPath(new URL('../../', import.meta.url))",
      `const cli = join(root, '${local}/nuxt/bin/nuxt.mjs')`,
      `import x from '../../${local}/nuxt/dist/index.mjs'`,
      `const p = '${local}' // comment after code`,
      `  writeFileSync(join(build, '${local}/a.js'), 'x')`,
      "  const deps = join(root, 'deps')",
      `  readFileSync('deps/${local}/a')`,
    ]),
    [2, 3, 4, 5, 7],
  )
  // A scratch binding elsewhere never covers a checkout binding of the name.
  const mixed = [
    "const root = fileURLToPath(new URL('../../', import.meta.url))",
    "function fixture() { const root = mkdtempSync(join(tmpdir(), 'x-')) }",
    `const cli = join(root, '${local}/nuxt/bin/nuxt.mjs')`,
  ]
  assert.deepEqual(hits(mixed), [3])
  // Neither does a name derived from such an ambiguous parent.
  assert.deepEqual(
    hits([
      ...mixed.slice(0, 2),
      "const deps = join(root, 'deps')",
      `readFileSync(join(deps, '${local}/a'))`,
      `readFileSync('deps/${local}/a')`,
    ]),
    [4, 5],
  )
  // Rebinding by assignment or by a function, method or arrow parameter
  // makes the name, and every name derived from it, ambiguous in the file.
  assert.deepEqual(
    hits([
      "let root = mkdtempSync(join(tmpdir(), 'x-'))",
      'root = process.cwd()',
      `writeFileSync(join(root, '${local}/a.js'), 'x')`,
    ]),
    [3],
  )
  assert.deepEqual(
    hits([
      "const root = mkdtempSync(join(tmpdir(), 'x-'))",
      "const deps = join(root, 'deps')",
      `function fn(root) { return join(root, '${local}/a') }`,
      `const arrow = (root) => join(root, '${local}/a')`,
      `const bare = root => join(root, '${local}/a')`,
      `const tool = { method(deps) { return 'deps/${local}/a' } }`,
      `writeFileSync(join(deps, '${local}/b'), 'x')`,
    ]),
    [3, 4, 5, 6, 7],
  )
  // A non-scratch binding of the name in a sibling block is ambiguous too.
  assert.deepEqual(
    hits([
      "test('a', () => {",
      "  const root = join(lib.runRoot(), 'inputs')",
      `  writeFileSync(join(root, '${local}/a.js'), 'x')`,
      '})',
      "test('b', () => {",
      "  const root = lib.createRunDir('seed')",
      "  const deps = join(root, 'deps')",
      `  writeFileSync(join(deps, '${local}/a/index.js'), 'nested')`,
      '})',
    ]),
    [3, 8],
  )
  // Scratch-looking text in a comment or a string binds nothing.
  assert.deepEqual(
    hits([
      "/* const root = mkdtempSync(join(tmpdir(), 'x-')) */",
      `const note = "const deps = join(root, 'deps')"`,
      `const cli = join(root, '${local}/nuxt/bin/nuxt.mjs')`,
      `readFileSync('deps/${local}/a')`,
    ]),
    [3, 4],
  )
  // An inventory without the ownership filter, or removed unfiltered, is not.
  assert.deepEqual(hits(inventory('', 'generatedNames')), [3])
  assert.deepEqual(
    hits([
      ...inventory(owned, 'ownedGenerated'),
      'for (const name of [...generatedNames]) removePath(join(root, name))',
    ]),
    [3],
  )
  assert.deepEqual(scan(pattern, { classify: withoutScratchAndOwnedPaths }), [])
  // package-lock.json is tracked, scanned above, and must be clean too.
  assert.ok(files.includes('package-lock.json'))
})

test('package imports used by helpers resolve through the workspace', () => {
  const require = createRequire(join(root, 'tests/helpers/probe.ts'))
  for (const specifier of [
    'zod',
    'ws',
    '@types/ws/package.json',
    'node-datachannel',
    'nuxt/server',
    'nuxt/package.json',
    'openid-client',
    'vue',
    'vue-router',
  ]) {
    assert.doesNotThrow(() => require.resolve(specifier), specifier)
  }
})

test('browser scenario servers start the farm through the npm workspace', () => {
  assert.match(
    read('playwright.kobralink.config.ts'),
    /npm run dev -w @open3dfarmmanager\/farm -- --port 3197/,
  )
  assert.match(read('scripts/test-kobralink-ui.mjs'), /'npx'/)
  // The auth scenario builds through the workspace, then runs only the
  // locally installed Playwright: offline npm exec, never an npx fallback.
  const auth = read('scripts/test-auth-session-e2e.ts')
  assert.match(
    auth,
    /'npm',\s*\['run', 'build', '-w', '@open3dfarmmanager\/farm'\]/,
  )
  assert.match(
    auth,
    /'npm',\s*\[\s*'exec',\s*'--offline',\s*'--',\s*'playwright',\s*'test',/,
  )
  assert.doesNotMatch(auth, /'npx'|--prefer-online|'--yes'/)
})

test('local CI self-test passes against npm', () => {
  const result = spawnSync('bash', ['scripts/test-local-ci.sh'], {
    cwd: root,
    encoding: 'utf8',
  })
  assert.equal(result.status, 0, result.stdout + result.stderr)
})

test(
  'npm ci runs no install script',
  { skip: process.env.OPENFARM_E16_348_INSTALL !== '1' },
  () => {
    const directory = mkdtempSync(join(tmpdir(), 'e16-348-install-'))
    try {
      for (const path of [
        '.npmrc',
        'package.json',
        'package-lock.json',
        ...manifests.slice(1),
      ]) {
        cpSync(join(root, path), join(directory, path), { recursive: true })
      }
      const result = spawnSync('npm', ['ci', '--foreground-scripts'], {
        cwd: directory,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      })
      assert.equal(result.status, 0, result.stderr)
      const output = result.stdout + result.stderr
      assert.doesNotMatch(output, /^> .+@.+ (?:pre|post)?install$/m)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  },
)
