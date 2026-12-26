import { readSamples } from './regression-benchmarks.mjs'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('./verify-quality-gates.mjs', import.meta.url))

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'module-gate-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' })
  const write = (file, data) => {
    const path = join(cwd, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, typeof data === 'string' ? data : JSON.stringify(data))
  }
  const checkIn = (directory, ...args) => spawnSync(process.execPath, [script, ...args], { cwd: directory, encoding: 'utf8' })
  const pass = (...args) => {
    const result = checkIn(cwd, ...args)
    assert.equal(result.status, 0, result.stderr)
    return result.stdout
  }
  const fail = (pattern, ...args) => {
    const result = checkIn(cwd, ...args)
    assert.equal(result.status, 1, result.stdout)
    assert.match(result.stderr, pattern)
    return result.stderr
  }
  const gate = 'packages/a/quality-gate.json'
  const otherGate = 'apps/b/quality-gate.json'
  const source = 'packages/a/src/main.ts'
  const checkPath = 'packages/a/test/growth.test.ts'
  const sharedCheck = 'scripts/verify-b.mjs'
  const coverage = {
    performance: ['growth'],
    fluency: { notApplicable: 'No renderer' },
    disk: { gap: 'Physical writes remain unmeasured' },
    memory: { notApplicable: 'No resource retention' }
  }
  git('init', '-q')
  write('pnpm-workspace.yaml', 'packages:\n  - packages/*\n  - apps/*\n')
  write('packages/a/package.json', { name: 'a' })
  write('apps/b/package.json', { name: 'b' })
  write('package.json', { scripts: { test: 'node scripts/verify-b.mjs' } })
  write(source, 'export const count = 1\n')
  write(checkPath, 'export const metric = 1\n')
  write(sharedCheck, 'process.exitCode = 0\n')
  write(gate, { checks: { growth: checkPath }, coverage })
  write(otherGate, { checks: { growth: sharedCheck }, coverage })
  const revision = file => JSON.parse(readFileSync(join(cwd, file), 'utf8')).revision
  const commit = () => {
    git('add', '.')
    git('-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'Fixture')
  }
  return { git, write, pass, fail, checkIn, revision, commit, gate, otherGate, source, checkPath, sharedCheck, coverage, cwd }
}

test('requires a gate for every workspace module and finds exact broken links', t => {
  const f = fixture(t)
  f.pass('--update', 'packages/a')
  f.pass('--update', 'apps/b')
  assert.match(f.pass(), /Verified 2 module quality gates/)
  rmSync(join(f.cwd, f.gate))
  f.fail(/packages\/a: Missing regular packages\/a\/quality-gate\.json/)
  symlinkSync(join(f.cwd, f.otherGate), join(f.cwd, f.gate))
  f.fail(/packages\/a: Missing regular packages\/a\/quality-gate\.json/)
  rmSync(join(f.cwd, f.gate))
  f.write(f.gate, { checks: { growth: 'packages/a/test/missing.test.ts' }, coverage: f.coverage })
  f.fail(/packages\/a: Missing file packages\/a\/test\/missing\.test\.ts/)
  f.write(f.gate, { checks: { growth: f.checkPath }, coverage: f.coverage })
  rmSync(join(f.cwd, f.sharedCheck))
  f.fail(/apps\/b: Missing file scripts\/verify-b\.mjs/)
  f.write(f.otherGate, { checks: { growth: 'package.json#scripts.test' }, coverage: f.coverage })
  f.fail(/apps\/b: Declare the repository-relative test or verification script file/)
  f.write(f.otherGate, { checks: { growth: f.source }, coverage: f.coverage })
  f.fail(/apps\/b: Declare the repository-relative test or verification script file/)
})

test('keeps a review stable across Git staging and finds worktree changes only in the affected module', t => {
  const f = fixture(t)
  f.pass('--update', 'packages/a')
  f.pass('--update', 'apps/b')
  const previous = f.revision(f.gate)
  const other = f.revision(f.otherGate)
  f.commit()
  f.pass()
  f.write(f.source, 'export const count = 2\n')
  assert.doesNotMatch(f.fail(/packages\/a: Stale revision/), /apps\/b:/)
  f.git('add', f.source)
  f.fail(/packages\/a: Stale revision/)
  f.pass('--update', 'packages/a')
  assert.notEqual(f.revision(f.gate), previous)
  assert.equal(f.revision(f.otherGate), other)
  f.commit()
  f.pass()
  f.write('packages/a/src/extra.ts', 'export const extra = 1\n')
  f.fail(/packages\/a: Stale revision/)
  f.pass('--update', 'packages/a')
  f.commit()
  rmSync(join(f.cwd, 'packages/a/src/extra.ts'))
  f.fail(/packages\/a: Stale revision/)
})

