import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { defineConfig } from 'vitest/config'
import base from './vitest.conversation-unified-consumers.config.mts'

const mutation = process.env.AGENTMUX_CONVERSATION_DIRECTION_MUTATION
const navigation = '/renderer/src/lib/session-conversation-window.ts'
const reader = '/client-ui/src/lib/use-conversation-view.ts'
const activity = '/renderer/src/components/ActivityView.tsx'
const regression = {
  'global-error': [navigation, 'reading?.enabled && !view.held && window?.navigation', 'reading?.enabled && !view.held && !view.error && window?.navigation'],
  'block-prior-reading': [navigation, 'reading?.enabled && !view.held && window?.navigation', 'reading?.enabled && !view.held && !bindingChanged && window?.navigation'],
  'retry-stalled-direction': [navigation, '(stalled?.id !== window.id || stalled?.revision !== window.revision)', 'true'],
  'settle-foreign-read': [reader, 'return current.inFlight === initiated ? settle() : null', 'return settle()'],
  'wait-for-input-projection': [navigation, "{ inputProjection: 'committed' as const }", '{}'],
  'publish-navigation-progress': [reader, 'let releaseProgress = readOptions.progress?.(sourceRead)', 'let releaseProgress: (() => void) | undefined'],
  'isolate-source-progress': [activity, 'if (sourceRead && submissionReadSources.has(conversationReadSourceKey(sourceRead))) return', 'void sourceRead'],
  'measure-initial-shell': [activity, 'else if (hasAcceptedFrame || moteConversation) pinToBottom()', 'else pinToBottom()']
} as const
if (mutation) assert.ok(Object.hasOwn(regression, mutation), 'Known conversation direction regression')
export default defineConfig({ ...base,
  plugins: [...base.plugins ?? [], {
    name: 'global-conversation-error-regression', enforce: 'pre' as const,
    transform(source: string, id: string) {
      const file = id.split('?')[0]!
      if (!file.endsWith(navigation) && !file.endsWith(reader) && !file.endsWith(activity)) return
      let loaded = source
      if (mutation) {
        const [owner, current, previous] = regression[mutation as keyof typeof regression]
        if (file.endsWith(owner)) {
          assert.equal(source.split(current).length, 2, 'Original directional eligibility owner must load once')
          loaded = source.replace(current, previous)
        }
      }
      if (process.env.AGENTMUX_CONVERSATION_DIRECTION_LOADED) {
        const sha = (code: string) => createHash('sha256').update(code).digest('hex')
        appendFileSync(process.env.AGENTMUX_CONVERSATION_DIRECTION_LOADED, JSON.stringify({ id, original: sha(source), loaded: sha(loaded), mutation: loaded === source ? null : mutation }) + '\n')
      }
      return loaded === source ? undefined : loaded
    }
  }],
  test: { ...base.test, include: ['apps/desktop/test/conversation-reading-state.integration.test.tsx'],
    testNamePattern: /actual initial shell|Activity latest displays|Activity wheel|direction without a cursor|direction superseded by Current|Earlier failure|complete Earlier response|pointer-targeted actual Earlier|new original reading generation|non-destructive Earlier/,
    passWithNoTests: false }
})
