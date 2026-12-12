// @vitest-environment happy-dom
import { URL as FileURL } from 'node:url'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import type { AgentDisplayState } from '@agentmux/core'
import { msUntilSemanticStatusStale } from '@agentmux/core/agent-status'
import type { SessionSnapshot } from '../src/shared/contracts'
import * as observations from '../src/renderer/src/lib/agent-observation'
import { replaceSessionPresentationAt } from '../src/renderer/src/lib/session-presentation'
import { createFocusNavigationSummarySelector, createFocusProjectionSelector, focusBucketForSession, focusNavigationSummary } from '../src/renderer/src/lib/focus-context'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { moteConfig, moteSessions, moteTopics, scratchWorkspace, ordinaryTopicId } from './fixtures/mote-workface'
import * as scratchTopics from '../src/renderer/src/lib/scratch-topic-snapshots'
import * as workbenchTabs from '../src/renderer/src/lib/workbench-tabs'
import { FocusNavigationButton } from '../src/renderer/src/components/FocusNavigationButton'
import { useAppStore } from '../src/renderer/src/store'

const { scratchTopicsScope } = scratchTopics
const dom = composerDOM()

// Core owns the state union. Derive the covered cases from its declaration, never a drifting list.
function displayStates(): AgentDisplayState[] {
  const source = ts.createSourceFile('core-types.ts', readFileSync(new FileURL('../../../packages/core/src/types.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
  const declaration = source.statements.find(node => ts.isTypeAliasDeclaration(node) && node.name.text === 'AgentDisplayState')
  expect(declaration).toBeTruthy()
  if (!declaration || !ts.isTypeAliasDeclaration(declaration) || !ts.isUnionTypeNode(declaration.type)) throw new Error('Core state union must be readable')
  const states = declaration.type.types.map(type => { if (!ts.isLiteralTypeNode(type) || !ts.isStringLiteral(type.literal)) throw new Error('Unexpected Core state declaration'); return type.literal.text as AgentDisplayState })
  expect(states.length).toBeGreaterThan(0)
  return states
}
function agent(id: string, state: AgentDisplayState) {
  return { ...composerSession(id), status: { state, source: 'native-hook' as const, observedAt: Date.now() } }
}
it('Focus navigation and Focus grouping share the same work and attention projection across the Core union', () => {
  const sessions = displayStates().map(state => agent(state, state))
  const groups = sessions.map(session => focusBucketForSession(session, false))
  expect(groups.length).toBe(sessions.length)
  const summarize = (sessions: SessionSnapshot[]) => focusNavigationSummary({sessions, config: null, scratchTopicSnapshots: {}})
  const summary = summarize(sessions)
  expect(summary.working).toBe(groups.filter(bucket => bucket === 'working').length)
  expect(summary.requests + summary.errors).toBe(groups.filter(bucket => bucket === 'attention').length)
  // Process liveness is a separate fact from turn work. Independent expected cases catch shared drift.
  expect(summarize([agent('unknown', 'running'), agent('work', 'working'), agent('start', 'starting'), agent('reply', 'waiting'), agent('failure', 'error')])).toEqual({ working: 2, requests: 1, errors: 1 })
})
it('matches complete Focus grouping without reading conversation bodies across execution scopes', () => {
  const now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  try {
    const activitySession = (id: string, state: 'active' | 'idle', observedAt = now) => {
      const original = agent(id, 'running'), nativeSessionId = `native-${id}`
      return { ...original, nativeSessionId, nativeHandle: { kind: 'provider' as const, providerId: original.providerId, sessionId: nativeSessionId },
        currentActivity: { state, source: 'native-hook' as const, nativeSessionId,
          nativeTurnId: `turn-${id}`, sourceId: `source-${id}`, sequence: 1,
          run: original.control.run, hookReceiptId: `hook-${id}`, observedAt } }
    }
    const sessions: SessionSnapshot[] = [...moteSessions.map(session => ({ ...session, status: { ...session.status, observedAt: now } })),
      ...displayStates().map(state => agent(state, state)),
      { ...agent('unknown-source', 'working'), status: { state: 'working', source: 'run-process', observedAt: now } },
      activitySession('active-native', 'active'),
      activitySession('idle-native', 'idle'),
      activitySession('stale-native', 'active', now - msUntilSemanticStatusStale({ state: 'working', observedAt: now }, now)),
      { ...agent('retained', 'working'), runUnobserved: true },
      { ...agent('ended', 'working'), processState: 'exited' },
      { ...agent('terminal', 'starting'), kind: 'terminal', providerId: null,
        control: { kind: 'terminal', hostId: 'local', runId: 'original-terminal', run: { runId: 'original-terminal' } } }]
    const scratchTopicSnapshots = { [scratchWorkspace.id]: { scope: scratchTopicsScope(scratchWorkspace), revision: 1, topics: moteTopics, error: null, reading: false } }
    const config = moteConfig
    const originalMotes = sessions.slice(0, moteSessions.length)
    expect(focusNavigationSummary({ sessions: originalMotes, config, scratchTopicSnapshots }, now)).toEqual({ working: 2, requests: 0, errors: 0 })
    // The canonical Mote stays known; only the custom Mote's unavailable directory is unknown.
    expect(focusNavigationSummary({ sessions: originalMotes, config, scratchTopicSnapshots: {} }, now)).toEqual({ working: 2, requests: 1, errors: 0 })
    for (const snapshots of [scratchTopicSnapshots, {}, { ...scratchTopicSnapshots, [scratchWorkspace.id]: { ...scratchTopicSnapshots[scratchWorkspace.id]!, topics: moteTopics.filter(topic => topic.id === ordinaryTopicId) } }]) {
      const input = { sessions, config, scratchTopicSnapshots: snapshots, timelines: {}, agentNames: {} }
      const full = createFocusProjectionSelector()(input).contexts
      const expected = { working: 0, requests: 0, errors: 0 }
      for (const context of full) {
        if (context.bucket === 'working') expected.working++
        else if (context.bucket === 'attention') { if (context.state === 'error') expected.errors++; else expected.requests++ }
      }
      expect(focusNavigationSummary(input, now)).toEqual(expected)
    }
  } finally { clock.mockRestore() }
})
it('reads each relevant scope once per update in the mounted Focus navigation count', async () => {
  const sessions = Array.from({ length: 26 }, (_, index) => agent(`working-${index}`, 'working'))
  useAppStore.setState({ sessions, config: composerConfig, scratchTopicSnapshots: {}, timelines: {}, agentNames: {} })
  const reads = vi.spyOn(workbenchTabs, 'workspaceForSession')
  try {
    await dom.render(<FocusNavigationButton aria-label="Focus">Focus</FocusNavigationButton>)
    const count = (kind: string) => dom.container.querySelector(`[data-focus-count="${kind}"]`)?.textContent
    expect(count('working')).toBe('26')
    expect(reads).toHaveBeenCalledTimes(1)
    reads.mockClear()
    for (let index = 0; index < 10; index++) await act(() => useAppStore.setState({ timelines: {}, agentNames: {} }))
    expect(reads).not.toHaveBeenCalled()
    await act(() => useAppStore.setState({ sessions: [agent(sessions[0]!.id, 'waiting'), ...sessions.slice(1)] }))
    expect(count('working')).toBe('25')
    expect(count('requests')).toBe('1')
    expect(reads).toHaveBeenCalledTimes(1)
    reads.mockClear()
    await act(() => useAppStore.setState({ sessions: sessions.map(session => agent(session.id, 'done')) }))
    expect(count('working')).toBeUndefined()
    expect(count('requests')).toBeUndefined()
    expect(reads).not.toHaveBeenCalled()
  } finally {
    reads.mockRestore()
  }
})

it('does not reuse the local Mote scope for the same path on another Host', () => {
  const now = Date.now()
  const local = { ...moteSessions[0]!, status: { state: 'working' as const, source: 'native-hook' as const, observedAt: now } }
  const remote = { ...local, id: 'remote-agent', hostId: 'remote', control: { ...local.control, hostId: 'remote' } }
  const scratchTopicSnapshots = { [scratchWorkspace.id]: { scope: scratchTopicsScope(scratchWorkspace), revision: 1, topics: moteTopics, error: null, reading: false } }
  for (const sessions of [[local, remote], [remote, local]]) {
    expect(focusNavigationSummary({ sessions, config: moteConfig, scratchTopicSnapshots }, now)).toEqual({ working: 1, requests: 0, errors: 0 })
  }
})

it('a pending interaction on a working Session moves both navigation and the task into attention', () => {
  const working = agent('worker', 'working')
  const pending = { ...working, pendingInteraction: {
    kind: 'question' as const, id: 'request', agentSessionId: working.control.agentSessionId,
    evidence: { source: 'native-hook' as const, observedAt: Date.now(), run: working.control.run, hookReceiptId: 'receipt' },
    questions: [{ id: 'scope', title: 'Scope', prompt: 'Which scope?', options: [{ id: 'all', label: 'All' }] }]
  } }
  const summary = (session: SessionSnapshot) => focusNavigationSummary({ sessions: [session], config: null, scratchTopicSnapshots: {} })
  expect(focusBucketForSession(working, false)).toBe('working')
  expect(summary(working)).toMatchObject({ working: 1, requests: 0 })
  expect(focusBucketForSession(pending, false)).toBe('attention')
  expect(summary(pending)).toMatchObject({ working: 0, requests: 1 })
})

it('updates mounted navigation without observing unrelated interrupted Agents', async () => {
  const observe = vi.spyOn(observations, 'observeAgentSession')
  try {
    for (const size of [0, 512]) {
      const background = Array.from({ length: size }, (_, i) => ({ ...agent('held-' + i, 'done'), processState: 'interrupted' as const }))
      let sessions: SessionSnapshot[] = [...background, agent('target', 'working')]
      await act(() => useAppStore.setState({ sessions, config: composerConfig, scratchTopicSnapshots: {} }))
      await dom.render(<FocusNavigationButton aria-label="Focus">Focus</FocusNavigationButton>)
      const label = () => dom.container.querySelector('button')?.getAttribute('aria-label')
      expect(label()).toContain('1 working, 0 requests, 0 failed')
      observe.mockClear()
      for (const [state, expected] of [['waiting', '0 working, 1 requests, 0 failed'], ['error', '0 working, 0 requests, 1 failed']] as const) {
        sessions = replaceSessionPresentationAt(sessions, size, agent('target', state))
        await act(() => useAppStore.setState({ sessions }))
        expect(label()).toContain(expected)
      }
      expect(observe.mock.calls.filter(([session]) => session.id !== 'target')).toHaveLength(0)
    }
  } finally {
    observe.mockRestore()
  }
})

it('recounts across expiry, clock reversal, missed replacements and changes of Mote ownership', () => {
  const now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
  try {
    const select = createFocusNavigationSummarySelector()
    const worker = agent('worker', 'working')
    const local = { ...moteSessions[2]!, status: agent('request', 'waiting').status }
    const remote = { ...local, hostId: 'remote', control: { ...local.control, hostId: 'remote' } }
    const topics = { [scratchWorkspace.id]: { scope: scratchTopicsScope(scratchWorkspace), revision: 1, topics: moteTopics, error: null, reading: false } }
    const input = { config: moteConfig, scratchTopicSnapshots: topics, sessions: [worker, local] as SessionSnapshot[] }
    expect(select(input)).toEqual({ working: 1, requests: 0, errors: 0 })
    expect(select({ ...input, scratchTopicSnapshots: {} }).requests).toBe(1)
    expect(select(input).requests).toBe(0)
    expect(select({ ...input, config: null }).requests).toBe(1)
    expect(select(input).requests).toBe(0)
    input.sessions = replaceSessionPresentationAt(input.sessions, 1, remote)
    expect(select(input).requests).toBe(1)
    clock.mockReturnValue(now + msUntilSemanticStatusStale(worker.status, now))
    input.sessions = replaceSessionPresentationAt(input.sessions, 1, local)
    expect(select(input).working).toBe(0)
    clock.mockReturnValue(now)
    input.sessions = replaceSessionPresentationAt(input.sessions, 1, remote)
    expect(select(input).working).toBe(1)
    const skipped = replaceSessionPresentationAt(input.sessions, 0, agent('worker', 'error'))
    input.sessions = replaceSessionPresentationAt(skipped, 1, local)
    expect(select(input)).toEqual({ working: 0, requests: 0, errors: 1 })
  } finally {
    clock.mockRestore()
  }
})
