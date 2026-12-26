import base from './vitest.mote-context.config.mts'
import { defineConfig } from 'vitest/config'
import ts from 'typescript'
import assert from 'node:assert/strict'

const observed = new Map([
  ['focus-work-history.ts', ['clipFocusWorkInterval']],
  ['FocusTrackMessages.tsx', ['prepareMarker']],
  ['GlobalFocusSurface.tsx', ['GlobalFocusSurface']],
  ['RecentFocusTimeline.tsx', ['RecentFocusTimeline', 'FocusTimeTrack', 'TrackSurface', 'FocusTrackIdentity']],
  ['FocusContextCardBody.tsx', ['FocusContextCardBody']],
  ['focus-context.ts', ['FocusProjectionSubject']],
  ['use-focus-card-order.ts', ['FocusCardRankAssignment']],
  ['focus-project-lanes.ts', ['deriveFocusProjectLanes']],
  ['focus-agent-creations.ts', ['focusCreationDirectory']],
  ['focus-collection-lanes.ts', ['filterFocusScanLanes']],
  ['focus-history-timeline.ts', ['groupFocusTimeline', 'focusTimelineOrderCandidates']]
])
const mutants = {
  'far-cut-bounds': ['RecentFocusTimeline.tsx', 'window.compression && cuts.length > visibleWork.length', 'false'],
  'renumber-cuts': ['RecentFocusTimeline.tsx', 'hasNow ? (index - visibleWork.length) * 2', 'false ? (index - visibleWork.length) * 2'],
  'layout-parked': ['RecentFocusTimeline.tsx', 'skipped ? [] : visibleWork.map(', 'false ? [] : visibleWork.map('],
  'rebuild-marker': ['FocusTrackMessages.tsx', 'prior && sameMembers(', 'false && prior && sameMembers('],
  'stale-running-boundary': ['RecentFocusTimeline.tsx', 'if (before.hasNow !== after.hasNow) return false', ''],
  'repaint-parked': ['RecentFocusTimeline.tsx', 'if (!before.skipped ||', 'if (true || !before.skipped ||'],
  'stale-scrollport': ['RecentFocusTimeline.tsx', 'if (!rows.size) {', 'if (false) {'],
  'regroup-current-detail': ['RecentFocusTimeline.tsx', 'previous?.grouping === grouping ?', 'false ?'],
  'retain-prior-heartbeat': ['RecentFocusTimeline.tsx', 'localIdentity ? createTrackAgentSelector(sessionId, observedAt) : () => undefined',
    'useMemo(() => localIdentity ? createTrackAgentSelector(sessionId, now) : () => undefined, [localIdentity, sessionId, now])'],
  'whole-track-session': ['RecentFocusTimeline.tsx', 'const next = trackAgentFacts(agent, now)',
    'const next = { ...trackAgentFacts(agent, now), session: { ...agent, latestOutputBytes: 0 } }'],
  'whole-track-timeline': ['RecentFocusTimeline.tsx', 'const timeline = context?.access?.timeline',
    'const localTimeline = useAppStore(state => localIdentity ? focusTimelineForSession(state.timelines[sessionId], canonicalSessionId) : undefined); const timeline = context?.access?.timeline ?? localTimeline'],
  'repeat-track-observation': ['RecentFocusTimeline.tsx', 'if (agent === previous) return facts', ''],
  'whole-record-projection': ['focus-context.ts', 'if (!subjectsChanged) {', 'if (!subjectsChanged && sameNames && sameTimelines) {'],
  'unchanged-card-reranking': ['use-focus-card-order.ts', 'if (!reset && old?.bucket === row.bucket && old.at === at) continue', ''],
  'empty-root-branches': ['focus-agent-creations.ts', 'if (depth || childCount) rows.set(key,', 'rows.set(key,']
} as const
const mutant = process.env.AGENTMUX_FOCUS_TIMELINE_COST_MUTANT as keyof typeof mutants | undefined
if (mutant) assert(Object.hasOwn(mutants, mutant), 'Known Focus cost mutation')

export default defineConfig({ ...base, cacheDir: '.tmp/focus-timeline-cost-vitest', plugins: [...(base.plugins ?? []), {
  name: 'observe-original-focus-timeline-consumers', enforce: 'pre' as const,
  transform(source: string, id: string) {
    if (!id.includes('/apps/desktop/src/renderer/src/')) return
    const file = id.split('/').at(-1)!, names = observed.get(file)
    if (!names) return
    if (mutant && file === mutants[mutant][0]) {
      const [, from, to] = mutants[mutant]
      assert.equal(source.split(from).length, 2, 'Unique actual Focus mutation anchor')
      source = source.replace(from, to)
      process.stderr.write(`MUTATION_APPLIED=${mutant}\n`)
    }
    const ast = ts.createSourceFile(id, source, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    const entries: { at: number; name: string }[] = []
    const atBlock = (node: ts.Block, name: string) => entries.push({ at: node.getStart(ast) + 1, name })
    const visit = (node: ts.Node, inProjection = false) => {
      if ((ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)) && node.name && node.body) {
        if (names.includes(node.name.text)) atBlock(node.body, node.name.text)
        inProjection ||= file === 'focus-context.ts' && node.name.text === 'createFocusProjectionCache'
      }
      if (inProjection && ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'observeAgentSession') {
        // Count every candidate visited, including rejected rows. The projection
        // can enumerate the whole input or just a proven replacement.
        const loop = ts.findAncestor(node, ts.isForOfStatement)
        assert.ok(loop && ts.isBlock(loop.statement), 'Observe the loop that projects each Session')
        atBlock(loop.statement, 'FocusProjectionSubject')
      }
      if (file === 'use-focus-card-order.ts' && ts.isVariableStatement(node) &&
        node.declarationList.declarations.some(declaration => declaration.name.getText(ast) === 'rank')) {
        entries.push({ at: node.getStart(ast), name: 'FocusCardRankAssignment' })
      }
      ts.forEachChild(node, child => visit(child, inProjection))
    }; visit(ast)
    assert.equal(entries.length, names.length, 'Observe the actual production component owners')
    for (const entry of entries.sort((a,b) => b.at-a.at)) source = source.slice(0, entry.at) + `\n;(globalThis as any).__agentmuxFocusTimelineCostRender?.(${JSON.stringify(entry.name)}, arguments[0]);\n` + source.slice(entry.at)
    return source
  }
}], test: { ...base.test, include: ['apps/desktop/test/focus-timeline-cost.test.tsx',
  'apps/desktop/test/focus-card-message-connections.test.tsx',
  'apps/desktop/test/recent-focus-timeline.test.tsx',
  'apps/desktop/test/focus-timeline-current-main.test.tsx',
  'apps/desktop/test/focus-timeline-original-source.test.tsx'], testTimeout: 20000 } })
