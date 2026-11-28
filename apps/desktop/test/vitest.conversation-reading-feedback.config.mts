import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import base from './vitest.conversation-unified-consumers.config.mts'

const view = resolve(import.meta.dirname, '../src/renderer/src/components/ActivityView.tsx')
const reading = resolve(import.meta.dirname, '../../../packages/client-ui/src/components/ConversationView.tsx')
const changes = {
  'wheel-captures-current-tail': [
    'if (delta < 0 || delta > 0 && !followingCurrent()) anchorRef.current = captureReadingAnchor(el, event.target)',
    'anchorRef.current = captureReadingAnchor(el, event.target)'
  ],
  'scroll-keeps-obsolete-anchor': [
    'anchorRef.current = followingCurrent() ? null : captureReadingAnchor(el)',
    'anchorRef.current = captureReadingAnchor(el)'
  ],
  'synchronous-reactivation': [
    'if (awaitingLayout) return',
    'if (false && awaitingLayout) return'
  ],
  'reopen-overwrites-user-position': [
    "if (placement?.phase !== 'awaiting-layout' || placement.feed !== viewport) return",
    'if (true) return'
  ],
  'unrelated-read-displaces-content': [
    'pendingReadSource !== undefined && submissionReadSources.has(pendingReadSource) ? pendingReadSource : undefined',
    'pendingReadSource'
  ]
} as const
export default defineConfig({ ...base, cacheDir: '.cache/conversation-reading-feedback', plugins: [...base.plugins ?? [], {
  name: 'reading-feedback-regression', enforce: 'pre', transform(source, id) {
    const file = id.split('?')[0]
    const mutation = process.env.AGENTMUX_READING_INTENT_MUTATION as keyof typeof changes | undefined
    if (mutation) {
      if (file !== (mutation === 'unrelated-read-displaces-content' ? reading : view)) return
      const edit = changes[mutation]
      if (!edit || source.split(edit[0]).length !== 2) throw Error('Expected one reading intent change')
      return source.replace(edit[0], edit[1])
    }
    if (file !== view) return
    if (process.env.AGENTMUX_DUPLICATE_READING_RECOVERY !== '1') return
    const guard = 'const needsReturnToLatest = !emptyInterruption && ('
    if (source.split(guard).length !== 2) throw Error('Expected one reading recovery guard')
    return source.replace(guard, 'const needsReturnToLatest = (')
  }
}], test: { ...base.test, include: ['apps/desktop/test/conversation-read-failure-presentation.test.tsx', 'apps/desktop/test/focus-conversation-reading.test.tsx'],
  passWithNoTests: false, fileParallelism: false } })
