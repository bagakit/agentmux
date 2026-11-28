import base from './vitest.conversation-unified-consumers.config.mts'
import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { relative, resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

const root = resolve(import.meta.dirname, '../../..'), hook = 'packages/client-ui/src/lib/use-conversation-view.ts'
const reader = 'packages/core/src/conversation-reader.ts'
const session = 'apps/desktop/src/renderer/src/lib/session-conversation-window.ts'
const hosted = 'apps/mobile/src/conversation/use-hosted-conversation.ts'
const status = 'apps/mobile/src/conversation/MobileConversationStatus.tsx'
const edits: Record<string, [owner: string, from: string, to: string]> = {
  'disable-current-reopen': [hook, "if (reopenExpired) void read('reopen', {}, false, { background: true })", "if (false) void read('reopen')"],
  'forget-original-scope': [hook, '!sameConversationReadingScope(originalFrame, complete, true)', 'false'],
  'ignore-return-epoch': [hook, 'originalFrame && !sameConversationReadingScope', "kind === 'reopen' && originalFrame && !sameConversationReadingScope"],
  'reject-unbound-epoch': [hook, 'sameConversationReadingScope(originalFrame, complete, true)', 'sameConversationReadingScope(originalFrame, complete)'],
  'skip-opening-epoch': [hook, 'originalFrame ? reopenedEpochCursor', "kind === 'reopen' && originalFrame ? reopenedEpochCursor"],
  'discard-readable-source': [hook, "if (sourceError && prior && (kind === 'reopen' || kind === 'latest') && wouldLoseReadRecords(prior, complete)) throw sourceError", ''],
  'keep-expired-watch': [hook, 'if (firstViewWatch && firstViewWatch.viewId === prior?.window.id)', 'if (false)'],
  'keep-expired-timer': [hook, '              cancelReconnect()', ''],
  'prepare-before-resume': [hook, '      if (!parked && initialRecord)', '      latest = createLatest()\n      prepareLatestWhileReadingHistory()\n      if (!parked && initialRecord)'],
  'prepare-after-failure': [hook, '          prepareLatestWhileReadingHistory()\n          if (resumeAfterYield)',
    "          if (current.historical && attempt.error && attempt.error.code !== 'AGENT_CONVERSATION_VIEW_EXPIRED') latest ??= createLatest()\n          prepareLatestWhileReadingHistory()\n          if (resumeAfterYield)"],
  'reuse-expired-cursor': [hook, 'const retainedLatest = latestOfAcceptedSource && latest ?', 'const retainedLatest = latestOfAcceptedSource ?'],
  'retry-expired-history': [hook, '            retry = null', ''],
  'keep-obsolete-notice': [hook, "const resolvedNotice = kind === 'latest' ? sourceNotice : null", "const resolvedNotice = null"],
  'pin-explicit-refresh': [hosted, 'view.retry === null ? view.returnToLatest', 'view.snapshot && (readError || view.observationError) ? view.returnToLatest'],
  'rediscover-on-return': [hosted, '? view.returnToLatest : view.refresh', '? view.refresh : view.refresh'],
  'retry-label-controls-current': [status, 'const readLabel = status.readingIssue ?', 'const readLabel = retryReading ?'],
  'skip-release': [reader, 'released: !!view && this.discard(view)', 'released: !!view'],
  'evict-parked': [reader, 'this.views.set(view.id, view); return view',
    'for (const prior of this.views.values()) if (!prior.observers) this.discard(prior); this.views.set(view.id, view); return view']
}
export default defineConfig({ ...base, cacheDir: '.cache/conversation-expired-window',
  plugins: [...base.plugins ?? [], { name: 'expired-window-source-proof', enforce: 'pre', transform(source, id) {
    const path = relative(root, id.split('?')[0]!)
    if (path !== hook && path !== reader && path !== session && path !== hosted && path !== status) return
    const mutation = process.env.AGENTMUX_EXPIRED_WINDOW_MUTATION
    let code = source
    if (mutation) {
      const edit = edits[mutation]
      if (!edit) throw Error('Unknown expired-window mutation: ' + mutation)
      if (path === edit[0]) {
        if (source.split(edit[1]).length !== 2) throw Error('Missing unique expired-window mutation target: ' + mutation)
        code = source.replace(edit[1], edit[2])
      }
    }
    const hash = (value: string) => createHash('sha256').update(value).digest('hex')
    if (process.env.AGENTMUX_EXPIRED_WINDOW_LOADED) appendFileSync(process.env.AGENTMUX_EXPIRED_WINDOW_LOADED,
      JSON.stringify({ path, originalSHA256: hash(source), sha256: hash(code), bytes: Buffer.byteLength(code), ...(source === code ? {} : { mutation }) }) + '\n')
    return source === code ? undefined : { code, map: null }
  } }], test: { ...base.test, include: ['apps/desktop/test/conversation-expired-window.test.tsx'], passWithNoTests: false, fileParallelism: false, testTimeout: 15000 }
})