test('invalidates the consuming gate when an external test changes and exposes uncovered dimensions', t => {
  const f = fixture(t)
  f.write(f.otherGate, { checks: { growth: f.checkPath }, coverage: f.coverage })
  f.pass('--update', 'packages/a')
  f.pass('--update', 'apps/b')
  assert.match(f.pass(), /apps\/b: recorded coverage gaps in disk/)
  f.commit()
  f.write(f.checkPath, 'export const metric = 2\n')
  assert.match(f.fail(/packages\/a: Stale revision/), /apps\/b: Stale revision/)
})

test('a tracked source replaced by an empty directory no longer contributes its old blob', t => {
  const f = fixture(t)
  f.pass('--update', 'packages/a')
  f.pass('--update', 'apps/b')
  f.commit()
  rmSync(join(f.cwd, f.source))
  mkdirSync(join(f.cwd, f.source))
  assert.doesNotMatch(f.fail(/packages\/a: Stale revision/), /apps\/b:/)
})

test('coverage must name checks using strings, without coercing nested arrays into names', t => {
  const f = fixture(t)
  f.write(f.gate, { checks: { growth: f.checkPath }, coverage: { ...f.coverage, performance: [['growth']] } })
  f.fail(/Invalid coverage for performance/, '--update', 'packages/a')
  assert.equal(f.revision(f.gate), undefined)
})

test('a linked sparse worktree verifies unmaterialized gates without hiding real deletions or writing skipped files', t => {
  const f = fixture(t)
  f.pass('--update', 'packages/a')
  f.pass('--update', 'apps/b')
  f.commit()
  const sparse = join(f.cwd, 'sparse')
  f.git('worktree', 'add', '--quiet', '--detach', '--no-checkout', sparse, 'HEAD')
  f.git('-C', sparse, 'sparse-checkout', 'set', '--no-cone', '/' + f.gate, '/' + f.source, '/apps/b/package.json')
  f.git('-C', sparse, 'read-tree', '-mu', 'HEAD')
  const check = (...args) => f.checkIn(sparse, ...args)
  for (const path of ['pnpm-workspace.yaml', f.otherGate, f.checkPath, f.sharedCheck]) {
    assert.equal(existsSync(join(sparse, path)), false, path)
  }
  const baseline = check()
  assert.equal(baseline.status, 0, baseline.stderr)
  assert.match(baseline.stdout, /Verified 2 module quality gates/)
  const denied = check('--update', 'apps/b')
  assert.equal(denied.status, 1)
  assert.match(denied.stderr, /Check out apps\/b\/quality-gate\.json/)
  assert.equal(existsSync(join(sparse, f.otherGate)), false)
  rmSync(join(sparse, f.source))
  const removed = check()
  assert.equal(removed.status, 1)
  assert.match(removed.stderr, /packages\/a: Stale revision/)
  assert.doesNotMatch(removed.stderr, /apps\/b:/)
  const refreshed = check('--update', 'packages/a')
  assert.equal(refreshed.status, 0, refreshed.stderr)
  assert.equal(check().status, 0)
  assert.equal(existsSync(join(sparse, f.checkPath)), false)
  // A link in the sparse index cannot become a test file by being absent from disk.
  const blob = f.git('rev-parse', 'HEAD:' + f.checkPath).trim()
  f.git('-C', sparse, 'update-index', '--cacheinfo', '120000', blob, f.checkPath)
  f.git('-C', sparse, 'update-index', '--skip-worktree', f.checkPath)
  const link = check('--update', 'packages/a')
  assert.equal(link.status, 1)
  assert.match(link.stderr, /Missing file packages\/a\/test\/growth\.test\.ts/)
})

test('ignores explanatory edits and still tracks Markdown used by the runtime', t => {
  const f = fixture(t)
  const runtimePrompt = 'packages/a/docs/fixture.amux.prompt.md'
  f.write(runtimePrompt, 'Original behavior')
  f.pass('--update', 'packages/a')
  f.pass('--update', 'apps/b')
  f.commit()
  f.write('packages/a/README.md', '# Updated introduction')
  f.write('packages/a/docs/architecture.md', '# Updated architecture')
  f.pass()
  f.write(runtimePrompt, 'Changed behavior')
  f.fail(/packages\/a: Stale revision/)
})

