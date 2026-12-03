import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  mkdtempSync,
  mkdirSync,
  copyFileSync,
  writeFileSync,
  readFileSync,
  existsSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const source = fileURLToPath(new URL('../', import.meta.url))
test('check:all includes the security and helper gates', () => {
  const scripts = JSON.parse(
    readFileSync(join(source, 'package.json'), 'utf8'),
  ).scripts
  assert.match(scripts['check:all'], /test-local-ci-regression/)
  assert.match(scripts['check:all'], /test:postgres/)
  assert.match(scripts['check:all'], /test:go/)
})
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'open3d-selftest-regression-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const path of [
    'scripts/test-local-ci.sh',
    'scripts/local-ci.sh',
    'scripts/klipper-diagnostics.mjs',
    'packages/sim-tools/src/mocks/env.ts',
    '.github/workflows/ci.yml',
    'apps/farm/Dockerfile',
    'package.json',
    '.nvmrc',
  ]) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    copyFileSync(join(source, path), join(root, path))
  }
  const git = spawnSync('git', ['init', '--quiet', root], { encoding: 'utf8' })
  assert.equal(git.status, 0, git.stderr)
  return root
}
function run(root, env = {}) {
  return spawnSync('bash', ['scripts/test-local-ci.sh'], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  })
}

test('selftest removes only empty fixtures and retains concurrently populated dependencies', (t) => {
  const root = fixture(t)
  const empty = run(root)
  assert.equal(empty.status, 0, empty.stdout + empty.stderr)
  assert.equal(existsSync(join(root, 'node_modules')), false)

  // The real-node shim simulates an install after fixture creation, before EXIT.
  const bin = join(root, 'bin')
  mkdirSync(bin)
  writeFileSync(
    join(bin, 'node'),
    `#!/usr/bin/env bash
if [[ \${1:-} == scripts/klipper-diagnostics.mjs ]]; then
  printf '%s\\n' 'concurrent dependency' > node_modules/keep.txt
fi
exec "$REGRESSION_REAL_NODE" "$@"
`,
    { mode: 0o755 },
  )
  const populated = run(root, {
    PATH: `${bin}:${process.env.PATH}`,
    REGRESSION_REAL_NODE: process.execPath,
  })
  assert.equal(populated.status, 0, populated.stdout + populated.stderr)
  assert.equal(
    readFileSync(join(root, 'node_modules/keep.txt'), 'utf8'),
    'concurrent dependency\n',
  )
  assert.match(
    populated.stderr,
    /Retained node_modules: fixture is no longer an empty directory/,
  )

  const existing = run(root)
  assert.equal(existing.status, 0, existing.stdout + existing.stderr)
  assert.equal(
    readFileSync(join(root, 'node_modules/keep.txt'), 'utf8'),
    'concurrent dependency\n',
  )
})

test('workflow-only Node pin drift fails the selftest', (t) => {
  const root = fixture(t)
  const path = join(root, '.github/workflows/ci.yml')
  writeFileSync(
    path,
    readFileSync(path, 'utf8').replaceAll(
      /node-version: '[0-9]+\.[0-9]+\.[0-9]+'/g,
      "node-version: '99.0.0'",
    ),
  )
  const result = run(root)
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /Workflow pins disagree/)
})

test('maintained Node pins changing together expose stale runner guards', (t) => {
  const root = fixture(t)
  const path = join(root, '.github/workflows/ci.yml')
  const dockerfile = join(root, 'apps/farm/Dockerfile')
  writeFileSync(
    path,
    readFileSync(path, 'utf8').replaceAll(
      /node-version: '[0-9]+\.[0-9]+\.[0-9]+'/g,
      "node-version: '99.0.0'",
    ),
  )
  writeFileSync(
    dockerfile,
    readFileSync(dockerfile, 'utf8').replaceAll(
      /FROM node:[0-9]+\.[0-9]+\.[0-9]+-alpine/g,
      'FROM node:99.0.0-alpine',
    ),
  )
  writeFileSync(join(root, '.nvmrc'), '99.0.0\n')
  const result = run(root)
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /Expected 43, got 2/)
})

const guard =
  "github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main' && vars.OPENFARM_WHOLE_PROJECT_COMPLETION == 'owner-declared-100'"

