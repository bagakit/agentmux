import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

test('builds detached sources and installs the resulting tarball offline in a TypeScript consumer', () => {
  const root = mkdtempSync(join(tmpdir(), 'message-engine-'))
  const source = join(root, 'source'), consumer = join(root, 'consumer')
  const pkg = fileURLToPath(new URL('../', import.meta.url))
  const ts = dirname(createRequire(import.meta.url).resolve('typescript/package.json'))
  const run = (cwd, file, ...args) => execFileSync(file, args, {
    cwd, env: { ...process.env, NODE_PATH: '', NODE_OPTIONS: '', npm_config_cache: join(root, 'cache') }, encoding: 'utf8'
  })
  try {
    mkdirSync(join(source, 'node_modules'), { recursive: true })
    mkdirSync(consumer)
    for (const entry of ['src', 'scripts', 'package.json', 'tsconfig.json', 'README.md']) {
      cpSync(join(pkg, entry), join(source, entry), { recursive: true })
    }
    symlinkSync(ts, join(source, 'node_modules', 'typescript'), 'junction')
    run(source, process.execPath, 'scripts/build.mjs')
    const [packed] = JSON.parse(run(source, 'npm', 'pack', '--offline', '--json', '--ignore-scripts'))
    assert.ok(packed.files.every(({ path }) => ['package.json', 'README.md'].includes(path) || /^dist\/[^/]+\.(js|d\.ts)$/.test(path)))
    writeFileSync(join(consumer, 'package.json'), JSON.stringify({ private: true, type: 'module' }))
    run(consumer, 'npm', 'install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', join(source, packed.filename))
    const installed = JSON.parse(readFileSync(join(consumer, 'package-lock.json'), 'utf8'))
    assert.deepEqual(Object.keys(installed.packages), ['', 'node_modules/@agentmux/message-engine'])
    writeFileSync(join(consumer, 'app.ts'), `
      import { decide, DeliveryJournal, RecipientScheduler, TransportAttempt, type Control, type ScheduledJob } from '@agentmux/message-engine'
      const current: Control = { state: 'enabled', at: 1, ref: { waitGeneration: 1,
        key: { kind: 'message', agentSessionId: 'inbox', expectedRun: { runId: 'r' }, messageId: 'm' } } }
      const result = decide(current, { kind: 'dispatch', gateId: 'g', ref: current.ref, at: 2 })
      if (result.kind !== 'append') throw new Error('Missing gate')
      const recovered: Control = JSON.parse(JSON.stringify(result.control))
      const again = decide(recovered, { kind: 'dispatch', gateId: 'other', ref: current.ref, at: 3 })
      if (again.kind !== 'rejected') throw new Error('Duplicate dispatch')
      let saved = current
      const journal = new DeliveryJournal({
        now: () => 2, newId: () => 'durable-gate',
        transaction: async fn => fn({
          read: () => ({ control: saved }), readStop: () => undefined,
          appendControl: control => { saved = control }, appendStop: () => { throw Error('unused') }
        })
      })
      const job: ScheduledJob = { sequence: 1, requested: true, active: false, backgroundOrder: 'protected' }
      const writes: string[] = []
      await new RecipientScheduler<ScheduledJob>({
        jobs: () => [job], blocked: () => false, cancelled: () => false,
        advance: async () => new TransportAttempt(current.ref, current.ref.key).run({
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
      // @ts-expect-error No retry without proof of a whole refusal.
      const unsafe: import('@agentmux/message-engine').Command = {kind: 'retry', ref: current.ref, attemptId: 'a', at: 4}
    `)
    run(consumer, process.execPath, join(ts, 'bin/tsc'), '--strict', '--target', 'ES2022', '--module', 'NodeNext', 'app.ts')
    run(consumer, process.execPath, 'app.js')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