test('excludes only Core guide navigation while tracking runtime guides and other modules', t => {
  const f = fixture(t)
  const guide = 'packages/core/guides/modules/agent.md'
  f.write('packages/core/package.json', { name: 'core' })
  f.write('packages/core/quality-gate.json', { checks: { growth: f.sharedCheck }, coverage: f.coverage })
  f.write(guide, 'Original behavior')
  for (const module of ['packages/a', 'apps/b', 'packages/core']) f.pass('--update', module)
  f.commit()
  f.write('packages/core/guides/README.md', 'Guide navigation')
  f.pass()
  f.write(guide, 'Changed behavior')
  f.write('packages/a/guides/README.md', 'No exclusion in this module')
  assert.match(f.fail(/packages\/core: Stale revision/), /packages\/a: Stale revision/)
})

test('rejects empty checks and a workspace without modules', t => {
  const f = fixture(t)
  f.write(f.gate, { checks: {}, coverage: f.coverage })
  f.fail(/packages\/a: Declare at least one named check/)
  f.write('pnpm-workspace.yaml', 'packages:\n  - absent/*\n')
  f.fail(/No workspace modules found/)
})

const benchmark = {
  config: 'scripts/fixtures/vitest.config.mts',
  scenario: 'Read one changed entry',
  invariant: 'Return the same entry',
  adversary: 'Add unrelated entries',
  samples: { small: ['missing'], large: ['missing'] }
}

test('pairs disk costs within one sample and credits a shared entry only once', t => {
  const f = fixture(t)
  const coverage = { ...f.coverage, disk: ['growth'] }
  f.write(benchmark.config, 'export default {}')
  const declare = samples => f.write(f.gate, {
    checks: { growth: f.checkPath }, coverage, benchmarks: { growth: { ...benchmark, samples } }
  })
  f.write(f.otherGate, { checks: { growth: f.checkPath, restart: f.sharedCheck }, coverage: { ...coverage, disk: ['growth', 'restart'] } })
  const separate = { original: ['writeBytes', 'retainedBytes'], retry: ['replayWriteBytes'] }
  declare(separate)
  const catalog = () => JSON.parse(f.pass('--benchmarks'))
  const partial = catalog()
  assert.deepEqual(partial.disk.samples, {})
  assert.deepEqual(partial.disk.unmeasuredChecks, ['apps/b:growth', 'apps/b:restart', 'packages/a:growth'])
  assert.deepEqual(partial.modules['apps/b'].missing, ['disk'])
  declare({ ...separate, complete: ['writeBytes', 'replayWriteBytes', 'retainedBytes'] })
  const measured = catalog()
  assert.deepEqual(measured.disk.samples, { 'packages/a:growth': ['complete'] })
  assert.deepEqual(measured.disk.unmeasuredChecks, ['apps/b:restart'])
  assert.deepEqual(measured.modules['packages/a'].missing, [])
  assert.deepEqual(measured.modules['apps/b'].missing, ['disk'])
})

test('lists all verifications and gaps, but runs only declared measurements for the requested module', t => {
  const f = fixture(t)
  f.write('apps/b/package.json', { name: 'b', scripts: { test: 'vitest', 'benchmark:cutover': 'node scripts/verify-b.mjs' } })
  f.write(benchmark.config, 'export default { test: { globals: true } }')
  f.write(f.checkPath, `
    it('measures a bounded read', ({ task }) => {
      const rows = new Map([['a', 1]])
      const read = () => ({ rows: rows.size, missing: Number(!rows.has('a')) })
      const small = read()
      rows.set('b', 2)
      task.meta.benchmark = { small, large: read() }
    })
  `)
  f.write(f.gate, { checks: { growth: f.checkPath }, coverage: f.coverage, benchmarks: { growth: benchmark } })
  f.pass('--update', 'packages/a')
  f.pass('--update', 'apps/b')
  f.commit()
  const catalog = JSON.parse(f.pass('--benchmarks'))
  assert.equal(catalog.checkCount, 2)
  assert.deepEqual(catalog.ids, ['packages/a:growth'])
  assert.deepEqual(catalog.modulesWithoutBenchmarks, ['apps/b'])
  assert.equal(catalog.modules['apps/b'].checks.growth, f.sharedCheck)
  assert.deepEqual(catalog.modules['apps/b'].benchmarkScripts, ['benchmark:cutover'])
  assert.deepEqual(catalog.modules['apps/b'].coverage, f.coverage)
  assert.equal(catalog.modules['packages/a'].reviewed, true)
  const report = JSON.parse(f.pass('--run', 'all'))
  assert.deepEqual(report.results['packages/a:growth'].samples, { small: { rows: 1, missing: 0 }, large: { rows: 2, missing: 0 } })
  f.fail(/Unknown benchmark/, '--run', 'apps/b:growth')
  f.fail(/unique benchmark/, '--run', 'packages/a:growth', 'packages/a:growth')
  f.write(benchmark.config, 'export default { test: { globals: true, retry: 1 } }')
  f.fail(/packages\/a: Stale revision/)
  assert.equal(JSON.parse(f.pass('--benchmarks')).modules['packages/a'].reviewed, false)
  f.pass('--update', 'packages/a')
  f.write(f.gate, { checks: { growth: f.checkPath }, coverage: f.coverage, revision: f.revision(f.gate),
    benchmarks: { growth: { ...benchmark, samples: { ...benchmark.samples, new: ['missing'] } } } })
  f.fail(/packages\/a: Stale revision/)
  rmSync(join(f.cwd, f.otherGate))
  const missing = f.checkIn(f.cwd, '--run', 'packages/a:growth')
  assert.equal(missing.status, 1)
  assert.match(JSON.parse(missing.stdout).results['packages/a:growth'].error, /Missing sample new/)
})

