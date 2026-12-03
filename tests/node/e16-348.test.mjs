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
// Scratch paths are read from the file's real syntax with the workspace's
// TypeScript parser, so comments and strings bind nothing. Each use resolves
// to the one binding it names under JavaScript's lexical scopes (an undeclared
// name is the global of that name). A binding is scratch only when it is a
// let/const statement binding whose initializer and every assignment are
// mkdtemp/createRunDir results (a global needs at least one such assignment),
// or a never-assigned `const name = join(scratchParent, 'name')`. Parameters,
// imports, functions, classes, destructuring, loop and catch variables, any
// other assignment or update, and duplicate declarations in one scope are
// not scratch, nor is anything derived from them. A `var` makes its name
// ineligible, and a file that does not parse cleanly or uses `with` or
// `eval` exempts nothing.
const requireFromRoot = createRequire(join(root, 'package.json'))
let typescript
const scratchCalls = new Set(['mkdtempSync', 'mkdtemp', 'lib.createRunDir'])
const nestedName = /^([\w$]+)\//
const scratchSpans = (text) => {
  const ts = (typescript ??= requireFromRoot('typescript'))
  const source = ts.createSourceFile(
    'scan.ts',
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  )
  const diagnostics = source.parseDiagnostics
  if (!Array.isArray(diagnostics) || diagnostics.length) return []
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
  const isJoin = (node) =>
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === 'join' &&
    node.arguments.length === 2 &&
    ts.isIdentifier(node.arguments[0]) &&
    ts.isStringLiteral(node.arguments[1])
  const namesIn = (name) => {
    if (ts.isIdentifier(name)) return [name]
    if (!ts.isObjectBindingPattern(name) && !ts.isArrayBindingPattern(name))
      return []
    return name.elements.flatMap((element) =>
      ts.isOmittedExpression(element) ? [] : namesIn(element.name),
    )
  }
  const importedNames = ({ importClause: clause }) => {
    const bindings = clause?.namedBindings
    const named = !bindings
      ? []
      : ts.isNamespaceImport(bindings)
        ? [bindings.name]
        : bindings.elements.map((element) => element.name)
    return [...(clause?.name ? [clause.name] : []), ...named]
  }
  const declaredIn = (statements) =>
    statements.flatMap((statement) => {
      if (ts.isVariableStatement(statement))
        return statement.declarationList.declarations.flatMap((declaration) =>
          namesIn(declaration.name),
        )
      if (ts.isImportDeclaration(statement)) return importedNames(statement)
      const name = statement.name
      return name && ts.isIdentifier(name) ? [name] : []
    })
  const declaredAt = (scope) => {
    if (ts.isSourceFile(scope) || ts.isBlock(scope) || ts.isModuleBlock(scope))
      return declaredIn(scope.statements)
    if (ts.isCaseBlock(scope))
      return declaredIn(scope.clauses.flatMap((clause) => clause.statements))
    if (ts.isFunctionLike(scope)) {
      const own = ts.isFunctionExpression(scope) && scope.name
      return [
        ...scope.parameters.flatMap((parameter) => namesIn(parameter.name)),
        ...(own ? [scope.name] : []),
      ]
    }
    if (
      ts.isForStatement(scope) ||
      ts.isForInStatement(scope) ||
      ts.isForOfStatement(scope)
    ) {
      const list = scope.initializer
      return list && ts.isVariableDeclarationList(list)
        ? list.declarations.flatMap((declaration) => namesIn(declaration.name))
        : []
    }
    if (ts.isCatchClause(scope))
      return scope.variableDeclaration
        ? namesIn(scope.variableDeclaration.name)
        : []
    return ts.isClassExpression(scope) && scope.name ? [scope.name] : []
  }
  // The declaring name node, the scope of a duplicated name, or the global.
  const bindingOf = (name, from) => {
    for (let scope = from; scope; scope = scope.parent) {
      const found = declaredAt(scope).filter((node) => node.text === name)
      if (found.length === 1) return found[0]
      if (found.length) return scope
    }
    return name
  }
  const unsafe = new Set()
  const writes = new Map()
  const joins = []
  const strings = []
  let unsupported = false
  const write = (target, scratch) => {
    const node = unwrap(target)
    if (ts.isIdentifier(node)) {
      const key = bindingOf(node.text, node)
      writes.set(key, [...(writes.get(key) ?? []), scratch])
    } else if (
      ts.isObjectLiteralExpression(node) ||
      ts.isArrayLiteralExpression(node)
    ) {
      const every = (child) =>
        ts.isIdentifier(child)
          ? write(child, false)
          : ts.forEachChild(child, every)
      ts.forEachChild(node, every)
    }
  }
  const isAssignment = (node) =>
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
    node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
  const updates = [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken]
  const isUpdate = (node) =>
    (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
    updates.includes(node.operator)
  const blockScoped = ts.NodeFlags.Let | ts.NodeFlags.Const
  const visit = (node) => {
    if (ts.isWithStatement(node)) unsupported = true
    else if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'eval'
    )
      unsupported = true
    else if (isAssignment(node)) {
      const plain = node.operatorToken.kind === ts.SyntaxKind.EqualsToken
      write(node.left, plain && isScratchCall(node.right))
    } else if (isUpdate(node)) write(node.operand, false)
    else if (
      (ts.isForInStatement(node) || ts.isForOfStatement(node)) &&
      !ts.isVariableDeclarationList(node.initializer)
    )
      write(node.initializer, false)
    else if (
      ts.isVariableDeclarationList(node) &&
      !(node.flags & blockScoped)
    ) {
      for (const declaration of node.declarations)
        for (const name of namesIn(declaration.name)) unsafe.add(name.text)
    } else if (
      ts.isStringLiteral(node) &&
      nestedName.test(node.text) &&
      !ts.isImportDeclaration(node.parent) &&
      !ts.isExportDeclaration(node.parent)
    )
      strings.push(node)
    if (isJoin(node)) joins.push(node)
    ts.forEachChild(node, visit)
  }
  visit(source)
  if (unsupported) return []
  const declared = (key) => {
    if (typeof key === 'string') return { kind: 'neutral' }
    const declaration = key.parent
    const list = declaration?.parent
    const statement =
      ts.isVariableDeclaration(declaration) &&
      declaration.name === key &&
      ts.isVariableStatement(list.parent)
    if (!statement || !(list.flags & blockScoped)) return { kind: 'other' }
    const isConst = (list.flags & ts.NodeFlags.Const) !== 0
    const value = declaration.initializer
    if (!value) return { kind: isConst ? 'other' : 'neutral' }
    if (isScratchCall(value)) return { kind: 'root' }
    const child =
      isConst && isJoin(value) && value.arguments[1].text === key.text
    return child ? { kind: 'child', parent: value.arguments[0] } : {}
  }
  const statusOf = (key, seen = []) => {
    const undeclared = typeof key === 'string'
    if (!undeclared && !ts.isIdentifier(key)) return undefined
    if (seen.includes(key) || unsafe.has(undeclared ? key : key.text))
      return undefined
    const { kind, parent } = declared(key)
    const assigned = writes.get(key) ?? []
    if (kind === 'root' || kind === 'neutral') {
      const given = kind === 'root' || assigned.length > 0
      return given && assigned.every(Boolean) ? 'root' : undefined
    }
    if (kind !== 'child' || assigned.length) return undefined
    const from = bindingOf(parent.text, parent)
    return statusOf(from, [...seen, key]) ? 'child' : undefined
  }
  const scratchJoins = joins.filter(({ arguments: [parent] }) =>
    statusOf(bindingOf(parent.text, parent)),
  )
  const scratchStrings = strings.filter((node) => {
    const [, name] = node.text.match(nestedName)
    return statusOf(bindingOf(name, node)) === 'child'
  })
  return [...scratchJoins, ...scratchStrings].map((node) => [
    node.getStart(source),
    node.getEnd(),
  ])
}
// Blanks each span but keeps every line break, so line numbers stay exact.
const blank = (text, spans) =>
  spans.reduce(
    (out, [start, end]) =>
      out.slice(0, start) +
      out.slice(start, end).replace(/[^\r\n]/g, ' ') +
      out.slice(end),
    text,
  )
