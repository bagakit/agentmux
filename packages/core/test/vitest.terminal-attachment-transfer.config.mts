import { defineConfig } from 'vitest/config'
import base from '../../../apps/desktop/test/session-continuity-core.config.mts'

const inlineCheck = 'if (canInlineHostedAttachment(value))'

export default defineConfig({ ...base, resolve: { ...base.resolve, conditions: ['node', 'import', 'default'] },
  ssr: { ...base.ssr, resolve: { conditions: ['node', 'import', 'default'] } }, plugins: [...base.plugins ?? [], {
  name: 'terminal-attachment-transfer-mutation', enforce: 'pre',
  transform(source, id) {
    if (!process.env.AGENTMUX_TERMINAL_ATTACHMENT_UNSPLIT || !id.endsWith('/packages/core/src/hosted-runtime-service.ts')) return
    if (source.split(inlineCheck).length !== 2) throw Error('The attachment inline budget must have one mutation target')
    return source.replace(inlineCheck, 'if (true)')
  }
}], test: { ...base.test, environment: 'node', include: [
  'packages/core/test/terminal-attachment-transfer.test.ts',
  'packages/core/test/client-terminal-read-position.integration.test.ts'
], passWithNoTests: false } })
