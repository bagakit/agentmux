// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { FOCUS_AGENT_PIN_SCOPE, resolveFocusAgentPins, setFocusAgentPinMode, setFocusAgentPinned } from '../src/renderer/src/lib/focus-agent-pins'
import { useAppStore } from '../src/renderer/src/store'

const initial = useAppStore.getState()
afterEach(() => useAppStore.setState(initial, true))
const a = JSON.stringify(['host', 'one', 'agent'])
const b = JSON.stringify(['host', 'two', 'agent'])
const c = JSON.stringify(['runtime', 'source', 'third'])
const group = { scope: 'focus:agents:group', originalPins: [a, b] }

it('switches an inherited pin atomically without moving it, losing another Host or adopting an unresolved original', () => {
  const other = { scope: 'focus:agents:other', originalPins: [] }
  useAppStore.setState({ pinnedItems: { [FOCUS_AGENT_PIN_SCOPE]: [a, b, c], [group.scope]: [c], [other.scope]: [a] } })
  const observations: unknown[] = []
  const dispose = useAppStore.subscribe(state => observations.push(state.pinnedItems))
  try { setFocusAgentPinMode(group, a, 'pinned-only') } finally { dispose() }
  const saved = useAppStore.getState().pinnedItems
  expect(observations).toHaveLength(1)
  expect(resolveFocusAgentPins(saved[group.scope]!, [])).toEqual([
    { key: a, mode: 'pinned-only' }, { key: b, mode: 'both' }, { key: c, mode: 'both' }
  ])
  expect(saved[other.scope]).toEqual([a])
  expect(saved[FOCUS_AGENT_PIN_SCOPE]).toEqual([c])
  setFocusAgentPinned(group, a, true)
  expect(useAppStore.getState().pinnedItems).toBe(saved)
  setFocusAgentPinned(group, a, false)
  expect(useAppStore.getState().pinnedItems).toEqual({ [group.scope]: [b, c], [other.scope]: [a], [FOCUS_AGENT_PIN_SCOPE]: [c] })
})