const ownedInventories = (text) => {
  const removals = [...text.matchAll(rootRemoval)].map(([, list]) => list)
  return [...text.matchAll(ownedFilter)]
    .filter(([, owned]) => removals.includes(owned))
    .filter(([, , all]) => !removals.some((list) => list.includes(all)))
    .map(([, , all]) => all)
}
const withoutScratchAndOwnedPaths = (lines) => {
  const text = lines.join('\n')
  let scratch
  const blanked = () =>
    (scratch ??= blank(text, scratchSpans(text)).split('\n'))
  const inventory = new Set()
  for (const name of ownedInventories(text)) {
    const start = lines.indexOf(`const ${name} = [`)
    if (start < 0) continue
    const end = lines.indexOf(']', start)
    for (let index = start + 1; index < end; index++) {
      if (inventoryEntry.test(lines[index])) inventory.add(index)
    }
  }
  // Only a line that could hit needs the file parsed.
  return (line, index) => {
    if (inventory.has(index) || /^\s*\/\//.test(line)) return ''
    return line.includes('node_modules') ? blanked()[index] : line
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
  // A nested scratch binding never covers the module checkout binding it
  // shadows.
  const mixed = [
    "const root = fileURLToPath(new URL('../../', import.meta.url))",
    "function fixture() { const root = mkdtempSync(join(tmpdir(), 'x-')) }",
    `const cli = join(root, '${local}/nuxt/bin/nuxt.mjs')`,
  ]
  assert.deepEqual(hits(mixed), [3])
  // Nor does a name derived from that checkout binding.
  assert.deepEqual(
    hits([
      ...mixed.slice(0, 2),
      "const deps = join(root, 'deps')",
      `readFileSync(join(deps, '${local}/a'))`,
      `readFileSync('deps/${local}/a')`,
    ]),
    [4, 5],
  )
  // Any other assignment of a binding, even from a nested function, makes it
  // and every name derived from it not scratch.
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
      "let dir = mkdtempSync(join(tmpdir(), 'x-'))",
      'const reset = () => { [dir] = [process.cwd()] }',
      "const deps = join(dir, 'deps')",
      `writeFileSync(join(deps, '${local}/a.js'), 'x')`,
    ]),
    [4],
  )
  // A function, method or arrow parameter, even one defaulted to a scratch
  // directory, and a shadowing block, loop or catch binding are never
  // scratch; the outer scratch binding they shadow stays scratch.
  assert.deepEqual(
    hits([
      "const root = mkdtempSync(join(tmpdir(), 'x-'))",
      "const deps = join(root, 'deps')",
      `function fn(root) { return join(root, '${local}/a') }`,
      `const arrow = (root) => join(root, '${local}/a')`,
      `const bare = root => join(root, '${local}/a')`,
      `const tool = { method(deps) { return 'deps/${local}/a' } }`,
      `function made(root = mkdtempSync('x-')) { return join(root, '${local}/a') }`,
      `const outer = (root) => (deps = join(root, 'deps')) => join(deps, '${local}/a')`,
      `if (ok) { const root = process.cwd(); readFileSync(join(root, '${local}/a')) }`,
      `for (const root of [process.cwd()]) readFileSync(join(root, '${local}/a'))`,
      `try {} catch (root) { readFileSync(join(root, '${local}/a')) }`,
      `writeFileSync(join(deps, '${local}/b'), 'x')`,
    ]),
    [3, 4, 5, 6, 7, 8, 9, 10, 11],
  )
  // Sibling callbacks bind separate names: each use resolves its own.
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
    [3],
  )
  // A file that does not parse cleanly exempts nothing.
  assert.deepEqual(
    hits([
      "const root = mkdtempSync(join(tmpdir(), 'x-'))",
      `writeFileSync(join(root, '${local}/a.js'), 'x'`,
    ]),
    [2],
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
