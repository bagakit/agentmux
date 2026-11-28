import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { relative, resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import { conversationSourceAliases } from '../../../vitest.config'

const root = resolve(import.meta.dirname, '../../..')
const provider = 'packages/providers/src/codex/saved-history.ts'
const core = 'packages/core/src/native-input-adoption.ts'
const mutations: Record<string, [string, string, string]> = {
  'omit-peer-observation': [core, '!human && !trigger && !peer && !notification', '!human && !trigger && !notification'],
  'allow-edited-peer': [core, "key.kind === 'message' && defaultInput && frozenContent &&", "key.kind === 'message' && defaultInput &&"],
  'omit-typed-notice': [core, '(!notification || native.userMessageRecordId !== undefined)', '!notification'],
  'use-typed-user-for-notice': ['packages/conversation/src/conversation-stream.ts', 'if (notice) {', 'if (false && notice) {'],
  'lose-typed-notice-origin': ['packages/conversation/src/conversation-stream.ts', 'const noticeOrigin = input.noticeOrigins?.get(primary.id)',
    'const noticeOrigin = group.length === 1 ? input.noticeOrigins?.get(primary.id) : undefined'],
  'omit-joined-trigger': ['packages/core/src/conversation.ts', 'original.item.conversation?.adoptedInput?.trigger : original.item.declaredTrigger', 'undefined : original.item.declaredTrigger'],
  'discard-saved-pair': [provider, 'if (original) return { source:', 'if (false) return { source:'],
  'trust-nonuser-provenance': [provider, "object(object(provenance[0]).provenance).type !== 'user' ||", ''],
  'trust-address-without-nonce': [core, 'plan.clientCorrelation !== native.clientCorrelation ||', ''],
  'adopt-edited-user-input': [core, 'intent.message.a2aNotificationId === undefined && frozenContent &&',
    'intent.message.a2aNotificationId === undefined &&'],
  'inherit-ambient-test-journal': ['packages/core/test/codex-legacy-user-adoption.test.ts',
    "vi.stubEnv('AGENTMUX_MESSAGE_QUEUE_PATH', undefined)", 'undefined'],
  'drop-original-receipt': ['packages/core/src/session-inputs.ts', 'admittedRecords.add(conversationRecordId(target))', 'admittedRecords.add(id)']
}
const mutation = process.env.AGENTMUX_LEGACY_USER_MUTATION
const change = mutation ? mutations[mutation] : undefined
if (mutation && !change) throw new Error('Unknown legacy user-input mutation')
const observed = new Set([...Object.values(mutations).map(entry => entry[0]),
  'packages/core/src/conversation-provenance.ts', 'packages/conversation/src/conversation-stream.ts'])

export default defineConfig({ root, resolve: { alias: { ...conversationSourceAliases,
  '@agentmux/providers/codex/saved-history': resolve(root, provider) } },
  plugins: [{ name: 'legacy-user-input-production-source', enforce: 'pre', transform(original, id) {
    const path = relative(root, id.split('?')[0]!)
    if (!observed.has(path)) return
    let code = original
    if (change?.[0] === path) {
      if (code.split(change[1]).length !== 2) throw new Error('Expected one production mutation anchor for ' + mutation)
      code = code.replace(change[1], change[2])
    }
    const sha = (value: string) => createHash('sha256').update(value).digest('hex')
    if (process.env.AGENTMUX_LEGACY_USER_LOADED) appendFileSync(process.env.AGENTMUX_LEGACY_USER_LOADED,
      JSON.stringify({ path, originalSHA256: sha(original), sha256: sha(code), ...(original !== code ? { mutation } : {}) }) + '\n')
    if (code !== original) return { code, map: null }
  } }],
  test: { globalSetup: [], passWithNoTests: false, fileParallelism: false, maxWorkers: 1, testTimeout: 45000,
    include: ['packages/core/test/codex-legacy-user-adoption.test.ts', 'packages/core/test/codex-legacy-notice-reading.test.ts',
      'packages/core/test/codex-legacy-a2a-reading.test.ts'] }
})
