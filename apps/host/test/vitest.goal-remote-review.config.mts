import { defineConfig } from 'vitest/config'
import original from './vitest.goal-cross-host.config.mts'

const mutations: Record<string, [string, string, string]> = {
  run: ['apps/host/src/goal-workflow-review.ts', 'authority.runId !== request.input.runId ||', ''],
  transaction: ['packages/demand/src/demand-store.ts', 'grant.input.runId !== admission.runId ||', ''],
  reserved: ['packages/demand/src/demand-store.ts', 'if (reserved || admission?.workflowOperationId) {', 'if (false) {'],
  receipt: ['apps/host/src/goal-workflow-review.ts', 'let review = goal.plan?.reviews.find(item => item.operationId === verdictId)', 'let review = undefined'],
  signature: ['packages/core/src/goal-plan-routing.ts', 'if (saved.review?.completion) {', 'if (false) {'],
  proof: ['packages/core/src/agent-creation-authority.ts', 'proof.requestDigest !== agentCreationIntentDigest(original) ||', ''],
}
export default defineConfig({
  ...original,
  plugins: [...(original.plugins ?? []), {
    name: 'workflow-review-mutation', enforce: 'pre', transform(source, id) {
      const name = process.env.AGENTMUX_TEST_REMOTE_REVIEW_MUTATION
      if (!name) return
      const mutation = mutations[name]
      if (!mutation) throw new Error('Unknown review mutation')
      if (!id.split('?')[0]!.endsWith('/' + mutation[0])) return
      if (source.split(mutation[1]).length !== 2) throw new Error('Review mutation needs one exact source anchor')
      const changed = source.replace(mutation[1], mutation[2])
      return { code: 'console.info(' + JSON.stringify('Loaded review mutation ' + name + ' in ' + mutation[0]) + ')\n' + changed, map: null }
    },
  }],
  test: { ...original.test, include: ['apps/host/test/goal-remote-review.test.ts', 'apps/host/test/goal-workflow-review.test.ts',
    'packages/demand/test/goal-plan.test.ts',
    'packages/core/test/goal-plan-proof.test.ts', 'packages/core/test/goal-public-method-discovery.test.ts'],
    passWithNoTests: false, testTimeout: 120_000 },
})
