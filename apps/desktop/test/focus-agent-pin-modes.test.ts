// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { focusAgentPinKeys, focusLanePinEntries, FOCUS_AGENT_PIN_SCOPE, resolveFocusAgentPins, setFocusAgentPinMode } from '../src/renderer/src/lib/focus-agent-pins'
import { agentContextForSession } from '../src/renderer/src/lib/focus-context'
import { composerSession, composerConfig } from './helpers/composer-dom-fixture'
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
  setFocusAgentPinMode(group, a, 'pinned-only')
  expect(useAppStore.getState().pinnedItems).toBe(saved)
  setFocusAgentPinMode(group, a, null)
  expect(useAppStore.getState().pinnedItems).toEqual({ [group.scope]: [b, c], [other.scope]: [a], [FOCUS_AGENT_PIN_SCOPE]: [c] })
})

it('matches the saved group pin across a witnessed source route and edits its original key once', () => {
  const session = composerSession('agent')
  const local = agentContextForSession(session, undefined, 'Original', composerConfig.workspaces[0], null)
  const runtime = 'source', host = local.control!.hostId, sid = local.control!.agentSessionId
  const access = { identity: { runtimeId: runtime, agentSessionId: sid }, locations: [], open() {}, select() {}, refresh() {} }
  const source = { ...local, access: { ...access, executionRouteHostId: host } }
  const hostKey = JSON.stringify(['host', host, sid]), sourceKey = JSON.stringify(['runtime', runtime, sid])
  const hostPin = { key: hostKey, mode: 'pinned-only' as const }, sourcePin = { key: sourceKey, mode: 'both' as const }
  const routes = new Map([[host, runtime]])
  expect(focusLanePinEntries([hostPin], [source], routes)).toEqual({ entries: [{ ...hostPin, context: source }], ordinary: [] })
  expect(focusLanePinEntries([sourcePin], [local], routes).entries).toEqual([{ ...sourcePin, context: local }])
  expect(focusLanePinEntries([hostPin], [{ ...local, access }], routes).entries).toEqual([])
  expect(focusLanePinEntries([hostPin], [source, source], routes).entries).toEqual([])
  expect(focusLanePinEntries([sourcePin], [local], new Map([[host, 'replacement']])).entries).toEqual([])
  const keys = focusAgentPinKeys(source, routes), saved = { scope: 'focus:agents:project', originalPins: [] }
  useAppStore.setState({ pinnedItems: { [saved.scope]: ['pinned-only:' + hostKey] } })
  setFocusAgentPinMode(saved, keys, 'both')
  expect(useAppStore.getState().pinnedItems[saved.scope]).toEqual([hostKey])
  useAppStore.setState({ pinnedItems: { [saved.scope]: [hostKey, sourceKey] } })
  expect(focusLanePinEntries([hostPin, sourcePin], [source], routes).entries).toHaveLength(1)
  setFocusAgentPinMode(saved, keys, null)
  expect(useAppStore.getState().pinnedItems[saved.scope]).toBeUndefined()
})
