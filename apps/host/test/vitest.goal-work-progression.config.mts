import { defineConfig } from 'vitest/config'
import original from './vitest.goal-cross-host.config.mts'

const variants: Record<string, [string, string, string]> = {
  held: ['apps/host/src/goals.ts', 'heldGoalInput(loop) === heldInput', 'heldGoalInput(loop) !== undefined'],
  opportunity: ['packages/core/src/client.ts', "if (automatic !== 'idle-queue') return automatic", "if (automatic !== 'idle-queue') return 'idle-queue'"],
  initial: ['packages/core/src/client.ts', "if (session.promptCompletionAdmission && !agentPromptNotApplied(session)) return 'unconfirmed'", "return 'unconfirmed'"],
  changed: ['packages/core/src/client.ts', 'if (current !== stored && !isDeepStrictEqual(current, stored))', 'if (false)'],
  source: ['packages/core/src/client.ts', ' || !defaultNativePromptSource(stored, run.pid)', ''],
  draft: ['apps/host/src/goal-workflow-dispatch.ts', 'if (!await inputClear(target, signal))', 'if (false)'],
  slot: ['packages/demand/src/demand-store.ts', 'if (goalWorkflowBusySessions(projection).has(intent.workerAgentSessionId))', 'if (false)'],
  retry: ['apps/host/src/goal-delegation-owner.ts', 'if (original && saved.workflowLoopId && !existing.message)', 'if (false)'],
  receipt: ['packages/core/src/goal-delegation.ts', 'saved.sourceMessageId !== goalDispatchSource(dispatch)', 'false'],
}

export default defineConfig({ ...original,
  plugins: [...original.plugins ?? [], { name: 'check-workflow-guards', enforce: 'pre', transform(source, id) {
    const name = process.env.GOAL_PLACEMENT_MUTATION
    if (!name) return
    const change = variants[name]
    if (!change) throw Error('Unknown placement mutation')
    const [target, before, after] = change
    if (!id.split('?')[0]!.endsWith('/' + target)) return
    if (source.split(before).length !== 2) throw Error('Expected one placement mutation target')
    process.stderr.write('Placement mutation loaded ' + name + '\n')
    return source.replace(before, after)
  } }],
  test: { ...original.test, include: ['apps/host/test/goal-work-progression.test.ts', 'apps/host/test/goal-active-cost.test.ts'],
    passWithNoTests: false, testTimeout: 120_000 },
})
