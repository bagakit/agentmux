import { appendFileSync } from 'node:fs'
import { defineConfig } from 'vitest/config'
import base from './conversation-message.config.mts'

const mutations = {
  'omit-delivery': ['ConversationMessage.tsx', 'directMessage && recordedSpeaker?.role', 'false && directMessage && recordedSpeaker?.role'],
  'ignore-message-id': ['ConversationMessage.tsx', 'prefix.declaredMessageId === directMessage.messageId && ', '']
} as const
const variant = process.env.AGENTMUX_DIRECT_MESSAGE_MUTATION as keyof typeof mutations | undefined
if (variant && !mutations[variant]) throw new Error('Unknown direct message mutation')
export default defineConfig({ ...base, cacheDir: '.cache/conversation-direct-message', plugins: [...base.plugins ?? [], {
  name: 'direct-message-proof', enforce: 'pre', transform(code, id) {
    if (!variant) return
    const [target, original, replacement] = mutations[variant]
    if (!id.endsWith('/components/' + target)) return
    if (code.split(original).length !== 2) throw new Error('Expected one direct message attribution decision')
    if (process.env.AGENTMUX_DIRECT_MESSAGE_HITS) appendFileSync(process.env.AGENTMUX_DIRECT_MESSAGE_HITS, variant + '\n')
    return { code: code.replace(original, replacement), map: null }
  }
}], test: { ...base.test, passWithNoTests: false, include: ['packages/client-ui/test/conversation-direct-message.test.tsx', 'packages/client-ui/test/a2a-reference-reading.test.tsx'] } })
