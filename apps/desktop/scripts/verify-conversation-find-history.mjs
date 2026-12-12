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
  for (const [name, test, module, failure] of [
    ['shared-highlight', 'keeps separate simultaneous workface highlights', 'ReadingFind.tsx', /to have a length of 2 but got 1/],
    ['history-scope', 'continues in exact recorded history', 'use-focus-history-search.ts', /expected .*no local match|no local match ["']/s],
    ['history-answer', 'shows the submitted answers', 'history-hit-excerpt.ts', /expected .*原记录中的文字匹配.*当前分支/s]
  ]) {
    const hits = join(temp, name)
    const mutation = spawnSync('pnpm', [...args, '-t', test], {
      cwd: root, env: { ...process.env, READING_FIND_MUTATION: name, READING_FIND_HITS: hits }, encoding: 'utf8' })
    const report = mutation.stdout + mutation.stderr
    assert.notEqual(mutation.status, 0)
    assert.ok(report.includes(test))
    assert.match(report, failure)
    assert.ok((await readFile(hits, 'utf8')).includes(module))
    console.log('Detected mutation', name, module)
  }
  await captureReadingDensity(evidence, { historyFind: true })
} finally { await rm(temp, { recursive: true, force: true }) }
