import { appendFileSync } from 'node:fs'
import { defineConfig } from 'vitest/config'
import base from './conversation-message.config.mts'

const mutations = {
  'lose-event-receipt': ['ConversationMessage.tsx', 'receipt={bubbleSubmissions}', 'receipt={null}'],
  'split-schedule-glyph': ['conversation-records.ts', "heartbeat: { title: 'Mote 心跳', icon: 'object.schedule' }", "heartbeat: { title: 'Mote 心跳', icon: 'object.heartbeat' }"],
  'expose-quote-wire': ['ConversationMessage.tsx', 'text={quote?.note ?? sessionHistoryTextForReading(part)}', 'text={sessionHistoryTextForReading(part)}'],
  'ignore-quote-bubble': ['ConversationDeclarations.tsx', "'[data-message-id], [data-conversation-event-kind]'", "'[data-conversation-event-kind]'"],
  'hide-short-content': ['ConversationMessageCard.tsx', '</div> : renderBody()}', '</div> : null}'],
  'omit-disclosure': ['ConversationMessageCard.tsx', '{fold ? <button', '{false && fold ? <button'],
  'invent-trigger': ['conversation-records.ts', "return !speaker || speaker.role === 'unknown' ? trigger : undefined", 'return trigger']
} as const
const variant = process.env.AGENTMUX_EVENT_READING_MUTATION as keyof typeof mutations | undefined
if (variant && !mutations[variant]) throw new Error('Unknown event reading mutation')
const relatedReaders = process.env.AGENTMUX_EVENT_RELATED_READERS === '1'
const primaryFiles = [
  'packages/client-ui/test/conversation-event-reading.test.tsx', 'packages/client-ui/test/conversation-message-card.test.tsx',
  'packages/client-ui/test/amux-protocol-cards.test.tsx', 'apps/desktop/test/conversation-system-message.test.tsx',
  'apps/desktop/test/conversation-system-context.integration.test.tsx', 'apps/desktop/test/conversation-system-lines.test.tsx'
]
const relatedFiles = ['apps/desktop/test/focus-provider-system-message.test.tsx', 'packages/client-ui/test/mote-message-presentation.test.tsx',
  'apps/desktop/test/device-operation-conversation.integration.test.tsx']

export default defineConfig({ ...base, cacheDir: '.cache/conversation-event-reading', plugins: [...base.plugins ?? [], {
  name: 'event-reading-source-proof', enforce: 'pre', transform(code, id) {
    if (!variant) return
    const [file, original, replacement] = mutations[variant]
    if (!id.startsWith(process.cwd() + '/packages/client-ui/src/') || !id.endsWith('/' + file)) return
    if (code.split(original).length !== 2) throw new Error('Expected one original event reading decision')
    if (process.env.AGENTMUX_EVENT_READING_HITS) appendFileSync(process.env.AGENTMUX_EVENT_READING_HITS, variant + '\n')
    return { code: code.replace(original, replacement), map: null }
  }
}], test: { ...base.test, passWithNoTests: false, testTimeout: 30000, hookTimeout: 30000, include: relatedReaders ? relatedFiles : primaryFiles,
  ...(relatedReaders ? { testNamePattern: /Focus reads and copies complete short system|Focus keeps an unknown resource Host|keeps only typed system records concise|keeps an original system-only captured window/ } : {})
} })
