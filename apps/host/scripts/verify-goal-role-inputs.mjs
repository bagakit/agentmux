import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../../..')
const guidance = 'packages/core/src/goal-role-guidance.ts'
const input = 'apps/host/src/goal-role-input.ts'
const discussions = 'apps/host/src/goal-discussions.ts'
const delivery = 'apps/host/src/continuous-progress-delivery.ts'
const roleText = "guideText(role === 'manager' ? guideSharedGoalManager : guideSharedGoalExecutor)"
const common = 'guideText(guideSharedGoalCommon)'
const change = (file, before, after) => ({ file, before, after })

// Each mutation must reach its own passing consumer and fail a behavioral assertion.
const checks = [
  ['goal-role-guidance.test.ts', 'presents the selected responsibility',
    change(guidance, roleText + ', ' + common, common + ', ' + roleText),
    change(guidance, 'JSON.stringify(identity)', "JSON.stringify(identity) + ' amux goal --skill'")],
  ['goal-role-guidance.test.ts', 'launch and reused input', change(guidance, 'JSON.stringify(identity)', 'JSON.stringify({})')],
  ['goal-role-guidance.test.ts', 'both human closeout choices',
    change(guidance, common, common + ".replace('accepts without closing', 'closes')")],
  ['goal-role-input.test.ts', 'a frozen original application',
    change(input, 'if (original) return original.admission?.intent?.message?.systemContext', 'if (original) return note')],
  ['goal-role-input.test.ts', 'an existing claim without a system segment',
    change(input, 'message?.systemContext', 'message?.systemContext ?? note')],
  ['goal-workflow-budget.test.ts', 'uses executor guidance',
    change(input, 'goalRoleGuidance(role)', "goalRoleGuidance({ ...role, role: 'manager' })")],
  ['goal-first-discussion.test.ts', 'keeps one manager role',
    change(discussions, "goalRoleGuidance({ role: 'manager'", "goalRoleGuidance({ role: 'executor'"),
    change(discussions, '[goalRoleGuidance(', "['Goal role: manager', goalRoleGuidance("),
    change(discussions, ': await taskContext(goal, request.mode)', ": 'Goal role: manager' + await taskContext(goal, request.mode)")],
  ['goal-plan-continuation-product.test.ts', 'original local service route',
    change('apps/host/src/continuous-progress-loop-manager.ts', "goalRoleGuidance({ role: 'manager'", "goalRoleGuidance({ role: 'executor'"),
    change(delivery, 'undefined, undefined, pending.agentMuxNote, undefined', 'undefined, undefined, undefined, undefined')],
  ['goal-plan-continuation-product.test.ts', 'original remote-route service route',
    change(delivery, 'hostId: loop.hostId, run: condition.expectedRun', "hostId: 'local', run: condition.expectedRun")]
]
const mounted = [
  ['goal-discussion-recipient.test.tsx', 'explicit request reaches that exact original Core input',
    change('apps/desktop/src/renderer/src/store.ts', 'expectedCloseoutBasis! } : { mode }', "expectedCloseoutBasis! } : { mode: 'open' }")]
]

function run(cwd, group, mutation) {
  const dir = mkdtempSync(resolve(tmpdir(), 'amux-role-'))
  try {
    const observed = resolve(dir, 'observed')
    const env = { ...process.env }
    delete env.AGENTMUX_TEST_ROLE_CHANGE
    if (mutation) env.AGENTMUX_TEST_ROLE_CHANGE = JSON.stringify({ ...mutation, observed })
    const result = spawnSync(resolve(root, 'node_modules/.bin/vitest'), ['run',
      '--config', resolve(root, 'apps/host/test/vitest.goal-role-inputs.config.mts'),
      ...new Set(group.map(([file]) => file)), '-t', group.map(([, title]) => title).join('|'),
      '--reporter=json'], { cwd, env, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
    if (result.error) throw result.error
    assert.ok(result.stdout.trim(), result.stderr || result.signal)
    const data = JSON.parse(result.stdout)
    const tests = data.testResults.flatMap(suite => suite.assertionResults
      .filter(test => test.status === 'passed' || test.status === 'failed').map(test => ({ ...test, file: suite.name })))
    for (const suite of data.testResults) {
      if (!suite.assertionResults.length) throw new Error(suite.name + ' ' + suite.message)
    }
    assert.equal(tests.length, group.length, JSON.stringify(tests.map(item => item.title)) + result.stderr)
    assert.equal(data.numRuntimeErrorTestSuites ?? 0, 0)
    for (const [file, title] of group) {
      const test = tests.find(item => item.file.endsWith('/' + file) && item.title.includes(title))
      assert.ok(test, title)
      assert.equal(test.status, mutation ? 'failed' : 'passed', title + ' ' + test.failureMessages.join('\n'))
      if (mutation) {
        const source = readFileSync(resolve(root, mutation.file), 'utf8')
        const digest = createHash('sha256').update(source.replace(mutation.before, mutation.after)).digest('hex')
        assert.equal(readFileSync(observed, 'utf8'), digest)
        assert.equal(test.failureMessages.length, 1)
        assert.match(test.failureMessages[0], /^AssertionError: expected /)
        const caller = test.failureMessages[0].split('\n    at ').slice(1).find(frame => !frame.includes('/node_modules/'))
        assert.ok(caller?.includes('/' + file + ':'), test.failureMessages[0])
      }
    }
    assert.equal(result.status, mutation ? 1 : 0, result.stderr)
    console.log(mutation ? 'Rejected ' + mutation.file + ' / ' + mutation.before : 'Passed ' + tests.length + ' original consumers')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

for (const [cwd, group] of [[root, checks], [resolve(root, 'apps/desktop'), mounted]]) {
  for (const file of new Set(group.map(([name]) => name))) {
    const consumers = group.filter(([name]) => name === file)
    try { run(cwd, consumers) }
    catch (error) { console.error(error); process.exitCode = 1; continue }
    for (const check of consumers) {
      for (const mutation of check.slice(2)) {
        try { run(cwd, [check], mutation) }
        catch (error) { console.error(mutation, error); process.exitCode = 1 }
      }
    }
  }
}
