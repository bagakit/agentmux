// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { focusAgentCreations, focusCreationDirectory, focusTimelineCreations } from '../src/renderer/src/lib/focus-agent-creations'
import { focusContextIdentityKey } from '../src/renderer/src/lib/focus-context-identity'
import { unobservedFocusContext } from '../src/renderer/src/lib/focus-source-model'

const parent = { hostId: 'host', id: 'parent', name: 'Author' }
const child = { hostId: 'host', id: 'child', name: 'Reviewer' }
const leaf = { hostId: 'host', id: 'leaf', name: 'Learner' }
const key = (row: typeof parent) => focusContextIdentityKey(row.hostId, row.id)
type Track = typeof parent & { current?: ReturnType<typeof unobservedFocusContext> }
const visible = (...rows: Track[]) => new Map(rows.map(row => [key(row), row]))
const spawn = {
  hostId: 'host', agentSessionId: 'child', state: 'retired', history: { createdAt: 20, creation: {
    createOperationId: 'spawn', initialPrompt: 'confirmed', createdRun: { runId: 'first-child-run' },
    createdBy: { agentSessionId: 'parent', owner: { kind: 'local' }, run: { runId: 'author-run' } }
  } }
} as const
const derived = {
  hostId: 'host', agentSessionId: 'leaf', state: 'retired', history: { createdAt: 40, creation: {
    createOperationId: 'derive', initialPrompt: 'confirmed', derivation: { kind: 'custom', operationId: 'action',
      agentSessionId: 'child', owner: { kind: 'local' }, run: { runId: 'later-child-run' } }
  } }
} as const

it('connects retained tracks through their direct recorded operations without borrowing a hidden ancestor', () => {
  const creation = focusAgentCreations(focusCreationDirectory([spawn, derived]), [])
  expect(focusTimelineCreations(creation, visible(parent, child, leaf))).toEqual([
    { from: key(parent), to: key(child), kind: 'creation', creator: parent.name, child: child.name,
      origin: { at: 20, parentRunId: 'author-run', childRunId: 'first-child-run' } },
    { from: key(child), to: key(leaf), kind: 'derivation', creator: child.name, child: leaf.name,
      origin: { at: 40, parentRunId: 'later-child-run' } }
  ])
  expect(focusTimelineCreations(creation, visible(parent, leaf))).toEqual([])
  expect(focusTimelineCreations(creation, visible(parent, { ...child, hostId: 'other' }))).toEqual([])
})

it('resolves a mounted Runtime against a retained peer and refuses duplicate or stale endpoints', () => {
  const current = unobservedFocusContext('runtime', 'parent', undefined, 'Mounted', undefined, {
    identity: { runtimeId: 'runtime', agentSessionId: 'parent' }, observation: 'unconfirmed', locations: [],
    select() {}, open() {}, refresh() {}
  })
  const mounted = { ...current, current }
  const directory = focusCreationDirectory([spawn], [], new Map([['host', 'runtime']]))
  const creation = focusAgentCreations(directory, [current])
  expect(focusTimelineCreations(creation, visible(mounted, child))).toMatchObject([
    { from: key(mounted), to: key(child), creator: 'Mounted', child: child.name }
  ])
  expect(focusTimelineCreations(creation, visible(mounted, parent, child))).toEqual([])
  expect(focusTimelineCreations(creation, visible({ ...mounted, current: { ...current } }, child))).toEqual([])
  const ambiguous = focusAgentCreations(directory, [current, { ...current, id: 'duplicate' }])
  expect(focusTimelineCreations(ambiguous, visible(parent, child))).toEqual([])
})

it('does not date an edge with a duplicate creation record, missing time or absent parent Run', () => {
  const undated = { ...spawn, history: { creation: spawn.history.creation } }
  const creation = derived.history.creation
  const unbound = { ...derived, history: { ...derived.history, creation: { ...creation, derivation: { ...creation.derivation, run: null } } } }
  for (const sources of [[spawn, spawn], [undated], [unbound]]) {
    const graph = focusAgentCreations(focusCreationDirectory(sources), [])
    expect(focusTimelineCreations(graph, visible(parent, child, leaf))).toEqual([])
  }
})
