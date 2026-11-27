import { appendFileSync } from 'node:fs'
import { defineConfig } from 'vitest/config'
import base from '../../../packages/client-ui/test/conversation-message.config.mts'

export default defineConfig({ ...base, cacheDir: '.cache/conversation-card-declarations',
  plugins: [...base.plugins!, { name: 'conversation-declarations-source-proof', enforce: 'pre', transform(code, id) {
    if (!process.env.AGENTMUX_CARD_DECLARATIONS_MUTATION || !id.endsWith('/components/ConversationMessage.tsx')) return
    const needle = '{headerDeclarations ? <ConversationDeclarations contexts={headerDeclarations} /> : null}'
    if (code.split(needle).length !== 2) throw new Error('Expected one declaration action in the product card')
    if (process.env.AGENTMUX_CARD_DECLARATIONS_HITS) appendFileSync(process.env.AGENTMUX_CARD_DECLARATIONS_HITS, 'hide-declarations\n')
    return { code: code.replace(needle, '{null}'), map: null }
  } }],
  test: { ...base.test, passWithNoTests: false, include: [
    'packages/client-ui/test/conversation-leading-context.test.tsx',
    'apps/desktop/test/conversation-leading-amux-context.integration.test.tsx',
    'apps/desktop/test/conversation-declared-context-spacing.integration.test.tsx',
    'apps/desktop/test/conversation-native-open-writer.integration.test.tsx'
  ] }
})
