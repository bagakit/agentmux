import base from './vitest.conversation-unified-consumers.config.mts'
import { defineConfig } from 'vitest/config'
import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { relative, resolve } from 'node:path'
const root = resolve(import.meta.dirname, '../../..')
const owner = 'apps/desktop/src/renderer/src/lib/session-conversation-window.ts'
export default defineConfig({ ...base, cacheDir: '.cache/conversation-coverage-batch', plugins: [...base.plugins ?? [], {
  name: 'original-coverage-batch', enforce: 'pre', transform(source, id) {
    const path = relative(root, id.split('?')[0]!)
    const ahead = 'packages/client-ui/src/lib/use-conversation-read-ahead.ts'
    const anchor = 'packages/client-ui/src/lib/conversation-reading-anchor.ts'
    if (![owner, ahead, anchor, 'packages/core/src/client.ts', 'packages/client-ui/src/lib/use-conversation-view.ts',
      'apps/desktop/src/renderer/src/components/ActivityView.tsx', 'apps/desktop/src/renderer/src/components/ConversationReadingRuler.tsx'].includes(path)) return
    const mutation = process.env.AGENTMUX_COVERAGE_BATCH_MUTATION
    const edits: Record<string, [string, string]> = {
      'queue-optional-earlier': ['if (providerBusy && deferIfBusy) throw new ConversationBackfillDeferred()', ''],
      'lose-adopted-earlier': ['if (attempt.background) { readOptions.onDeferred?.(); return }', 'return'],
      'ignore-flat-reserve': ['reserve.distance <= previous.distance + 1 &&\n        reserve.extent <= previous.extent + 1', 'false'],
      'ignore-folded-coverage-time': ['for (const row of snapshot?.outline ?? [])', 'for (const row of [])'],
      'hide-range-without-ruler': ['{readingActive && hasAcceptedFrame && hasConversationContent && !conversationReading?.range', '{false'],
      'count-process-completion-as-coverage': ['include(row.group.startedAt)', 'include(row.group.startedAt); include(row.group.updatedAt)'],
      'trim-prefetch-window': ['const preserveCurrent = !allowWindowShift', 'const preserveCurrent = false'],
      'trim-newer-prefetch': ['const preserveCurrent = !allowWindowShift', "const preserveCurrent = direction === 'earlier' && !allowWindowShift"],
      'before-coverage-paint': ['frame = owner.requestAnimationFrame(() => {\n        const current = view.inspect()',
        'frame = ((advance: () => void) => { advance(); return 0 })(() => {\n        const current = view.inspect()'],
      'ignore-direction-priority': ['attempt.background = false', 'void attempt.background'],
      'block-direction-reversal': ["if (attempt.operation !== (direction === 'older' ? 'newer' : 'older')) return null", 'return null'],
      'preempt-on-opening-ready': ['else if (observation.code === CONVERSATION_SOURCE_OPENING_READY)', 'else if (false)'],
      'ignore-batched-settlement': ['view.loading, view.settledReads, view.held', 'view.loading, view.held'],
      'skip-reopened-epoch': ['? reopenedEpochCursor(originalFrame, result.snapshot) : undefined', '? undefined : undefined'],
      'skip-exact-view-recovery': ["recovery = 'replay'; sourceCursor = undefined", 'throw error'],
      'ignore-coverage-direction': ['readingWindow.cancelCoverage()', 'void 0'],
      'stop-on-coverage-budget': ["receipt = await view.readDirection('older', original, progress)", 'return null'],
      'rely-on-rendered-coverage-budget': ["if (allowWindowShift && direction === 'earlier' && receipt?.snapshot === original &&", "if (coverageLoading && allowWindowShift && direction === 'earlier' && receipt?.snapshot === original &&"],
      'discard-demand-before-paint': ['if (!read) return', 'if (!read) { demand.current = null; return }'],
      'linear-anchor-scan': ['if (visibleShells) {', 'if (false && visibleShells) {'],
      'unbounded-batch': ['if (needsTime) demand.remaining--', 'void 0'],
      'repaint-refill': ['const coverageDemand = useRef<CoverageDemand>({ key, duration: coverageDuration, remaining: 2, openingContext: 0 })', 'const coverageDemand: {current: CoverageDemand} = { current: { key, duration: coverageDuration, remaining: 2, openingContext: 0 } }'],
      'skip-opening-context': ['openingFitsViewport?.() ? openingContextPageLimit : 0', '0'],
      'unbounded-opening-context': ['if (demand.openingContext) demand.openingContext--', 'void 0'],
      'ignore-source-share': ['Math.max(1, sources)', '1'],
      'ignore-shrink': ['coverageDuration < previous.duration ? 0', 'coverageDuration < previous.duration ? previous.remaining'],
      'tiny-frozen-packets': ['...(cursor ? { cursor, limit } : {})', '...(cursor ? { cursor } : {})'],
      'ignore-request-limit': ["limit === undefined ? {} : { limit }", '{}'],
      'return-latest-through-source': ['const retainedLatest = latestOfAcceptedSource && latest ? prior?.window.navigation.latest : undefined', 'const retainedLatest = undefined'],
      'three-page-read-ahead': ['remaining: Math.ceil(CONVERSATION_MAX_WINDOW_RECORDS / 100)', 'remaining: 3'],
      'ignore-readable-reserve': ['!next.force && (!reserve || reserve.distance > reserve.target)', 'false'],
      'block-full-window': ['!view.hasMore) return false', '!view.hasMore || remainingReadLimit(view.snapshot) <= 0) return false'],
      'native-only-demand': ["const edge = direction < 0 ? 'earlier' : 'newer'", "if (anchorRef.current?.kind === 'segment') return; const edge = direction < 0 ? 'earlier' : 'newer'"],
      'shift-with-both-edges-visible': ["readingEdgeDistance(edge === 'earlier' ? 'newer' : 'earlier', el) > 1", 'true'],
      'ignore-physical-scroll-end': ["edge === 'newer' && el.scrollTop > 1 && el.scrollHeight - el.clientHeight - el.scrollTop - delta <= 1", 'false'],
      'ignore-first-edge': ['const atEdge = readingEdgeDistance(edge, el, delta) <= 1', 'const atEdge = full && readingEdgeDistance(edge, el) <= 1'],
      'ignore-opposite-demand': ['if (demand.current?.direction === direction) return', 'if (demand.current) return'],
      'retain-hidden-demand': [' || !input.active || demand.current &&', ' || demand.current &&']
    }
    if (mutation && !edits[mutation]) throw new Error('Unknown coverage batch mutation')
    let code = source
    const edit = mutation ? edits[mutation] : undefined
    const target = mutation === 'queue-optional-earlier' ? 'packages/core/src/client.ts'
      : mutation === 'lose-adopted-earlier' ? 'packages/client-ui/src/lib/use-conversation-view.ts'
      : mutation === 'linear-anchor-scan' ? anchor : ['three-page-read-ahead', 'ignore-flat-reserve', 'ignore-readable-reserve', 'ignore-opposite-demand', 'retain-hidden-demand', 'discard-demand-before-paint'].includes(mutation ?? '') ? ahead
      : ['hide-range-without-ruler', 'native-only-demand', 'ignore-coverage-direction', 'shift-with-both-edges-visible', 'ignore-physical-scroll-end', 'ignore-first-edge'].includes(mutation ?? '') ? 'apps/desktop/src/renderer/src/components/ActivityView.tsx'
      : ['ignore-request-limit', 'return-latest-through-source', 'tiny-frozen-packets', 'ignore-direction-priority', 'block-direction-reversal', 'preempt-on-opening-ready', 'skip-reopened-epoch', 'skip-exact-view-recovery'].includes(mutation ?? '') ? 'packages/client-ui/src/lib/use-conversation-view.ts' : owner
    if (edit && path === target) {
      if (source.split(edit[0]).length !== 2) throw new Error('Coverage batch mutation must match exactly once')
      code = source.replace(edit[0], edit[1])
    }
    const hash = (value: string) => createHash('sha256').update(value).digest('hex')
    if (process.env.AGENTMUX_COVERAGE_BATCH_LOADED) appendFileSync(process.env.AGENTMUX_COVERAGE_BATCH_LOADED,
      JSON.stringify({ path, originalSHA256: hash(source), sha256: hash(code), mutation: source === code ? null : mutation }) + '\n')
    return code === source ? undefined : { code, map: null }
  }
}], test: { ...base.test, include: ['apps/desktop/test/conversation-coverage-batch.test.tsx'], passWithNoTests: false, fileParallelism: false, testTimeout: 20000 } })
