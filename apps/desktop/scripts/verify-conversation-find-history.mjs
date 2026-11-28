import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { captureReadingDensity } from './fixtures/conversation-reading-density/capture.mjs'

const root = resolve(import.meta.dirname, '../../..')
const evidence = resolve(process.argv[2] ?? join(root, '.local/conversation-find-history'))
await mkdir(evidence, { recursive: true })
const temp = await mkdtemp(join(tmpdir(), 'amux-find-check-'))
try {
  const args = ['exec', 'vitest', 'run', '--config', 'apps/desktop/test/vitest.reading-find.config.mts', '--maxWorkers=1', '--no-cache']
  const baseline = spawnSync('pnpm', args, { cwd: root, encoding: 'utf8' })
  assert.equal(baseline.status, 0, baseline.stderr + baseline.stdout)
  assert.match(baseline.stdout, /reading-find\.test\.tsx.*\([1-9]\d* tests\)/)
  const hits = join(temp, 'mutation-loads')
  const mutation = spawnSync('pnpm', [...args, '-t', 'continues in exact recorded history'], {
    cwd: root, env: { ...process.env, READING_FIND_MUTATION: 'history-scope', READING_FIND_HITS: hits }, encoding: 'utf8' })
  assert.notEqual(mutation.status, 0)
  assert.match(mutation.stdout + mutation.stderr, /continues in exact recorded history/)
  assert.match(mutation.stdout + mutation.stderr, /expected .*no local match|no local match ["']/s)
  assert.match(await readFile(hits, 'utf8'), /use-focus-history-search\.ts/)
  await captureReadingDensity(evidence, { historyFind: true })
} finally { await rm(temp, { recursive: true, force: true }) }
