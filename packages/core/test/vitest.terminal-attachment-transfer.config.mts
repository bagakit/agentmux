import { defineConfig } from 'vitest/config'
import base from '../../../apps/desktop/scripts/fixtures/conversation-latest-auto/vitest.owning.config.mts'

const originalBudgetFailure = "if (!(error instanceof AgentMuxError) || error.code !== 'RUNTIME_READER_BUDGET_EXCEEDED') throw error"

export default defineConfig({ ...base, resolve: { ...base.resolve, conditions: ['node', 'import', 'default'] },
  ssr: { ...base.ssr, resolve: { conditions: ['node', 'import', 'default'] } }, plugins: [...base.plugins ?? [], {
  name: 'terminal-attachment-transfer-mutation', enforce: 'pre',
  transform(source, id) {
    if (!process.env.AGENTMUX_TERMINAL_ATTACHMENT_UNSPLIT || !id.endsWith('/packages/core/src/hosted-runtime-service.ts')) return
    if (source.split(originalBudgetFailure).length !== 2) throw Error('The original attachment budget failure must have one mutation target')
    return source.replace(originalBudgetFailure, 'throw error')
  }
}], test: { ...base.test, environment: 'node', include: ['packages/core/test/terminal-attachment-transfer.test.ts'], passWithNoTests: false } })
