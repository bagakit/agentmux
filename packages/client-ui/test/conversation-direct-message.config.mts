import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { relative } from 'node:path'
import { defineConfig } from 'vitest/config'
import base from './conversation-message.config.mts'

const mutations = {
  'ignore-direct-journal-owner': ['ConversationDirectReceipt.tsx', 'envelope.senderSessionId === direct.senderSessionId &&', ''],
  'use-inbox-as-direct-receipt': ['ConversationDirectReceipt.tsx', 'original.deliveryMode === undefined', 'true'],
  'omit-delivery': ['ConversationMessage.tsx', 'directMessage && recordedSpeaker?.role', 'false && directMessage && recordedSpeaker?.role'],
  'ignore-message-id': ['ConversationMessage.tsx', 'prefix.declaredMessageId === directMessage.messageId && ', '']
} as const
const variant = process.env.AGENTMUX_DIRECT_MESSAGE_MUTATION as keyof typeof mutations | undefined
if (variant && !mutations[variant]) throw new Error('Unknown direct message mutation')
export default defineConfig({ ...base, cacheDir: '.cache/conversation-direct-message', plugins: [...base.plugins ?? [], {
  name: 'direct-message-proof', enforce: 'pre', transform(code, id) {
    const evidence = process.env.AGENTMUX_DIRECT_MESSAGE_LOADED
    if (evidence && /\/(ConversationMessage|ConversationDirectReceipt|ConversationReceiptMark|conversation-records)\.tsx?$/.test(id)) {
      const path = relative(process.cwd(), id), sha256 = createHash('sha256').update(code).digest('hex')
      appendFileSync(evidence, JSON.stringify({ path, sha256 }) + '\n')
    }
    if (!variant) return
    const [target, original, replacement] = mutations[variant]
    if (!id.endsWith('/components/' + target)) return
    if (code.split(original).length !== 2) throw new Error('Expected one direct message attribution decision')
    if (process.env.AGENTMUX_DIRECT_MESSAGE_HITS) appendFileSync(process.env.AGENTMUX_DIRECT_MESSAGE_HITS, variant + '\n')
    const mutated = code.replace(original, replacement)
    if (evidence) appendFileSync(evidence, JSON.stringify({ path: relative(process.cwd(), id), mutation: variant,
      sha256: createHash('sha256').update(mutated).digest('hex') }) + '\n')
    return { code: mutated, map: null }
  }
}], test: { ...base.test, passWithNoTests: false, include: ['packages/client-ui/test/conversation-direct-message.test.tsx', 'packages/client-ui/test/a2a-reference-reading.test.tsx'] } })
