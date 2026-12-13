import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

test('packs detached sources via prepack and runs an extracted TypeScript consumer', () => checkPackage('extract'))
test('installs the tarball offline in a TypeScript consumer', () => checkPackage('install'))

function checkPackage(mode) {
  const root = mkdtempSync(join(tmpdir(), 'message-engine-'))
  const source = join(root, 'packages', 'source'), consumer = join(root, 'consumer')
  const pkg = fileURLToPath(new URL('../', import.meta.url))
  const ts = dirname(createRequire(import.meta.url).resolve('typescript/package.json'))
  const run = (cwd, file, ...args) => execFileSync(file, args, {
    cwd, encoding: 'utf8',
    env: { ...process.env, NODE_PATH: '', NODE_OPTIONS: '', npm_config_cache: join(root, 'cache'),
      npm_config_offline: 'true', npm_config_update_notifier: 'false' }
  })
  try {
    mkdirSync(join(source, 'node_modules'), { recursive: true })
    mkdirSync(consumer)
    for (const entry of ['src', 'scripts', 'package.json', 'tsconfig.json', 'README.md']) {
      cpSync(join(pkg, entry), join(source, entry), { recursive: true })
    }
    symlinkSync(ts, join(source, 'node_modules', 'typescript'), 'junction')
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'agentmux-workspace', private: true }))
    // Exercise prepack from both a clean checkout and a previously built tree.
    if (mode === 'install') {
      mkdirSync(join(source, 'dist'))
      for (const suffix of ['js', 'd.ts']) writeFileSync(join(source, 'dist', 'obsolete.' + suffix), 'export {}')
    }
    const [packed] = JSON.parse(run(source, 'npm', 'pack', '--offline', '--json', '--ignore-scripts=false', '--foreground-scripts=false'))
    const tarball = join(source, packed.filename)
    for (const file of ['index.js', 'index.d.ts', 'conformance.js', 'conformance.d.ts']) {
      assert.ok(packed.files.some(({ path }) => path === 'dist/' + file), 'Missing packed export ' + file)
    }
    assert.ok(!packed.files.some(({ path }) => path.includes('obsolete')))
    assert.ok(packed.files.every(({ path }) => ['package.json', 'README.md'].includes(path) || /^dist\/[^/]+\.(js|d\.ts)$/.test(path)))
    writeFileSync(join(consumer, 'package.json'), JSON.stringify({ private: true, type: 'module' }))
    if (mode === 'install') {
      run(consumer, 'npm', 'install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--package-lock=true', '--lockfile-version=3', tarball)
      const installed = JSON.parse(readFileSync(join(consumer, 'package-lock.json'), 'utf8'))
      assert.deepEqual(Object.keys(installed.packages), ['', 'node_modules/@agentmux/message-engine'])
    } else {
      const target = join(consumer, 'node_modules', '@agentmux', 'message-engine')
      mkdirSync(target, { recursive: true })
      run(target, 'tar', '-xf', tarball, '--strip-components=1')
    }
    writeFileSync(join(consumer, 'app.ts'), `
      import { decide, DeliveryJournal, RecipientScheduler, TransportAttempt, type Control, type KeyCodec, type ScheduledJob } from '@agentmux/message-engine'
      import { verifyTransport } from '@agentmux/message-engine/conformance'
      type Order = { shop: string, order: number, destination: string, delivery?: string }
      const keys: KeyCodec<Order> = {
        parts: k => ({ scope: k.shop, producer: 'sales', id: String(k.order), target: k.destination,
          ...(k.delivery === undefined ? {} : { attemptId: k.delivery }) }),
        withAttempt: (k, delivery) => ({...k, delivery})
      }
      const current: Control<Order, string, string> = { state: 'enabled', at: 1, ref: { waitGeneration: 1,
        key: { shop: 'inbox', order: 42, destination: 'r' } } }
      const result = decide(keys, current, { kind: 'dispatch', gateId: 'g', ref: current.ref, at: 2 })
      if (result.kind !== 'append') throw new Error('Missing gate')
      const recovered: Control<Order> = JSON.parse(JSON.stringify(result.control))
      const again = decide(keys, recovered, { kind: 'dispatch', gateId: 'other', ref: current.ref, at: 3 })
      if (again.kind !== 'rejected') throw new Error('Duplicate dispatch')
      let saved = current
      const journal = new DeliveryJournal<Order, string, string>(keys, {
        now: () => 2, newId: () => 'durable-gate',
        transaction: async fn => fn({
          read: () => ({ control: saved }), occupied: () => false, readStop: () => undefined,
          appendControl: control => { saved = control }, appendStop: () => { throw Error('unused') }
        })
      })
      const job: ScheduledJob = { sequence: 1, requested: true, active: false, backgroundOrder: 'protected' }
      const writes: string[] = []
      await new RecipientScheduler<ScheduledJob>({
        jobs: () => [job], blocked: () => false, cancelled: () => false,
        advance: async () => new TransportAttempt(keys, current.ref, current.ref.key).run({
          authorize: async (plan: string) => {
            const result = await journal.dispatch(current.ref, { prepare: async () => ({ handoff: plan }) })
            return result.kind === 'authorized' ? result.link : null
          },
          submit: async authorize => {
            const link = await authorize('payload')
            if (!link || link.gateId !== saved.gateId) throw Error('missing commit')
            writes.push(link.gateId)
          }
        }),
        failed: async (_, error) => { throw error }, report: (_, error) => { throw error }
      }).schedule('inbox')
      if (writes.join() !== 'durable-gate') throw Error('wrong write')
      await verifyTransport({
        keys, ref: current.ref, key: current.ref.key,
        open() {
          let count = 0
          return { writes: () => count, adapter: {
            authorize: async () => ({ ref: current.ref, gateId: 'independent' }),
            submit: async authorize => { if (await authorize('plan')) count++ }
          } }
        }
      })
      // @ts-expect-error No retry without proof of a whole refusal.
      const unsafe: import('@agentmux/message-engine').Command<Order> = {kind: 'retry', ref: current.ref, attemptId: 'a', at: 4}
    `)
    run(consumer, process.execPath, join(ts, 'bin/tsc'), '--strict', '--exactOptionalPropertyTypes', '--noUncheckedIndexedAccess', '--target', 'ES2022', '--module', 'NodeNext', 'app.ts')
    run(consumer, process.execPath, 'app.js')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
