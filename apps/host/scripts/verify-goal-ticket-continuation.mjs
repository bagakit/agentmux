import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../../..')
const proof = await mkdtemp(join(tmpdir(), 'goal-ticket-continuation-'))
const runs = [
  { id: 'baseline' },
  { id: 'skip-collection', title: 'a real planned tick reaches Core', expected: 'an uncollected report names its exact reply and delivery',
    path: 'packages/demand/src/goal-patrol.ts', anchor: "if (!delegation.collection) return { kind: 'collect', ...delivery, replyMessageId: delegation.report.replyMessageId }",
    replacement: "if (!delegation.collection) return { kind: 'review', ...delivery }" },
  { id: 'lose-first-plan', title: 'new authorization freezes', expected: 'input includes the frozen Goal handoff',
    path: 'apps/host/src/continuous-progress-loop-manager.ts', anchor: 'goalLoopPrompt(source, work, input.goalInstruction)',
    replacement: 'goalLoopPrompt(source, input.prompt, input.goalInstruction)' },
  { id: 'repeat-evidence', title: 'one evidence check survives restart.*lost ACK false', expected: 'same deliveries stay parked after restart',
    path: 'apps/host/src/continuous-progress-task-source.ts', anchor: 'if (lastCheck === goalResultCheck)', replacement: 'if (false)' },
  { id: 'old-supervisor', title: 'a cold old loop checks the current plan Supervisor', expected: 'role removal pauses the original loop',
    path: 'apps/host/src/continuous-progress-loop-manager.ts',
    anchor: '(!goal || goal.supervisorSessionId !== loop.agentSessionId || !goal.assigneeSessionIds.includes(loop.agentSessionId))',
    replacement: 'false' },
  { id: 'forget-consumer', file: 'packages/demand/test/goal-feedback.test.ts', title: 'reopens only consumers',
    expected: 'only the proven dependency cone needs fresh evidence', path: 'packages/demand/src/goal-recheck.ts',
    anchor: 'frontier.push(item.review!.completion!.hash)', replacement: 'void item' },
  { id: 'lose-counterexample', file: 'packages/demand/test/goal-feedback.test.ts', title: 'retains one-sided counterexamples',
    expected: 'the negative example is frozen into the signed task', path: 'packages/demand/src/goals.ts',
    anchor: "no && 'Avoid ' + JSON.stringify(no)", replacement: "no && 'Avoid an unspecified result'" },
  { id: 'forget-interruption', title: 'one confirmed worker failure', expected: 'confirmed failure reaches the original manager for recovery',
    path: 'apps/host/src/continuous-progress-task-source.ts',
    anchor: 'const feedback = executionFeedback(observation, goal)', replacement: 'const feedback = executionFeedback(undefined, goal)' },
  { id: 'stale-report', file: 'packages/demand/test/goal-feedback.test.ts', title: 'revalidates independent evidence',
    expected: 'a superseded report cannot retire work', path: 'packages/demand/src/demand-store.ts',
    anchor: 'scope.submissionId !== revision.retire.submissionId', replacement: 'false' },
  { id: 'orphan-dependent', file: 'packages/demand/test/goal-feedback.test.ts', title: 'revalidates independent evidence',
    expected: 'a dependent cannot lose its prerequisite', path: 'packages/demand/src/demand-store.ts',
    anchor: 'node.dependsOn.some(id => selected.has(id))', replacement: 'false' },
  { id: 'skip-scope', title: 'reconsiders unused work', expected: 'current scope takes priority over duplicate dispatch',
    path: 'apps/host/src/continuous-progress-task-source.ts',
    anchor: 'goalTicketStep(goal, item, latest, scope)', replacement: 'goalTicketStep(goal, item, latest)' },
  { id: 'skip-held', title: 'checks the exact held input', expected: 'a paused check reads the original Core receipt',
    path: 'apps/host/src/continuous-progress-loop-manager.ts',
    anchor: 'await this.reconcileLoopInput(committed,', replacement: 'if (false) await this.reconcileLoopInput(committed,' },
  { id: 'restored' },
]
try {
  for (const { expected, title, file, ...change } of runs) {
    const loaded = join(proof, change.id)
    const result = await new Promise((resolve, reject) => {
      const child = spawn(join(root, 'node_modules/.bin/vitest'), ['run', '--configLoader', 'runner', '--no-cache', '--reporter=json',
        '--config', 'apps/desktop/test/vitest.goal-plan-continuation.config.mts',
        ...(title ? [file ?? 'apps/desktop/test/goal-plan-continuation-product.test.ts', '-t', title] : [])], {
        cwd: root, env: { ...process.env, GOAL_MANAGER_ROLE_MUTATION: expected ? JSON.stringify(change) : '', GOAL_MANAGER_ROLE_LOADED: loaded },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let stdout = '', stderr = ''
      child.stdout.on('data', value => { stdout += value }); child.stderr.on('data', value => { stderr += value })
      child.once('error', reject); child.once('close', (code, signal) => resolve({ code, signal, stdout, stderr }))
    })
    assert.equal(result.signal, null, result.stderr)
    let report
    try { report = JSON.parse(result.stdout) } catch (cause) { throw new Error(result.stderr + result.stdout, { cause }) }
    assert.ok(report.numTotalTests >= (expected ? 1 : 10), result.stderr + result.stdout)
    const failures = report.testResults.flatMap(suite => suite.assertionResults).flatMap(test => test.failureMessages).join('\n')
    if (expected) {
      const source = (await readFile(loaded, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
      assert.ok(source.some(item => item.path === change.path && item.mutant === change.id && item.loadedSHA256 !== item.originalSHA256))
      assert.equal(result.code, 1, failures)
      assert.equal(report.numFailedTests, 1, failures)
      assert.equal(report.numPassedTests, 0)
      assert.ok(failures.includes(expected), failures)
    } else {
      assert.equal(result.code, 0, result.stderr + failures)
      for (const name of ['goal-plan-continuation-product', 'goal-plan-progress', 'goal-ticket-step', 'goal-feedback', 'goal-plan-guidance', 'amux-protocol-catalog']) {
        const suite = report.testResults.find(item => item.name.endsWith('/' + name + '.test.ts'))
        assert.ok(suite?.assertionResults.length > 0, 'Missing original suite: ' + name)
      }
      assert.equal(report.numPassedTests, report.numTotalTests)
    }
    console.log(JSON.stringify({ id: change.id, result: expected ? 'mutation killed' : 'passed' }))
  }
} finally { await rm(proof, { recursive: true, force: true }) }
