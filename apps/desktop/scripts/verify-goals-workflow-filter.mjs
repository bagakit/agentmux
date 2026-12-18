import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

const cwd = resolve(import.meta.dirname, '../../..')
const common = [resolve(cwd, 'node_modules/vitest/vitest.mjs'), 'run', '--no-file-parallelism', '--config', 'apps/desktop/test/vitest.goals-workflow-filter.config.mts', '--reporter=json']
const cases = [
  ['ignore-stage', 'filters the actual board lanes by workflow', 'ui'],
  ['leak-history', 'keeps paged history in its reading scope', 'Returning to All restores hidden history'],
  ['ignore-project', 'keeps project-only paging', 'project paging must leave ordinary history hidden'],
  ['ignore-routing', 'keeps routing-only paging', 'routing paging must leave ordinary history hidden'],
  ['ignore-assignee', 'keeps assignee-only paging', 'assignee paging must leave ordinary history hidden'],
  ['stale-search-page', 'commits only the new search page after scrolling among 820 history matches', 'New search never commits the old page width'],
  ['reset-manual-page', 'keeps project-only paging', 'project restores only the original manual pages'],
  ['keep-scroll', 'keeps paged history in its reading scope', 'A shorter result must not inherit'],
  ['compact-done', 'keeps the compact Finished stage distinct', 'The compact stage must be distinguishable'],
  ['reverse-stage-order', 'leads with the next human handoff', 'mine'],
  ['merge-closeout', 'separates unfinished closeout', 'Needs closeout goals']
]
const directory = mkdtempSync(resolve(tmpdir(), 'goals-workflow-filter-'))
function check(mutation = '', name = '') {
  const evidence = resolve(directory, mutation + '.json')
  const run = spawnSync(process.execPath, [...common, ...(name ? ['-t', name] : [])], {
    cwd, env: { ...process.env, GOALS_WORKFLOW_MUTATION: mutation, GOALS_WORKFLOW_MUTATION_EVIDENCE: evidence, NO_COLOR: '1' },
    encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024
  })
  if (run.error) throw run.error
  assert.equal(run.status, mutation ? 1 : 0, run.stderr + run.stdout)
  return JSON.parse(run.stdout).testResults.flatMap(file => file.assertionResults)
}
try {
  const original = check()
  for (const [mutation, name, reason] of cases) {
    assert.ok(original.some(test => test.title.includes(name) && test.status === 'passed'), name)
    const failed = check(mutation, name).filter(test => test.status === 'failed')
    const proof = JSON.parse(readFileSync(resolve(directory, mutation + '.json'), 'utf8'))
    assert.equal(proof.mutation, mutation)
    assert.notEqual(proof.loadedSHA256, proof.originalSHA256)
    assert.equal(failed.length, 1)
    const message = failed[0].failureMessages.join('\n')
    assert.ok(failed[0].title.includes(name) && message.includes('AssertionError') && message.includes(reason), message)
    console.log(JSON.stringify({ ...proof, title: failed[0].title, assertion: message.split('\n')[0] }))
  }
  console.log(original.length + ' board tests passed and all targeted product mutations failed their behavior assertions.')
} finally { rmSync(directory, { recursive: true, force: true }) }
