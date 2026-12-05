import { defineConfig } from 'vitest/config'
import source from './restored-future-input.config.mts'

const mutations: Record<string, { file: string; anchor: string; replacement: string }> = {
  'scan-unrelated-schedule-targets': { file: 'packages/core/src/continuous-progress-scheduler.ts',
    anchor: 'this.targetLoops.get(this.targetKey(scope.target)),', replacement: 'this.order,' },
  'hide-successor-arrangements': { file: 'apps/host/src/continuous-progress-loop-manager.ts',
    anchor: '...(agentScope ? { targetAgentId: agentScope.agentId } : {}),', replacement: '' },
  'lock-agent-to-first-session': { file: 'apps/host/src/mote-schedule-threads.ts',
    anchor: 'const targetSessionId = identity?.currentSessionId ?? originalSessionId', replacement: 'const targetSessionId = originalSessionId' },
  'lock-thread-to-original-run': { file: 'apps/host/src/mote-schedule-threads.ts',
    anchor: ', scheduledThreadContinuation: true as const', replacement: '' },
  'skip-thread-resume-proof': { file: 'packages/core/src/client.ts',
    anchor: 'return eligible && sameSelectedSource && expected.providerId', replacement: 'return scheduledThreadContinuation || eligible && sameSelectedSource && expected.providerId' },
  'shared-mote-target': { file: 'apps/host/src/continuous-progress-loop-manager.ts',
    anchor: "return ['mote-schedule-thread', loop.hostId, conversationKey(work,loop.loopId,loop.nextCheckAt)]", replacement: "return ['mote-schedule-thread', loop.hostId]" },
  'fixed-supervisor-run': { file: 'apps/host/src/goal-loop-execution.ts',
    anchor: 'session.run.runId !== initialRunId &&\n      !sessionSemanticResumeSourceRuns(session).includes(initialRunId)', replacement: 'session.run.runId !== initialRunId' },
  'ignore-source-paused-goal': { file: 'apps/host/src/continuous-progress-loop-manager.ts',
    anchor: "reason !== 'input-unconfirmed' && reason !== 'source-changed'", replacement: "reason !== 'input-unconfirmed'" },
  'replace-restored-anchor': { file: 'packages/core/src/prompt-submission.ts',
    anchor: 'originalAdmission.restoredFrom !== control?.restoredFrom || intent.prompt !== prompt', replacement: 'intent.prompt !== prompt' },
  'skip-original-receipt': { file: 'apps/host/src/continuous-progress-loop-manager.ts',
    anchor: 'if (hasHeldLoopInput(selected)) await this.reconcileLoopInput(selected, checkAt, controller.signal)', replacement: 'if (hasHeldLoopInput(selected)) return' }
}
const selected = process.env.AUTOMATION_TARGET_MUTATION
const mutation = selected ? mutations[selected] : undefined
if (selected && !mutation) throw new Error('Unknown Automation target mutation: ' + selected)

export default defineConfig({ ...source,
  plugins: [...source.plugins ?? [], { name: 'automation-target-mutation', enforce: 'pre', transform(code, id) {
    if (!mutation || !id.split('?')[0]!.endsWith('/' + mutation.file)) return null
    if (code.split(mutation.anchor).length !== 2) throw new Error('Automation mutation must match one exact owner expression')
    return code.replace(mutation.anchor, mutation.replacement)
  } }], test: { ...source.test, include: [...source.test?.include ?? [],
    'apps/host/test/automation-targets.test.ts'] } })
