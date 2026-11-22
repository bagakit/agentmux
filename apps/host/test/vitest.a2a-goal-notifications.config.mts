import { defineConfig } from 'vitest/config'
import original from './vitest.goal-cross-host.config.mts'

export default defineConfig({ ...original, plugins: [...(original.plugins ?? []), {
  name: 'a2a-settled-reference-mutation', enforce: 'pre', transform(source, id) {
    if (!process.env.AGENTMUX_TEST_A2A_SETTLEMENT_MUTATION || !id.endsWith('/packages/core/src/agent-global-message-queue.ts')) return
    const filter = '        AND message_id NOT IN (SELECT message_id FROM a2a_settled_references)\n        AND message_sequence>'
    if (source.split(filter).length !== 2) throw new Error('The automatic reference selection anchor must be unique.')
    return { code: source.replace(filter, '        AND message_sequence>'), map: null }
  },
}], test: { ...original.test,
  include: ['apps/host/test/a2a-goal-notifications.test.ts'], passWithNoTests: false,
} })