function git(root, ...args) {
  const result = spawnSync(
    'git',
    [
      '-C',
      root,
      '-c',
      'user.name=Regression',
      '-c',
      'user.email=regression@example.invalid',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=/dev/null',
      ...args,
    ],
    { encoding: 'utf8' },
  )
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}
function write(root, path, text) {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), text)
}
function commit(root, message) {
  git(root, 'add', '--all')
  git(root, 'commit', '--quiet', '--allow-empty', '-m', message)
  return git(root, 'rev-parse', 'HEAD')
}

const rtcFile = 'tests/node/pause-control-rtc.test.ts'
const rtcDeferred =
  'deferred:DEFERRED/NOT_RUN actual RTC integration, owner-held acceptance'

// A base commit, a later main-only change, and a branch that adds, modifies,
// renames and deletes tests of every class.
function selectionFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'open3d-changed-tests-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  git(root, 'init', '--quiet', '-b', 'main')
  write(
    root,
    'scripts/test-local-ci.sh',
    readFileSync(join(source, 'scripts/test-local-ci.sh'), 'utf8'),
  )
  for (const name of ['kept', 'modified', 'removed', 'renamed']) {
    write(root, `tests/node/${name}.test.ts`, `// ${name}\n`)
  }
  write(root, 'tests/helpers/shared.ts', 'export {}\n')
  const fork = commit(root, 'base')
  write(root, 'tests/node/main-only.test.ts', '// main only\n')
  const base = commit(root, 'main moves on')
  git(root, 'checkout', '--quiet', '-b', 'change', fork)
  write(root, 'tests/node/modified.test.ts', '// modified again\n')
  rmSync(join(root, 'tests/node/removed.test.ts'))
  git(root, 'mv', 'tests/node/renamed.test.ts', 'tests/node/renamed-to.test.ts')
  write(root, 'tests/helpers/shared.ts', 'export const related = 1\n')
  write(root, 'README.md', 'docs only\n')
  write(root, 'scripts/test-local-ci-regression.mjs', '// regression\n')
  write(root, 'tests/unit/pause-authority-timeout.test.ts', '// node entry\n')
  write(root, 'tests/unit/added.test.ts', '// vitest\n')
  write(
    root,
    'tests/unit/pg.test.ts',
    "import '../helpers/vitest-postgres.ts'\n",
  )
  write(root, 'tests/node/pg-bin.test.ts', 'process.env.OPENFARM_PG_BIN\n')
  write(root, rtcFile, '// inert stand-in for actual RTC\n')
  write(root, 'tests/node/nested/deep.test.ts', '// not in test:node\n')
  write(root, 'tests/e2e/flow.spec.ts', '// browser\n')
  write(root, 'scripts/test-postgres-extra.ts', '// postgres suite\n')
  write(root, 'tools/rtsp-ingest/ingest_test.go', 'package ingest\n')
  write(root, 'tools/rtsp-ingest/supervisor/process.test.ts', '// pure unit\n')
  write(
    root,
    'tools/rtsp-ingest/integration/moving-fixture-input.test.ts',
    '// RTSP framing acceptance\n',
  )
  const head = commit(root, 'change')
  return { root, base, head }
}
const outside =
  'deferred:outside the exact-file unit gate (acceptance, E2E, journey, Go, RTSP or simulator)'
const expectedSelection = {
  'scripts/test-local-ci-regression.mjs': 'node',
  'scripts/test-postgres-extra.ts': outside,
  'tests/e2e/flow.spec.ts': outside,
  'tests/node/modified.test.ts': 'node',
  'tests/node/nested/deep.test.ts': outside,
  [rtcFile]: rtcDeferred,
  'tests/node/pg-bin.test.ts': 'deferred:Postgres-dependent',
  'tests/node/renamed-to.test.ts': 'node',
  'tests/unit/added.test.ts': 'vitest',
  'tests/unit/pause-authority-timeout.test.ts': 'node',
  'tests/unit/pg.test.ts': 'deferred:Postgres-dependent',
  'tools/rtsp-ingest/ingest_test.go':
    'unsupported:Go has no exact-file runner; not run, not covered',
  'tools/rtsp-ingest/integration/moving-fixture-input.test.ts': outside,
  'tools/rtsp-ingest/supervisor/process.test.ts': 'node',
}
const nodeCall =
  'node --test --test-concurrency=1 --test-timeout=120000 --test-force-exit scripts/test-local-ci-regression.mjs tests/node/modified.test.ts tests/node/renamed-to.test.ts tests/unit/pause-authority-timeout.test.ts tools/rtsp-ingest/supervisor/process.test.ts'

