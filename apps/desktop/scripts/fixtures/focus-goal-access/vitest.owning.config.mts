import { defineConfig } from 'vitest/config'
import { resolve, relative } from 'node:path'
import { appendFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import shared from '../workbench-identity/vitest.owning.config.mts'

const root = resolve(import.meta.dirname, '../../../../..')
const mutations = {
  goalDoneHistory: ['apps/desktop/src/renderer/src/components/FocusGoalLinks.tsx', 'return conclusion.closed ?', "return status === 'done' || status === 'cancelled' ?"],
  goalIgnoreEvidence: ['apps/desktop/src/renderer/src/lib/focus-goal-links.ts', 'goalConclusion(goal)', 'goalConclusion({ status: goal.status })'],
  goalTicketCloseout: ['apps/desktop/src/renderer/src/lib/focus-goal-links.ts', 'goalWorkEnded(goal.status)', 'goalConclusion(goal).closed'],
  ticketUnit: ['apps/desktop/src/renderer/src/components/FocusGoalLinks.tsx', '<TicketIcon size={13} />', '<GoalIcon size={13} />'],
  ticketPartial: ['apps/desktop/src/renderer/src/components/FocusGoalLinks.tsx', "ticketsIncomplete ? '+' : ''", "''"],
  scanChoice: ['apps/desktop/src/renderer/src/store.ts', "mainSurface === 'workbench' && state.activeWorkspaceId", "mainSurface !== 'survey' && mainSurface !== 'recall' && state.activeWorkspaceId"],
  goalHost: ['apps/desktop/src/renderer/src/lib/focus-goal-links.ts', 'exact = qualified.rows.get(demandRelationKey(subject.hostId, subject.agentSessionId))', "exact = qualified.rows.get(demandRelationKey('local', subject.agentSessionId))"],
  goalConsumer: ['apps/desktop/src/renderer/src/components/GlobalFocusSurface.tsx', 'goalLinks={goalLinks.get(focusGoalCardKey(context.hostId, context.id))}', 'goalLinks={undefined}'],
  goalCardHost: ['apps/desktop/src/renderer/src/lib/focus-goal-links.ts', 'JSON.stringify([hostId, presentationId])', 'presentationId'],
  goalUnknown: ['apps/desktop/src/renderer/src/components/FocusGoalLinks.tsx', '!links.confirmedCount ? <span className="focus-goal__unknown"', 'false ? <span className="focus-goal__unknown"'],
  goalRoles: ['apps/desktop/src/renderer/src/lib/focus-goal-links.ts', 'held ? { ...held, unconfirmedRoles: roles }', 'held ? held'],
  goalCount: ['apps/desktop/src/renderer/src/lib/focus-goal-links.ts', 'confirmedCount: confirmed.length', 'confirmedCount: confirmed.reduce((count, goal) => count + goal.roles.length, 0)'],
  goalIncremental: ['apps/desktop/src/renderer/src/lib/focus-goal-links.ts', 'if (old?.goal === goal) continue', 'if (false) continue'],
  goalFeedback: ['apps/desktop/src/renderer/src/lib/use-goal-navigation.ts', "result.operation !== 'focus' || result.navigation.state === 'rejected' || result.navigation.state === 'unconfirmed'", "result.operation !== 'focus'"],
  goalPartial: ['apps/desktop/src/renderer/src/lib/use-goal-navigation.ts', "result.operation !== 'focus' || result.navigation.state === 'rejected'", "result.operation !== 'focus' || result.partial || result.navigation.state === 'rejected'"],
  ticketAttempt: ['apps/desktop/src/renderer/src/lib/focus-goal-links.ts', 'const executor = attempt?.planNodeId === node.id\n      ? { hostId: delegationWorkerHostId(attempt), agentSessionId: attempt.workerAgentSessionId }\n      : node.executor', 'const executor = node.executor'],
  messageScope: ['apps/desktop/src/renderer/src/lib/use-collaboration-reading.ts', 'subject.agentSessionId === event.senderSessionId || subject.agentSessionId === event.recipientSessionId', 'event.senderSessionId || event.recipientSessionId'],
  residency: ['apps/desktop/src/renderer/src/App.tsx', "mainSurface === 'agents' || focusVisited ? <GlobalFocusSurface", "mainSurface === 'agents' ? <GlobalFocusSurface"],
  dormantProjection: ['apps/desktop/src/renderer/src/components/GlobalFocusSurface.tsx', 'contextSelector(state, visible)', 'contextSelector(state, true)'],
  resourceConsumer: ['apps/desktop/src/renderer/src/components/FocusHistorySearch.tsx', '<ConversationMessage active={active}', '<ConversationMessage active={true}'],
  embeddedImage: ['packages/client-ui/src/components/AgentMarkdown.tsx', '<ConversationImage active={context.visible}', '<ConversationImage active={true}'],
  legend: ['apps/desktop/src/renderer/src/components/RecentFocusTimeline.tsx', '<FocusTimelineLegend active={documentVisible}', '<FocusTimelineLegend active={true}'],
  heightDrag: ['apps/desktop/src/renderer/src/components/RecentFocusTimeline.tsx', 'return () => { cancel(); window.removeEventListener', 'return () => { window.removeEventListener'],
  stopIntent: ['apps/desktop/src/renderer/src/components/SessionStop.tsx', 'if (!active) setRequest(null)', 'if (false) setRequest(null)'],
  observation: ['apps/desktop/src/renderer/src/components/RecentFocusTimeline.tsx', 'if (!documentVisible) { setObservation(null); setWorkObservation(null);', 'if (!documentVisible) {'],
  selection: ['apps/desktop/src/renderer/src/store.ts', '  setSelectedDemand(id) {\n    set({ selectedDemandId: id })', `  setSelectedDemand(id) {
    const state = get(), demand = id ? state.demands[id] : undefined
    const candidate = demand && workbenchSelectionCatalog(state).locations.find(location => {
      const surface = state.tabs[location.tabId]?.regions[location.regionId]
      return surface && isSessionSurface(surface) && demand.sessionIds.includes(surface.sessionId)
    })
    if (candidate) get().selectMainRegion(candidate, state.workbenchSpaceSelection)
    set({ selectedDemandId: id })`],
  reentry: ['apps/desktop/src/renderer/src/store.ts', '    set({ mainSurface, workbenchNavigationInputPolicy: null, regionCaretFocus: null,', `    const surface = choice?.tabId && choice.regionId ? state.tabs[choice.tabId]?.regions[choice.regionId] : undefined
    const linked = surface && isSessionSurface(surface) ? Object.values(state.demands).filter(demand => demand.sessionIds.includes(surface.sessionId)) : []
    if (mainSurface === 'board' && linked.length === 1) set({ selectedDemandId: linked[0]!.id })
    set({ mainSurface, workbenchNavigationInputPolicy: null, regionCaretFocus: null,`]
} as const
export default defineConfig({ ...shared, cacheDir: resolve(root, '.tmp/focus-goal-access/vitest-cache'),
  plugins: [...shared.plugins ?? [], { name: 'original-focus-goal-consumer', enforce: 'pre', transform(code, id) {
    const path = relative(root, id.split('?')[0]!)
    if (!path.startsWith('apps/desktop/src/') && !path.startsWith('packages/core/src/') && !path.startsWith('packages/client-ui/src/') && !['packages/demand/src/relations.ts', 'packages/demand/src/goals.ts', 'apps/desktop/test/focus-surface-residency.test.tsx', 'packages/client-ui/test/conversation-reading-activity.test.tsx', 'apps/desktop/test/focus-goal-relations.test.tsx'].includes(path)) return
    const mutation = process.env.AGENTMUX_GOAL_MUTATION as keyof typeof mutations | undefined
    let served = code
    if (mutation && mutations[mutation]?.[0] === path) {
      const [, needle, replacement] = mutations[mutation]
      if (code.split(needle).length !== 2) throw new Error('Mutation must match the actual original consumer exactly once: ' + mutation)
      served = code.replace(needle, replacement)
    }
    if (process.env.AGENTMUX_GOAL_LOADED) appendFileSync(process.env.AGENTMUX_GOAL_LOADED, JSON.stringify({ path,
      sourceSha256: createHash('sha256').update(code).digest('hex'), servedSha256: createHash('sha256').update(served).digest('hex'), mutated: served !== code }) + '\n')
    return served !== code ? { code: served, map: null } : undefined
  } }],
  test: { ...shared.test, include: ['apps/desktop/test/desktop-focus-navigation.test.tsx', 'apps/desktop/test/focus-surface-residency.test.tsx', 'packages/client-ui/test/conversation-reading-activity.test.tsx', 'apps/desktop/test/focus-goal-relations.test.tsx', 'apps/desktop/test/focus-card-message-connections.test.tsx'], passWithNoTests: false }
})
