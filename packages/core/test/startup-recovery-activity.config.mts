import { createHash } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

const root = resolve(import.meta.dirname, '../../..')
const activity = 'packages/core/src/agent-session-recovery/continuity-activity.ts'
const policy = 'packages/core/src/agent-session-recovery/continuity-policy.ts'
const attempt = 'packages/core/src/agent-session-recovery/continuity-attempt.ts'
const prompt = 'packages/core/src/prompt-submission.ts'
const reconciliation = 'packages/core/src/agent-session-recovery/reconciliation.ts'
const mutations: Record<string, Array<[string, string, string]>> = {
  'stale-post-launch-receipt': [[reconciliation, 'const input = exact.continuityOperations?.[operationId]?.launchInput', 'const input = observedInput']],
  'skip-final-continuation-fence': [[prompt, 'control.recoveryInput?.assertSession(stored)', 'void stored']],
  'ignore-interrupted-turn': [[policy, "activity.state === 'working' || activity.state === 'interrupted'", "activity.state === 'working'"]],
  'renew-interrupted-turn': [[activity, "const at = interruption.nativeObservedAt", "const at = status.observedAt"]],
  'ignore-consumed-interruption': [[activity,
    'if (!admission || status.nativeTurnId !== cut?.previousTurnId && (afterClaim || providerAdmittedTurn))',
    'if (true)']],
  'skip-native-end': [[activity, 'endAt ?? status.stateEnteredAt ?? sameActivityAt', 'status.stateEnteredAt ?? sameActivityAt']],
  'observer-time': [[activity, 'agentNativeTurnEnd(session, status.nativeTurnId)?.nativeObservedAt', 'agentNativeTurnEnd(session, status.nativeTurnId)?.observedAt']],
  'ignore-native-scope': [[activity, 'agentNativeTurnEnd(session, status.nativeTurnId)?.nativeObservedAt', 'session.nativeTurnEnds?.turns[status.nativeTurnId!]?.nativeObservedAt']],
  'ignore-consumed': [
    [activity, '(sameTurn && status?.idleEvidenceConsumed) ||', ''],
    [activity, "if (!status || (status.state === 'done' && status.idleEvidenceConsumed)) return undefined", 'if (!status) return undefined']
  ],
  'ignore-accepted-done-time': [[activity, 'endAt ?? status.stateEnteredAt ?? sameActivityAt', 'endAt ?? status.stateEnteredAt']],
  'skip-consumer': [[attempt, 'admission = agentContinuityAdmission({ session: current, trigger: receipt.trigger, policy,',
    'admission = agentContinuityAdmission({ session: ports.events.projectSession(current), trigger: receipt.trigger, policy,']],
  'require-status-summary': [[activity, 'if (activity && (!status || activityEvidenceSupersedes(activity, status))) {',
    'if (activity && status && activityEvidenceSupersedes(activity, status)) {']],
  'borrow-other-turn-clock': [[activity, 'activityState === status.state && sameTurn &&', 'activityState === status.state &&']],
  'ignore-newer-native-fact': [[activity, '(!status || activityEvidenceSupersedes(activity, status))', '!status']],
  'ignore-input-admission': [[activity, " ||\n    activity?.promptSubmissionId !== session.promptCompletionAdmission?.submissionId", '']]
}

export default defineConfig({ root, cacheDir: resolve(root, '.local/cache/startup-recovery-activity'), plugins: [{
  name: 'startup-recovery-activity-proof', enforce: 'pre', transform(code, id) {
    const path = relative(root, id.split('?')[0]!)
    if (![activity, policy, attempt, prompt, reconciliation].includes(path)) return
    const original = code, mutation = process.env.AMX_STARTUP_ACTIVITY_MUTATION
    if (mutation) {
      const edits = mutations[mutation]
      if (!edits) throw new Error('Unknown activity mutation: ' + mutation)
      for (const [target, anchor, replacement] of edits) if (path === target) {
        if (code.split(anchor).length !== 2) throw new Error('Mutation anchor not unique: ' + mutation)
        code = code.replace(anchor, replacement)
      }
    }
    if (process.env.AMX_STARTUP_ACTIVITY_LOADED) appendFileSync(process.env.AMX_STARTUP_ACTIVITY_LOADED,
      JSON.stringify({ path, originalSHA256: createHash('sha256').update(original).digest('hex'),
        sha256: createHash('sha256').update(code).digest('hex'), ...(code !== original ? { mutation } : {}) }) + '\n')
    if (code !== original) return { code, map: null }
  }
}], test: { include: ['packages/core/test/startup-recovery-activity.test.ts', 'packages/core/test/agent-semantic-state-entry.test.ts',
  'packages/core/test/agent-session-continuity.test.ts', 'packages/core/test/session-continuity-input.test.ts'], passWithNoTests: false, fileParallelism: false, maxWorkers: 1,
  testTimeout: 20_000, hookTimeout: 15_000 } })