// Records runner calls. `vitest list` reports the filtered files plus any
// STUB_VITEST_EXTRA, as Vitest does when a filter matches another file.
function stubRunners(root) {
  const bin = join(root, '.stub-bin')
  mkdirSync(bin, { recursive: true })
  writeFileSync(
    join(bin, 'node'),
    `#!/usr/bin/env bash
if [[ \${1:-} == --test ]]; then
  printf 'node %s\\n' "$*" >> "$STUB_CALLS"
  exit "\${STUB_NODE_STATUS:-0}"
fi
exec "$REGRESSION_REAL_NODE" "$@"
`,
    { mode: 0o755 },
  )
  writeFileSync(
    join(bin, 'npm'),
    `#!/usr/bin/env bash
printf 'npm %s\\n' "$*" >> "$STUB_CALLS"
exit 0
`,
    { mode: 0o755 },
  )
  writeFileSync(
    join(bin, 'npx'),
    `#!/usr/bin/env bash
printf 'npx %s\\n' "$*" >> "$STUB_CALLS"
if [[ \${3:-} == list ]]; then
  out=\${5#--json=}
  shift 5
  entries=()
  for file in "$@" \${STUB_VITEST_EXTRA:-}; do entries+=("{\\"file\\":\\"$PWD/$file\\"}"); done
  (IFS=,; printf '[%s]' "\${entries[*]}") > "$out"
  exit 0
fi
exit "\${STUB_VITEST_STATUS:-0}"
`,
    { mode: 0o755 },
  )
  return bin
}
function stubbed(root, command, args, env) {
  const calls = join(root, '.stub-calls')
  writeFileSync(calls, '')
  const result = spawnSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${stubRunners(root)}:${process.env.PATH}`,
      REGRESSION_REAL_NODE: process.execPath,
      STUB_CALLS: calls,
      TMPDIR: root,
      GITHUB_STEP_SUMMARY: '',
      ...env,
    },
  })
  const recorded = readFileSync(calls, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => line.replace(/--json=\S+/, '--json=LIST'))
  return { ...result, calls: recorded }
}
function changed(root, args, env = {}) {
  return stubbed(
    root,
    'bash',
    ['scripts/test-local-ci.sh', '--changed-tests', ...args],
    env,
  )
}
function selection(stdout) {
  const entries = stdout
    .split('\n')
    .filter((line) =>
      /^(node|vitest|selftest|deferred:|unsupported:)/.test(line),
    )
    .map((line) => {
      const split = line.lastIndexOf(' ')
      return [line.slice(split + 1), line.slice(0, split)]
    })
  return Object.fromEntries(entries)
}

test('changed-test plan selects exactly the tests the change adds or modifies', (t) => {
  const { root, base, head } = selectionFixture(t)
  const result = changed(root, ['--plan', base, head])
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.deepEqual(selection(result.stdout), expectedSelection)
  assert.match(result.stdout, /whole-project completion; deferred, not waived/)
  assert.deepEqual(result.calls, [])
})

test('changed-test run invokes only the selected files and proves Vitest exactness', (t) => {
  const { root, base, head } = selectionFixture(t)
  const passed = changed(root, [base, head])
  assert.equal(passed.status, 0, passed.stdout + passed.stderr)
  assert.deepEqual(passed.calls, [
    'npx --no-install vitest list --filesOnly --json=LIST tests/unit/added.test.ts',
    'npx --no-install vitest run tests/unit/added.test.ts',
    nodeCall,
  ])

  const widened = changed(root, [base, head], {
    STUB_VITEST_EXTRA: 'tests/unit/added.test.ts.extra',
  })
  assert.notEqual(widened.status, 0)
  assert.match(widened.stderr, /expected exactly/)
  assert.equal(widened.calls.length, 1)

  const vitestFailed = changed(root, [base, head], { STUB_VITEST_STATUS: '7' })
  assert.equal(vitestFailed.status, 7)
  assert.equal(vitestFailed.calls.includes(nodeCall), false)

  const nodeFailed = changed(root, [base, head], { STUB_NODE_STATUS: '9' })
  assert.equal(nodeFailed.status, 9)
  assert.equal(nodeFailed.calls.at(-1), nodeCall)
})

test('an unknown or unrelated base fails closed without running tests', (t) => {
  const { root, base, head } = selectionFixture(t)
  git(root, 'checkout', '--quiet', '--orphan', 'unrelated')
  const unrelated = commit(root, 'unrelated history')
  for (const args of [
    [],
    [head],
    ['', head],
    ['main', head],
    ['0'.repeat(40), head],
    ['f'.repeat(40), head],
    [base, 'e'.repeat(40)],
    [unrelated, head],
  ]) {
    const result = changed(root, args)
    assert.equal(result.status, 2, `${args}: ${result.stdout}${result.stderr}`)
    assert.deepEqual(result.calls, [])
    assert.doesNotMatch(result.stdout, /^(node|vitest) /m)
  }
})

test('changed test paths that runners would expand fail closed', (t) => {
  for (const name of ['odd name', '[x]', 'star*']) {
    const { root, base } = selectionFixture(t)
    write(root, `tests/node/${name}.test.ts`, '// unsafe\n')
    const head = commit(root, 'unsafe')
    const result = changed(root, [base, head])
    assert.equal(result.status, 2, result.stdout + result.stderr)
    assert.match(result.stderr, /unsafe test path/)
    assert.deepEqual(result.calls, [])
  }
})

function jobs(workflow) {
  const path = join(source, '.github/workflows', workflow)
  const text = readFileSync(path, 'utf8')
  const parts = text
    .slice(text.indexOf('\njobs:\n'))
    .split(/^ {2}([a-z0-9-]+):\n/m)
    .slice(1)
  const result = {}
  for (let index = 0; index < parts.length; index += 2) {
    const job = parts[index + 1]
    result[parts[index]] = {
      if: /^ {4}if: (.*)$/m.exec(job)?.[1],
      steps: job
        .split(/^ {6}- /m)
        .slice(1)
        .map((step) => ({
          text: step,
          if: /(?:^|\n {8})if: (.*)/.exec(step)?.[1],
          run: /(?:^|\n {8})run: (.*)/.exec(step)?.[1],
        })),
    }
  }
  return result
}
const heldCommand =
  /check:all|npm run test|playwright|postgresql-17|test-rtc-farm-acceptance|desktop:check|docker (?:build|compose|run)|node --test|sim:|-cli\.ts|bash scripts\/test-local-ci\.sh\s*$/m
// check:all, whole unit suites, Go package fan-out and the unconditional
// selftest never run from a workflow, owner-declared completion included.
const wholeUnitSuite =
  /check:all|npm (?:run )?test(?:\s|$)|test:node|test:rtsp-supervisor|test:go|go test|vitest run|bash scripts\/test-local-ci\.sh\s*$/m
const rtcAcceptance =
  'node --test --test-concurrency=1 --test-timeout=120000 --test-force-exit tests/node/pause-control-rtc.test.ts'
// The only direct test runs a workflow names: genuine non-unit integration and
// acceptance commands. Unit files run solely through the exact changed gate.
const integrationRuns = [
  'node --test tests/node/e16-358.test.mjs',
  'node --test tests/docker/connector-image.test.ts',
  rtcAcceptance,
  'npm run test:postgres:security',
  'npm run test:rtsp-framing',
  'npm run test:postgres',
  'npm run test:e2e:auth-session',
  'npm run test:e2e',
]

test('workflows hold acceptance behind the default-closed owner declaration', () => {
  let held = 0
  for (const workflow of ['ci.yml', 'sim.yml', 'desktop-check.yml']) {
    const path = join(source, '.github/workflows', workflow)
    const text = readFileSync(path, 'utf8')
    // Only the owner's repository variable declares completion: no workflow
    // env, dispatch input or pull request can set it for itself.
    assert.doesNotMatch(text, /OPENFARM_WHOLE_PROJECT_COMPLETION:/)
    assert.doesNotMatch(text, /^\s+inputs:/m)
    for (const line of text.split('\n')) {
      if (line.includes('OPENFARM_WHOLE_PROJECT_COMPLETION')) {
        assert.equal(line.trim().replace(/^(?:- )?if: /, ''), guard)
      }
    }
    for (const [name, job] of Object.entries(jobs(workflow))) {
      for (const step of job.steps) {
        assert.doesNotMatch(
          step.text,
          wholeUnitSuite,
          `${workflow} ${name} runs a whole unit suite:\n${step.text}`,
        )
        for (const [match] of step.text.matchAll(
          /(?:node --test|npm run test)[^\n|;]*/g,
        )) {
          const command = match.replace(/\s+\d*>.*$/, '').trim()
          assert.ok(
            integrationRuns.includes(command),
            `${workflow} ${name} runs a test outside the exact gate: ${command}`,
          )
        }
        if (!heldCommand.test(step.text)) continue
        held += 1
        assert.ok(
          job.if === guard || step.if === guard,
          `${workflow} ${name} runs held acceptance unguarded:\n${step.text}`,
        )
      }
    }
  }
  assert.ok(held >= 20, `expected the held acceptance steps, saw ${held}`)
  const desktop = jobs('desktop-check.yml')['desktop-check'].steps
  const skip = 'desktop:check -- --skip vitest,test-node,rtsp-supervisor '
  assert.ok(desktop.some((step) => step.text.includes(skip)))
})

test('code jobs keep lint, typecheck, build, CLI and exact tests on both pins', () => {
  const ci = jobs('ci.yml')
  for (const [name, pin] of [
    ['code', '24.23.0'],
    ['code-node22', '22.23.5'],
  ]) {
    const { if: condition, steps } = ci[name]
    assert.equal(condition, undefined)
    assert.match(steps[0].text, /fetch-depth: 0/)
    assert.match(steps[1].text, new RegExp(`node-version: '${pin}'`))
    // The exact unit gate has no condition: completion never turns it off.
    const exact = steps.find((step) => step.text.includes('--changed-tests'))
    assert.deepEqual(
      steps
        .filter((step) => step.run && step.if === undefined)
        .map((step) => (step === exact ? 'exact gate' : step.run)),
      [
        // The verified npm bootstrap block exists only on the primary pin.
        ...(name === 'code' ? ['|'] : []),
        'npm ci --ignore-scripts',
        'npm run lint',
        'npm run typecheck',
        'exact gate',
        'npm run build',
        'node packages/connector/dist/cli.js --version',
      ],
    )
    assert.match(
      exact.text,
      /bash scripts\/test-local-ci\.sh --changed-tests "\$CHANGED_BASE" "\$CHANGED_HEAD"\n/,
    )
    assert.match(
      exact.text,
      /CHANGED_BASE: \$\{\{ github\.event\.pull_request\.base\.sha \|\| github\.event\.before \}\}/,
    )
    assert.equal(gateScript(name), gateScript('code'))
    // After completion, only named non-unit acceptance commands run.
    assert.deepEqual(
      steps.filter((step) => step.if === guard).map((step) => step.run),
      [
        '|',
        'npm run test:postgres:security',
        'npm run test:rtsp-framing',
        ...(name === 'code' ? [rtcAcceptance] : []),
      ],
    )
    assert.deepEqual(
      steps.filter((step) => step.if !== undefined && step.if !== guard),
      [],
    )
  }
})

// Runs the exact-gate step from ci.yml the way GitHub runs a bash step.
function gateScript(job) {
  const { steps } = jobs('ci.yml')[job]
  const step = steps.find((each) => each.text.includes('--changed-tests'))
  const block = /run: \|\n((?: {10}.*\n)+)/.exec(step.text)[1]
  return block.replaceAll(/^ {10}/gm, '')
}
function gate(root, env, job = 'code') {
  return stubbed(
    root,
    'bash',
    ['--noprofile', '--norc', '-eo', 'pipefail', '-c', gateScript(job)],
    env,
  )
}
const completion = {
  GITHUB_EVENT_NAME: 'workflow_dispatch',
  GITHUB_REF: 'refs/heads/main',
  OPENFARM_WHOLE_PROJECT_COMPLETION: 'owner-declared-100',
  CHANGED_BASE: '',
}
const exactCalls = [
  'npx --no-install vitest list --filesOnly --json=LIST tests/unit/added.test.ts',
  'npx --no-install vitest run tests/unit/added.test.ts',
  nodeCall,
]

test('ordinary and owner-declared completion runs keep the same exact selection', (t) => {
  const { root, base, head } = selectionFixture(t)
  for (const [context, env] of [
    ['pull request', { GITHUB_EVENT_NAME: 'pull_request', CHANGED_BASE: base }],
    ['push', { GITHUB_EVENT_NAME: 'push', CHANGED_BASE: base }],
    [
      'pull request declaring completion for itself',
      {
        GITHUB_EVENT_NAME: 'pull_request',
        CHANGED_BASE: base,
        OPENFARM_WHOLE_PROJECT_COMPLETION: 'owner-declared-100',
      },
    ],
    ['owner-declared completion', completion],
  ]) {
    const result = gate(root, { ...env, CHANGED_HEAD: head })
    assert.equal(result.status, 0, `${context}: ${result.stdout}`)
    assert.deepEqual(result.calls, exactCalls, context)
    assert.deepEqual(selection(result.stdout), expectedSelection, context)
    assert.match(result.stdout, /deferred, not waived/)
  }
})

test('the workflow gate fails closed without a usable base', (t) => {
  const { root, head } = selectionFixture(t)
  git(root, 'checkout', '--quiet', '--orphan', 'unrelated')
  const orphan = commit(root, 'root commit')
  for (const env of [
    { GITHUB_EVENT_NAME: 'pull_request', CHANGED_BASE: '', CHANGED_HEAD: head },
    {
      GITHUB_EVENT_NAME: 'push',
      CHANGED_BASE: '0'.repeat(40),
      CHANGED_HEAD: head,
    },
    { ...completion, CHANGED_HEAD: orphan },
    { ...completion, CHANGED_HEAD: 'e'.repeat(40) },
  ]) {
    const result = gate(root, env)
    assert.equal(result.status, 2, `${JSON.stringify(env)}: ${result.stderr}`)
    assert.match(result.stderr, /FAIL CLOSED/)
    assert.deepEqual(result.calls, [])
  }
})

test('no changed test file is an explicit skip that runs nothing', (t) => {
  const { root, head } = selectionFixture(t)
  write(root, 'README.md', 'docs again\n')
  const docs = commit(root, 'docs only')
  for (const result of [
    changed(root, [head, docs]),
    changed(root, [docs, docs]),
    gate(root, { ...completion, CHANGED_HEAD: docs }),
  ]) {
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.match(
      result.stdout,
      /^SKIPPED: no test file was added or modified; no unit test ran\.$/m,
    )
    assert.doesNotMatch(result.stdout, /^(node|vitest|selftest) /m)
    assert.deepEqual(result.calls, [])
  }
})

test('automatic runs never opt into or execute actual RTC, even when changed', (t) => {
  const { root, head } = selectionFixture(t)
  write(root, rtcFile, '// changed stand-in\n')
  const next = commit(root, 'rtc only')
  const optIn = { PAUSE_CONTROL_RTC: 'yes', PAUSE_CONTROL_RTC_CASE: 'valid' }
  for (const event of ['pull_request', 'push']) {
    const result = gate(root, {
      ...optIn,
      GITHUB_EVENT_NAME: event,
      CHANGED_BASE: head,
      CHANGED_HEAD: next,
    })
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.deepEqual(selection(result.stdout), { [rtcFile]: rtcDeferred })
    assert.deepEqual(result.calls, [], event)
  }
  const scoped = changed(root, ['--only', rtcFile, head, next], optIn)
  assert.equal(scoped.status, 0, scoped.stdout + scoped.stderr)
  assert.deepEqual(scoped.calls, [])

  // Only owner-held steps may set the opt-in or name the file; no workflow or
  // job env can supply it to the exact gate.
  const text = readFileSync(join(source, '.github/workflows/ci.yml'), 'utf8')
  assert.doesNotMatch(text, /^(?: {2}| {6})PAUSE_CONTROL_RTC/m)
  assert.doesNotMatch(text, /GITHUB_ENV/)
  const mentions = Object.values(jobs('ci.yml'))
    .flatMap((job) => job.steps)
    .filter((step) => /PAUSE_CONTROL_RTC|pause-control-rtc/.test(step.text))
  for (const step of mentions) assert.equal(step.if, guard, step.text)
  const acceptance = mentions.filter((step) => step.run === rtcAcceptance)
  assert.equal(acceptance.length, 1)
  assert.match(acceptance[0].text, /PAUSE_CONTROL_RTC: yes\n/)
  assert.match(acceptance[0].text, /PAUSE_CONTROL_RTC_CASE: valid\n/)
})

const camera = 'camera-ffmpeg-qualification'
const cameraCall =
  'node --test --test-concurrency=1 --test-timeout=120000 --test-force-exit tests/node/anycubic-camera.test.ts'

test('camera FFmpeg job runs only changed camera files behind the owner guard', () => {
  const job = jobs('ci.yml')[camera]
  assert.equal(job.if, guard)
  assert.match(job.steps[0].text, /fetch-depth: 0/)
  const step = job.steps.find((each) => each.text.includes('--changed-tests'))
  assert.match(step.text, /OPENFARM_CAMERA_FFMPEG_QUALIFY: '1'/)
  assert.match(step.text, /CHANGED_HEAD: \$\{\{ github\.sha \}\}/)
  assert.match(
    gateScript(camera),
    /--changed-tests --only tests\/node\/anycubic-camera\.test\.ts --only tests\/node\/bambu-camera\.test\.ts "\$CHANGED_BASE" "\$CHANGED_HEAD"\n/,
  )
})

test('camera scope intersects changed files and skips when none changed', (t) => {
  const { root } = selectionFixture(t)
  write(root, 'tests/node/anycubic-camera.test.ts', '// camera\n')
  write(root, 'tests/node/unrelated.test.ts', '// unrelated\n')
  const both = commit(root, 'camera and unrelated')
  write(root, 'tests/node/unrelated.test.ts', '// unrelated again\n')
  const unrelated = commit(root, 'unrelated only')
  write(root, 'README.md', 'docs again\n')
  const docs = commit(root, 'docs only')

  const scoped = gate(root, { ...completion, CHANGED_HEAD: both }, camera)
  assert.equal(scoped.status, 0, scoped.stdout + scoped.stderr)
  assert.deepEqual(scoped.calls, [cameraCall])
  assert.deepEqual(selection(scoped.stdout), {
    'tests/node/anycubic-camera.test.ts': 'node',
  })
  for (const changedHead of [unrelated, docs]) {
    const skipped = gate(
      root,
      { ...completion, CHANGED_HEAD: changedHead },
      camera,
    )
    assert.equal(skipped.status, 0, skipped.stdout + skipped.stderr)
    assert.match(
      skipped.stdout,
      /^SKIPPED: none of tests\/node\/anycubic-camera\.test\.ts tests\/node\/bambu-camera\.test\.ts was added or modified; no test ran\.$/m,
    )
    assert.deepEqual(skipped.calls, [])
  }
})

test('camera scope fails closed on an unknown parent or unsafe scope path', (t) => {
  const { root, base, head } = selectionFixture(t)
  git(root, 'checkout', '--quiet', '--orphan', 'unrelated')
  const orphan = commit(root, 'root commit')
  for (const changedHead of [orphan, 'e'.repeat(40)]) {
    const result = gate(
      root,
      { ...completion, CHANGED_HEAD: changedHead },
      camera,
    )
    assert.equal(result.status, 2, result.stderr)
    assert.match(result.stderr, /FAIL CLOSED/)
    assert.deepEqual(result.calls, [])
  }
  for (const only of [[], ['tests/node/*.test.ts'], ['../escape.test.ts']]) {
    const result = changed(root, ['--only', ...only, base, head])
    assert.notEqual(result.status, 0, result.stdout + result.stderr)
    assert.deepEqual(result.calls, [])
  }
})

test('Go tests are an unsupported capability gap, never package fan-out', (t) => {
  const { root, base, head } = selectionFixture(t)
  for (const result of [
    changed(root, [base, head]),
    gate(root, { ...completion, CHANGED_HEAD: head }),
  ]) {
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.match(
      result.stdout,
      /^unsupported:Go has no exact-file runner; not run, not covered tools\/rtsp-ingest\/ingest_test\.go$/m,
    )
    assert.ok(
      result.calls.every((call) => !/\bgo\b|test:go|-run /.test(call)),
      result.calls.join('\n'),
    )
  }
})
