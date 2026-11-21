import { defineConfig } from 'vitest/config'
import source from './restored-future-input.config.mts'

const mutations: Record<string, { file: string; anchor: string; replacement: string }> = {
  'shared-mote-target': { file: 'apps/host/src/continuous-progress-loop-manager.ts',
    anchor: "return ['mote-schedule-thread', loop.hostId, loop.loopId]", replacement: "return ['mote-schedule-thread', loop.hostId]" },
  'fixed-supervisor-run': { file: 'apps/host/src/goal-loop-execution.ts',
    anchor: 'session.run.runId !== initialRunId &&\n      !sessionSemanticResumeSourceRuns(session).includes(initialRunId)', replacement: 'session.run.runId !== initialRunId' },
  'skip-original-receipt': { file: 'apps/host/src/continuous-progress-loop-manager.ts',
    anchor: 'if (hasHeldGoalInput(selected)) await this.reconcileGoalInput(selected, checkAt, controller.signal)', replacement: 'if (hasHeldGoalInput(selected)) return' }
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
