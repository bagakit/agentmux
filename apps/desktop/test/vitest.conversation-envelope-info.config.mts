import { appendFileSync } from 'node:fs'
import { defineConfig } from 'vitest/config'
import base from '../../../packages/client-ui/test/conversation-message.config.mts'

const variants = {
  'inline-info': ['floating={Boolean(envelopeDetails) || ', 'floating={!envelopeDetails && '],
  'declare-author': ["Boolean(envelopeDetails && recordedSpeaker?.role === 'unknown')", 'false']
} as const
const variant = process.env.AGENTMUX_ENVELOPE_PROBE as keyof typeof variants | undefined
if (variant && !variants[variant]) throw new Error('Unknown envelope probe')

export default defineConfig({ ...base, cacheDir: '.cache/conversation-envelope-info',
  plugins: [...base.plugins ?? [], { name: 'envelope-info-source-proof', enforce: 'pre', transform(code, id) {
    if (!variant || !id.endsWith('/components/ConversationMessage.tsx')) return
    const [needle, replacement] = variants[variant]
    if (code.split(needle).length !== 2) throw new Error('Expected a unique envelope probe target')
    if (process.env.AGENTMUX_ENVELOPE_PROBE_HITS) appendFileSync(process.env.AGENTMUX_ENVELOPE_PROBE_HITS, variant + '\n')
    return { code: code.replace(needle, replacement), map: null }
  } }], test: { ...base.test, passWithNoTests: false, testTimeout: 30000, include: [
    'apps/desktop/test/conversation-message-wrapper.integration.test.tsx','packages/client-ui/test/conversation-direct-message.test.tsx',
    'packages/client-ui/test/conversation-leading-context.test.tsx', 'packages/client-ui/test/a2a-reference-reading.test.tsx'
  ] } })
