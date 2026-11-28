import { defineConfig } from 'vitest/config'
import { relative } from 'node:path'
import source from './vitest.mote-context.config.mts'

const cuts = {
  assignments: ['GoalPlanGraph.tsx', '{showAssignments ? <nav', '{true ? <nav'],
  history: ['GoalPlanDelivery.tsx', '{showPrevious ? previous.map', '{true ? previous.map'],
  'missing-review-issue': ['GoalPlanDelivery.tsx', 'collection?.workflowReviewIssue && !request', 'false']
} as const
const selected = Object.entries(cuts).find(([name]) => name === process.env.AGENTMUX_GOAL_DISCLOSURE_MUTATION)?.[1]

export default defineConfig({ ...source,
  // Keep UI preview leaves, while the three existing persistence consumers use
  // their shipping Desktop ports, as the Goal edit product proof does.
  plugins: [...(source.plugins ?? []), { name: 'original-desktop-user-document-owner', enforce: 'pre', transform(code, id) {
    const path = relative(source.root!, id.split('?')[0]!)
    if (selected && path === 'apps/desktop/src/renderer/src/components/' + selected[0]) {
      const [, before, after] = selected
      if (code.split(before).length !== 2) throw new Error('Expected one Goal disclosure mutation target')
      return code.replace(before, after)
    }
    if (['apps/desktop/src/renderer/src/store.ts', 'apps/desktop/src/renderer/src/lib/desktop-user-state.ts', 'apps/desktop/src/renderer/src/lib/launcher-state.ts'].includes(path))
      return code.replaceAll('__AGENTMUX_WEB_PREVIEW__', 'false')
  } }],
  test: { ...source.test, include: ['apps/desktop/test/goal-plan-delivery-workflow.test.tsx'], setupFiles: [], globalSetup: [], passWithNoTests: false, maxWorkers: 1, fileParallelism: false, testTimeout: 30000, hookTimeout: 30000 } })
