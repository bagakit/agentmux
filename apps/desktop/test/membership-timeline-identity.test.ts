import { expect, it } from 'vitest'
import { createWorkspaceLayout } from '@agentmux/layout'
import type { AgentTimelineSnapshot, RuntimeSnapshot, SessionSnapshot } from '../src/shared/contracts'
import { reduceAgentMembershipSnapshot, reduceTimelineSnapshot, type SessionProjectionState } from '../src/renderer/src/lib/session-state'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { fixturePath, fixtureTime } from '../scripts/lib/fixture-values.mjs'

function original() {
  const observedAt = fixtureTime(), alias = 'original-renderer-alias', sid = 'original-canonical-session'
  const session: Extract<SessionSnapshot, { kind: 'agent' }> = {
    id: alias, kind: 'agent', hostId: 'local', workspacePath: fixturePath('membership-project'),
    providerId: 'codex', executorId: 'codex', label: 'Original Agent', createdAt: observedAt,
    updatedAt: observedAt, agentSessionUpdatedAt: observedAt, latestOutputBytes: 0, processState: 'running',
    status: { state: 'running', source: 'run-process', observedAt },
    capabilities: { terminal: true, timeline: 'complete-events', permission: 'observe', providerResume: true, replyCorrelation: 'none' },
    control: { kind: 'agent', hostId: 'local', agentSessionId: sid, run: { runId: 'original-run' } }
  }
  const tab = createWorkbenchTab('original-tab', { kind: 'agent', phase: 'attached', regionId: 'original-region', workspaceId: 'original-project', sessionId: alias })
  const page: AgentTimelineSnapshot = { agentSessionId: sid, revision: 2, items: [{
    id: 'original-item', agentSessionId: sid, kind: 'lifecycle', status: 'complete', source: 'user',
    title: 'Original history', createdAt: observedAt, updatedAt: observedAt
  }] }
  const state: SessionProjectionState = { sessions: [session], timelines: {}, pendingAgentLaunches: {},
    tabs: { [tab.id]: tab }, layouts: { 'original-project': createWorkspaceLayout('original-group', [tab.id]) },
    viewModes: { [alias]: 'activity' } }
  const snapshot: RuntimeSnapshot = { sessions: [session], recoveryCandidates: [] }
  return { alias, sid, session, page, state, snapshot }
}

it('an independent canonical Timeline is stored under the original saved renderer alias', () => {
  const f = original(), membership = reduceAgentMembershipSnapshot(f.state, f.snapshot)
  expect(membership.timelines).toBe(f.state.timelines)
  const next = reduceTimelineSnapshot(membership, f.page, f.alias, f.session.control)
  expect(next.sessions).toEqual([f.session])
  expect(next.sessions[0]).not.toHaveProperty('timelineObservation')
  expect(next.timelines[f.alias]).toEqual(f.page)
  expect(next.timelines[f.sid]).toBeUndefined()
  expect(next.sessions[0]?.control).toBe(f.session.control)
  expect(next.tabs).toBe(f.state.tabs); expect(next.layouts).toBe(f.state.layouts); expect(next.viewModes).toBe(f.state.viewModes)
})

it.each(['original-renderer-alias', 'another-canonical-session'])('keeps original history when Timeline body names the wrong Core identity %s', wrongId => {
  const f = original(), retained = { ...f.page, revision: 1 }
  f.state.timelines[f.alias] = retained
  const next = reduceTimelineSnapshot(f.state, { ...f.page, agentSessionId: wrongId }, f.alias, f.session.control)
  expect(next).toBe(f.state)
  expect(next.timelines[f.alias]).toBe(retained)
})

it('keeps the exact owner when another Host presents the same ID', () => {
  const f = original()
  f.state.timelines[f.alias] = f.page
  const foreign = { ...f.session, hostId: 'other-host', control: { ...f.session.control, hostId: 'other-host' } }
  const foreignOnly = reduceAgentMembershipSnapshot(f.state, { ...f.snapshot, sessions: [foreign] })
  expect(foreignOnly).toBe(f.state)
  const snapshot = { ...f.snapshot, sessions: [f.session, foreign] }
  const membership = reduceAgentMembershipSnapshot(f.state, snapshot)
  expect(membership.sessions[0]?.control).toBe(f.session.control)
  expect(reduceTimelineSnapshot(membership, { ...f.page, revision: 3 }, f.alias, foreign.control)).toBe(membership)
  expect(reduceAgentMembershipSnapshot({ ...f.state, sessions: [] }, snapshot).sessions).toEqual([])
})

it('keeps the original endpoint Host boundary without taking a missing read as Agent retirement', () => {
  const f = original(), retained = { ...f.page, revision: 1 }
  f.state.timelines[f.alias] = retained
  f.snapshot.runtimeEndpointWarnings = [{ hostId: 'local', step: 'snapshot', code: 'READ_UNAVAILABLE',
    message: 'The original endpoint read is unavailable.', recovery: 'Inspect the original Host.' }]
  const next = reduceAgentMembershipSnapshot(f.state, f.snapshot)
  expect(next.timelines[f.alias]).toBe(retained)
  expect(next.sessions[0]).toMatchObject({ id: f.alias, processState: 'running', control: f.session.control })
  expect(next.tabs).toBe(f.state.tabs); expect(next.layouts).toBe(f.state.layouts)
  f.snapshot.runtimeEndpointWarnings[0]!.hostId = 'another-host'
  expect(reduceAgentMembershipSnapshot(f.state, f.snapshot).timelines[f.alias]).toBe(retained)
})

it('clears the diagnostic only when the exact original Run supplies readable history', () => {
  const f = original(), faulted = { ...f.session, timelineObservation: {
    code: 'ORIGINAL_READ_UNKNOWN', message: 'Read remains unconfirmed.', run: f.session.control.run
  } }
  const membership = reduceAgentMembershipSnapshot({ ...f.state, sessions: [faulted] }, f.snapshot)
  const previousRun = { ...f.session.control, run: { runId: 'earlier-run' } }
  const stale = reduceTimelineSnapshot(membership, f.page, f.alias, previousRun)
  expect(stale.sessions).toBe(membership.sessions)
  expect(stale.sessions[0]).toEqual(faulted)
  expect(stale.timelines[f.alias]).toEqual(f.page)
  const matching = reduceTimelineSnapshot(stale, f.page, f.alias, f.session.control)
  expect(matching.sessions[0]).toEqual(f.session)
  expect(matching.timelines).toBe(stale.timelines)
})
