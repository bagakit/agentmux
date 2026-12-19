import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Worker } from 'node:worker_threads'

const compiler = createRequire(import.meta.url).resolve('typescript/bin/tsc')
const runner = join(import.meta.dirname, 'typecheck-tests.mjs')

async function compare(context, source, expected) {
  const root = await mkdtemp(join(tmpdir(), 'typecheck-'))
  context.after(() => rm(root, { recursive: true, force: true }))
  const config = 'tsconfig.json'
  await writeFile(join(root, config), JSON.stringify({
    compilerOptions: { strict: true, exactOptionalPropertyTypes: true, noUncheckedIndexedAccess: true,
      target: 'ES2024', declaration: true, skipLibCheck: true, types: [] },
    include: ['*.ts']
  }))
  await writeFile(join(root, 'ambient.d.ts'), 'interface Fixture { label?: string }')
  await writeFile(join(root, 'source.ts'), 'export const values: { item?: Fixture }[] = []')
  await writeFile(join(root, 'consumer.ts'), `import { values } from './source'\n${source}`)
  const run = args => spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' })
  const reference = run([compiler, '-p', config, '--pretty', 'false', '--noEmit'])
  const result = run([runner, config])
  assert.equal(reference.status, expected.length ? 2 : 0, reference.stdout)
  assert.deepEqual(reference.stdout.match(/TS\d+/g) ?? [], expected)
  assert.equal(result.status, expected.length ? 1 : 0, result.stderr)
  assert.equal(result.stderr, reference.stdout)
  assert.match(result.stdout, /from 3 roots/)
}

test('retains diagnostics with the same displayed location but distinct spans', context =>
  compare(context, 'values[0].item.label\nvalues.push({ item: { label: undefined } })', ['TS2532', 'TS2532', 'TS2375']))

test('checks declaration portability after a clean semantic pass', context =>
  compare(context, 'export const handle = new class { private state = values }', ['TS4094']))

test('resolves ambient declarations and imported types in one test program', context =>
  compare(context, 'export const label = values[0]?.item?.label', []))

test('detects a changed package export between batches even with identical source files', async context => {
  const root = await mkdtemp(join(tmpdir(), 'test-exports-'))
  context.after(() => rm(root, { recursive: true, force: true }))
  const config = join(root, 'tsconfig.json')
  const dependency = join(root, 'node_modules', 'fixture')
  await mkdir(dependency, { recursive: true })
  await writeFile(config, JSON.stringify({
    compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler', types: [], skipLibCheck: true },
    files: ['consumer.ts']
  }))
  await writeFile(join(root, 'consumer.ts'), "import { label } from 'fixture/detail'\nexport { other } from 'fixture'\nexport { label }")
  await writeFile(join(dependency, 'source.d.ts'), 'export declare const label: string, other: number')
  const manifest = join(dependency, 'package.json')
  const check = async declarations => {
    const worker = new Worker(runner, { workerData: { config, start: 0, declarations } })
    const [result] = await once(worker, 'message')
    return result
  }
  await writeFile(manifest, JSON.stringify({ exports: { '.': './source.d.ts', './detail': './source.d.ts' } }))
  const original = await check(false)
  assert.equal(original.count, 0, original.diagnostics)
  assert.equal((await check(true)).input, original.input)
  await writeFile(manifest, JSON.stringify({ exports: { '.': './source.d.ts' } }))
  const changed = await check(true)
  assert.equal(changed.total, original.total)
  assert.notEqual(changed.input, original.input)
  assert.match((await check(false)).diagnostics, /TS2307/)
})