test('rejects unresolved benchmark declarations and empty runs', t => {
  const f = fixture(t)
  const declare = benchmarks => f.write(f.gate, { checks: { growth: f.checkPath }, coverage: f.coverage, benchmarks })
  f.fail(/unique benchmark/, '--run', 'all')
  f.fail(/unique benchmark/, '--run')
  declare({ missing: benchmark })
  f.fail(/Unknown benchmark check/, '--benchmarks')
  declare({ growth: benchmark })
  f.fail(/Missing file/, '--update', 'packages/a')
  for (const change of [{ samples: {} }, { samples: { small: [] } }, { samples: { small: ['cost', 'cost'] } }, { adversary: '' }]) {
    declare({ growth: { ...benchmark, ...change } })
    f.fail(/required sample metrics/, '--benchmarks')
  }
})

test('rejects incomplete, ambiguous or nonnumeric benchmark evidence', () => {
  const file = 'packages/a/test/growth.test.ts'
  const pass = { status: 'passed', meta: { benchmark: { small: { cost: 0 } } } }
  const report = (assertionResults, name = file) => ({ success: true, testResults: [{ name, status: 'passed', assertionResults }] })
  const read = input => readSamples(input, file, { small: ['cost'] })
  assert.throws(() => read(report([pass], 'other.test.ts')), /one passing suite/)
  const regression = report([{ status: 'failed', fullName: 'bounded read', failureMessages: ['cost grew'] }])
  assert.throws(() => read({ ...regression, success: false }), /bounded read: cost grew/)
  assert.throws(() => read(report([])), /Missing sample/)
  assert.throws(() => read(report([pass, pass])), /duplicate/)
  assert.throws(() => read(report([{ ...pass, status: 'pending' }])), /Incomplete/)
  for (const small of [{}, [], { rows: 1 }, { cost: '0' }, { cost: null }, { cost: NaN }]) {
    assert.throws(() => read(report([{ status: 'passed', meta: { benchmark: { small } } }])), /numeric/)
  }
})

test('shared benchmarks require current consumers and execute the original measurement once across aliases', t => {
  const f = fixture(t)
  f.write(benchmark.config, 'export default { test: { globals: true } }')
  f.write(f.checkPath, `
    it('measures the original path', ({ task }) => {
      task.meta.benchmark = { small: { missing: 0 }, large: { missing: 1 } }
    })
  `)
  f.write(f.gate, { checks: { growth: f.checkPath }, coverage: f.coverage, benchmarks: { growth: benchmark } })
  f.pass('--update', 'packages/a')
  f.pass('--update', 'apps/b')
  f.commit()
  // Matching names in distinct modules carry no evidence about a shared path.
  f.fail(/No shared benchmarks/, '--run', 'shared')
  f.write(f.otherGate, { checks: { growth: f.sharedCheck, consumer: f.checkPath }, coverage: f.coverage })
  f.fail(/Stale shared benchmark participant apps\/b/, '--run', 'shared')
  f.pass('--update', 'apps/b')
  const report = JSON.parse(f.pass('--run', 'shared'))
  assert.deepEqual(report.shared, { 'packages/a:growth': ['apps/b', 'packages/a'] })
  assert.deepEqual(report.participants, { 'apps/b': f.revision(f.otherGate), 'packages/a': f.revision(f.gate) })
  assert.deepEqual(Object.keys(report.results), ['packages/a:growth'])
  assert.equal(report.results['packages/a:growth'].samples.large.missing, 1)
  f.write('apps/b/src/consumer.ts', 'export const updated = true')
  f.fail(/Stale shared benchmark participant apps\/b/, '--run', 'shared')
  f.write(f.checkPath, "it('passes without a measurement', () => {})")
  f.pass('--update', 'apps/b')
  f.pass('--update', 'packages/a')
  const empty = f.checkIn(f.cwd, '--run', 'shared')
  assert.equal(empty.status, 1)
  assert.match(JSON.parse(empty.stdout).results['packages/a:growth'].error, /Missing sample/)
})
