import { fixtureEpoch as _tailFixtureEpoch } from "../../../test/fixture-values.mjs"
const { fixturePath: _hygiene_fixturePath, fixtureTime: _hygiene_fixtureTime } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
// @vitest-environment happy-dom
import { webcrypto } from 'node:crypto'
import { testWorkbenchUserState } from './helpers/workbench-user-state-fixture'
import { historySourcesReader, providerCatalogReader } from './helpers/startup-observation-api-fixture'
import { act } from 'react'
import { type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentTurnUsage } from '@agentmux/core'
import type { AppConfig, RuntimeEvent, RuntimeSnapshot, SessionSnapshot } from '../src/shared/contracts'

vi.hoisted(() => vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', false))
const transport = vi.hoisted(() => ({
  listeners: new Map<string, Set<(...args: unknown[]) => void>>(),
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  calls: [] as string[]
}))
// Replace Electron's transport only. Real preload/API/Store and all headroom consumers run below.
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: (name: string, api: unknown) => Object.assign(window, { [name]: api }) },
  webFrame: { getZoomFactor: () => 1 },
  ipcRenderer: {
    async invoke(channel: string, ...args: unknown[]) {
      transport.calls.push(channel)
      const handler = transport.handlers.get(channel)
      if (!handler) throw new Error(`Unexpected headroom fixture IPC: ${channel}`)
      return await handler(...args)
    },
    on(channel: string, listener: (...args: unknown[]) => void) {
      const listeners = transport.listeners.get(channel) ?? new Set()
      listeners.add(listener); transport.listeners.set(channel, listeners)
    },
    off: (channel: string, listener: (...args: unknown[]) => void) => transport.listeners.get(channel)?.delete(listener),
    removeListener: (channel: string, listener: (...args: unknown[]) => void) => transport.listeners.get(channel)?.delete(listener),
    send: vi.fn()
  }
}))
import '../src/preload/index'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'
import { SESSION_EVENT_CHANNEL } from '../src/shared/contracts'
import { usageTranscriptDecoder } from '../../../packages/core/src/provider-usage'
import { extractTurnUsage, parseTurnUsage } from '../../../packages/core/src/agent-usage-transcript'
import { useAppStore } from '../src/renderer/src/store'
import { desktopUserDocument } from '../src/renderer/src/lib/desktop-user-state'
import { AgentTreePanel } from '../src/renderer/src/components/AgentRoster'
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { WorkspaceAgentsTool } from '../src/renderer/src/components/SurfaceToolDock'

type Agent = Extract<SessionSnapshot, { kind: 'agent' }>
const IDS = ['low', 'warm', 'high', 'unknown'] as const
const NOW = _hygiene_fixtureTime(), initial = useAppStore.getState()
const config: AppConfig = {
  version: 9, hosts: [{ id: 'local', kind: 'local', label: 'Private headroom fixture' }], executors: {},
  workspaces: [{ id: 'private', name: 'Headroom', hostId: 'local', path: _hygiene_fixturePath("private/headroom"), kind: 'folder' }],
  appearance: { terminalTheme: 'graphite' }, browser: { toolbar: {
    selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true
  } }
}
let renderedCalls: string[]
let root: Root | undefined, container: HTMLDivElement, overlay: HTMLDivElement, dispose: (() => void) | undefined

function agent(id: string): Agent {
  const providerId = id === 'unknown' ? 'claude' : 'codex'
  return { id, kind: 'agent', providerId, executorId: providerId, hostId: 'local', workspacePath: _hygiene_fixturePath("private/headroom"),
    label: id, createdAt: _tailFixtureEpoch(0, 0, 1), updatedAt: NOW - 100, agentSessionUpdatedAt: NOW - 100, processState: 'running', latestOutputBytes: 0,
    status: { state: 'working', source: 'native-hook', observedAt: NOW - 100 },
    capabilities: { terminal: true, timeline: 'complete-events', permission: 'observe', providerResume: true,
      replyCorrelation: 'none', usage: { kind: 'native-transcript', transcriptFormat: providerId === 'codex' ? 'codex-rollout' : 'claude-jsonl' } },
    control: { kind: 'agent', hostId: 'local', agentSessionId: id, run: { runId: `private-run-${id}` } } }
}
function current(id: string): Agent {
  const sessions = useAppStore.getState().sessions
  expect(sessions.map(session => session.id)).toEqual(IDS)
  const session = sessions.find(item => item.id === id)
  if (session?.kind !== 'agent') throw new Error(`Missing actual Agent ${id}`)
  return session
}
function nativeReading(usedTokens: number, observedAt = NOW): AgentTurnUsage {
  const content = JSON.stringify({ payload: { type: 'token_count', info: {
    last_token_usage: { input_tokens: usedTokens - 10, output_tokens: 10, total_tokens: usedTokens },
    total_token_usage: { total_tokens: 9_000_000 }, model_context_window: 1000
  } } })
  const usage = parseTurnUsage(extractTurnUsage(usageTranscriptDecoder('codex', 'codex-rollout')!, content, observedAt))
  expect(usage?.context).toEqual({ usedTokens, capacityTokens: 1000 })
  return usage!
}
function publication(id: string, usage: AgentTurnUsage | undefined, observedAt = NOW): RuntimeEvent {
  const session = current(id)
  return { type: 'core', hostId: 'local', event: { type: 'agent-session', session: {
    kind: 'agent', agentSessionId: id, providerId: session.providerId, executorId: session.executorId,
    hostId: session.hostId, workspacePath: session.workspacePath, run: { ...session.control.run },
    retiredRuns: [],  createdAt: _tailFixtureEpoch(0, 0, 1), updatedAt: observedAt,
    semanticStatus: { state: 'working', source: 'native-hook', observedAt },
    ...(usage === undefined ? {} : { turnUsage: usage })
  } } }
}
async function emit(event: RuntimeEvent) {
  const listeners = transport.listeners.get(SESSION_EVENT_CHANNEL)
  expect(listeners?.size).toBe(1)
  await act(async () => {
    for (const listener of listeners!) listener({}, event)
  })
}
function Workbench({ visible = true }: { visible?: boolean }) {
  const sessions = useAppStore(state => state.sessions)
  const onOpen = useAppStore(state => state.selectSession)
  return <>
    <AgentTreePanel count={2} filter="all" heading="Headroom Agents" label="Show headroom Agents" />
    <WorkspaceAgentsTool workspace={config.workspaces[0]!} sessions={sessions} onOpen={onOpen} />
    {IDS.map(id => <section data-composer-for={id} key={id}><AgentSessionComposer visible={visible} sessionId={id} /></section>)}
  </>
}
async function openTree() {
  const button = container.querySelector<HTMLButtonElement>('[aria-label="Show headroom Agents"]')
  expect(button).not.toBeNull()
  await act(async () => button!.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse', buttons: 0 })))
  expect(document.querySelector('.agent-tree')).not.toBeNull()
}
function pressureRows(selector: string) {
  const rows = [...document.querySelectorAll<HTMLElement>(selector)]
  expect(rows).toHaveLength(IDS.length)
  return Object.fromEntries(rows.map(row => {
    const label = row.querySelector('strong')?.textContent
    expect(label).toBeTruthy()
    const badge = row.querySelector<HTMLElement>('[data-pressure]')
    return [label!, badge ? { pressure: badge.dataset.pressure, text: badge.textContent } : null]
  }))
}
function composer(id: string) {
  const section = container.querySelector<HTMLElement>(`[data-composer-for="${id}"]`)
  expect(section).not.toBeNull()
  const chip = section!.querySelector<HTMLButtonElement>('.composer__context')
  expect(chip).not.toBeNull()
  const target = chip!.getAttribute('popovertarget')
  expect(target).toBeTruthy()
  const details = document.getElementById(target!)
  expect(details?.getAttribute('aria-label')).toBe('Context window')
  return { section: section!, chip: chip!, details: details! }
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.spyOn(Date, 'now').mockReturnValue(NOW)
  transport.calls.length = 0; transport.listeners.clear(); transport.handlers.clear()
  vi.stubGlobal('crypto', webcrypto)
  const user = testWorkbenchUserState()
  transport.handlers.set('ui:readWorkbenchState', () => user.read())
  transport.handlers.set('ui:importWorkbenchState', value => user.importIfAbsent(value as string))
  transport.handlers.set('ui:writeWorkbenchState', async data => {
    const { value, writeRevision } = data as { value: string; writeRevision: number }
    return { ...await user.write(value), writeRevision }
  })
  transport.handlers.set('sessions:syncRuntimeBindings', () => [])
  transport.handlers.set('sessions:endpointWarnings', () => [])
  transport.handlers.set('sessions:timelineBodyDemand', input => (input as { generation: number } | null)?.generation ?? null)
  transport.handlers.set('sessions:nameMetadata', () => ({ sessionNameMetadata: [] }))
  transport.handlers.set('spatial:read', () => null)
  transport.handlers.set('spatial:commit', value => {
    const { expectedRevision, graph } = value as { expectedRevision: number; graph: unknown }
    return { revision: expectedRevision + 1, graph }
  })
  transport.handlers.set('config:get', () => config)
  const catalogs = providerCatalogReader()
  // These Sessions already exist. An empty catalogue would turn each first
  // usage publication into a membership change that legitimately rereads it.
  const history = historySourcesReader(IDS.map(agentSessionId => ({ hostId: 'local', agentSessionId, state: 'active' })))
  transport.handlers.set('providers:list', options => options ? catalogs({ observation: true }) : catalogs())
  transport.handlers.set('sessions:historySources', options => options ? history({ observation: true }) : history())
  transport.handlers.set('ui:spatialLinksReady', () => undefined)
  transport.handlers.set('notesStorage:inspect', () => ({ directory: _hygiene_fixturePath('notes'), catalogPath: _hygiene_fixturePath('notes/notebooks.json'), resourceChanges: [], directoryChanges: [], operation: null }))
  transport.handlers.set('demands:list', () => [])
  const snapshot: RuntimeSnapshot = { sessions: IDS.map(agent), timelines: Object.fromEntries(IDS.map(id => [id, { agentSessionId: id, revision: 0, items: [] }])), recoveryCandidates: [] }
  transport.handlers.set('sessions:snapshot', () => structuredClone(snapshot))
  transport.handlers.set('ui:requestStorageFlush', () => undefined)
  transport.handlers.set('sessions:inputOccupation', () => undefined)
  transport.handlers.set('sessions:inspectConfiguration', session => {
    const { hostId, agentSessionId, run } = session as Agent['control']
    return { kind: 'configuration', target: { hostId, agentSessionId, expectedRun: run }, snapshot: null }
  })
  transport.handlers.set('sessions:messageEvents', session => {
    const { hostId, agentSessionId } = session as Agent['control']
    return { hostId, participantSessionId: agentSessionId, events: [], nextBeforeSequence: null }
  })
  transport.handlers.set('sessions:messages', (session, options) => {
    const original = session as { hostId: string; agentSessionId: string }
    expect(original.hostId).toBe('local'); expect(IDS).toContain(original.agentSessionId)
    expect(options).toEqual({ direction: 'incoming', limit: 25 })
    return { hostId: original.hostId, participantSessionId: original.agentSessionId, direction: 'incoming', messages: [], nextBeforeSequence: null }
  })
  window.localStorage.clear()
  useAppStore.setState({ ...initial, loading: true }, true)
  await useAppStore.persist.rehydrate()
  expect(useAppStore.persist.hasHydrated()).toBe(true)
  dispose = await useAppStore.getState().initialize()
  await vi.waitFor(() => expect(useAppStore.getState().sessions.map(session => session.id)).toEqual(IDS))
  expect(useAppStore.getState().loading).toBe(false)
  expect(useAppStore.getState().error).toBeNull()
  expect(transport.calls).toEqual(expect.arrayContaining(['spatial:read', 'config:get', 'sessions:snapshot', 'providers:list', 'demands:list', 'ui:spatialLinksReady', 'notesStorage:inspect']))
  const beforeRender = transport.calls.length
  container = document.createElement('div'); overlay = document.createElement('div'); overlay.dataset.overlayHost = ''
  document.body.append(container, overlay); root = createRoot(container)
  await act(async () => root!.render(<Workbench />))
  await openTree()
  renderedCalls = [...transport.calls]
  expect(renderedCalls.slice(beforeRender).toSorted()).toEqual([
    'sessions:historySources',
    ...IDS.flatMap(() => ['sessions:inspectConfiguration', 'sessions:messageEvents', 'sessions:messages'])
  ].toSorted())
})
afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined; container?.remove(); overlay?.remove()
  dispose?.(); dispose = undefined
  expect(transport.listeners.get(SESSION_EVENT_CHANNEL)?.size).toBe(0)
  useAppStore.setState(initial, true)
  await desktopUserDocument.persistent.flush()
  vi.restoreAllMocks(); vi.unstubAllGlobals()
})

it('real preload publications reach the multi-Agent tree, workspace list and each owning Composer', async () => {
  for (const [id, used] of [['low', 690], ['warm', 700], ['high', 900]] as const) {
    await emit(publication(id, nativeReading(used)))
  }
  const expected = { low: null, warm: { pressure: 'caution', text: '70%' }, high: { pressure: 'danger', text: '90%' }, unknown: null }
  expect(pressureRows('.agent-tree [role="menuitem"]')).toEqual(expected)
  expect(pressureRows('.workspace-agent-list-item .focus-context')).toEqual({ low: null, warm: null, high: null, unknown: null })
  for (const [id, used, remaining] of [['low', 69, 31], ['warm', 70, 30], ['high', 90, 10]] as const) {
    const ui = composer(id)
    expect(ui.chip.textContent).toContain(`${used}%`)
    expect(ui.chip.getAttribute('aria-label')).toContain(`${remaining}% remaining`)
    expect(ui.details.textContent).toContain('Native readings; context excludes the unsent draft')
    expect(ui.details.textContent).toContain('Last observed')
    expect(ui.details.textContent).not.toContain('9000000')
  }
  const unknown = composer('unknown')
  expect(unknown.chip.textContent).toContain('—')
  expect(unknown.details.textContent).toContain('Used tokens and capacity not reported')
  expect(unknown.details.textContent).not.toContain('0%')
  expect(document.querySelector('.agent-tree')!.textContent).toContain('70%')
  expect(document.querySelector('.agent-tree [data-pressure="danger"]')!.getAttribute('title')).toContain('start a fresh session')
  expect(transport.calls).toEqual(renderedCalls)
})

it('a newer compacted reading reduces pressure while mid-turn publication keeps its original sample time', async () => {
  const sample = nativeReading(900)
  await emit(publication('high', sample))
  expect(composer('high').chip.textContent).toContain('90%')
  // The Core publishes its retained last observation in the full mid-turn Session snapshot.
  // This fixture does not claim that an absent Renderer field means "retain".
  await emit(publication('high', structuredClone(sample), NOW + 1))
  expect(current('high').turnUsage?.observedAt).toBe(NOW)
  expect(composer('high').details.textContent).toContain(new Date(NOW).toLocaleString())
  await emit(publication('high', nativeReading(200, NOW + 2), NOW + 2))
  expect(current('high').turnUsage?.context).toEqual({ usedTokens: 200, capacityTokens: 1000 })
  expect(composer('high').chip.textContent).toContain('20%')
  expect(composer('high').details.textContent).toContain('80% remaining')
  expect(composer('high').details.textContent).toContain('200 of 1.0k tokens')
  expect(pressureRows('.agent-tree [role="menuitem"]')).toEqual({ low: null, warm: null, high: null, unknown: null })
  expect(pressureRows('.workspace-agent-list-item .focus-context')).toEqual({ low: null, warm: null, high: null, unknown: null })
})

it('an accepted authoritative usage clear removes the old number on every real consumer', async () => {
  await emit(publication('warm', nativeReading(700)))
  expect(composer('warm').chip.textContent).toContain('70%')
  expect(pressureRows('.agent-tree [role="menuitem"]')).toEqual({
    low: null, warm: { pressure: 'caution', text: '70%' }, high: null, unknown: null
  })
  await emit(publication('warm', undefined, NOW + 1))
  expect(current('warm')).not.toHaveProperty('turnUsage')
  expect(composer('warm').chip.textContent).toContain('—')
  expect(composer('warm').details.textContent).toContain('Used tokens and capacity not reported')
  expect(composer('warm').details.textContent).not.toContain('0%')
  expect(pressureRows('.agent-tree [role="menuitem"]')).toEqual({ low: null, warm: null, high: null, unknown: null })
  expect(pressureRows('.workspace-agent-list-item .focus-context')).toEqual({ low: null, warm: null, high: null, unknown: null })
})

it('a native turn without capacity remains unknown and does not lock the healthy Composer or change attention', async () => {
  const content = JSON.stringify({ type: 'assistant', message: { usage: {
    input_tokens: 900_000, output_tokens: 10
  } } })
  const usage = parseTurnUsage(extractTurnUsage(usageTranscriptDecoder('claude', 'claude-jsonl')!, content, NOW))
  expect(usage?.totalTokens).toBe(900_010)
  expect(usage).not.toHaveProperty('context')
  const controlsBefore = IDS.map(id => ({ id, control: structuredClone(current(id).control),
    processState: current(id).processState, state: current(id).status.state }))
  await emit(publication('unknown', usage!))
  await emit(publication('high', nativeReading(900)))
  expect(pressureRows('.agent-tree [role="menuitem"]')).toEqual({
    low: null, warm: null, high: { pressure: 'danger', text: '90%' }, unknown: null
  })
  expect(IDS.map(id => ({ id, control: current(id).control, processState: current(id).processState,
    state: current(id).status.state }))).toEqual(controlsBefore)
  for (const id of ['unknown', 'high']) {
    const ui = composer(id)
    const editor = ui.section.querySelector<HTMLElement>('[contenteditable="true"]')
    expect(editor).not.toBeNull()
    expect(editor!.getAttribute('aria-disabled')).not.toBe('true')
    const draft = `Unsent draft for ${id}`
    await act(async () => {
      editor!.textContent = draft
      editor!.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: draft }))
    })
    expect(useAppStore.getState().agentComposerDrafts[id]).toBe(draft)
  }
  expect(composer('unknown').chip.textContent).toContain('—')
  expect(composer('unknown').details.textContent).toContain('Used tokens and capacity not reported')
  expect(composer('unknown').details.textContent).toContain('Native readings; context excludes the unsent draft')
  expect(composer('high').chip.textContent).toContain('90%')
  expect(useAppStore.getState().agentSteerQueues).toEqual({})
  // Each edit publishes one exact input edge; usage adds no reads.
  expect(transport.calls).toEqual([...renderedCalls, 'sessions:inputOccupation', 'sessions:inputOccupation'])
})

it('the published native usage is owned by the Store rather than its mutable incoming envelope', async () => {
  const event = publication('warm', nativeReading(700))
  await emit(event)
  if (event.event.type !== 'agent-session') throw new Error('Expected full AgentSession fixture')
  event.event.session.turnUsage!.context!.usedTokens = 999
  expect(current('warm').turnUsage?.context).toEqual({ usedTokens: 700, capacityTokens: 1000 })
  expect(composer('warm').chip.textContent).toContain('70%')
})

it('the real Composer closes a retained context reader when its occurrence becomes hidden', async () => {
  const { chip, details } = composer('low')
  let opened = false
  Object.defineProperties(details, {
    matches: { configurable: true, value: (selector: string) => selector === ':popover-open' && opened },
    showPopover: { configurable: true, value: () => { opened = true; const event = new Event('toggle'); Object.defineProperty(event, 'newState', { value: 'open' }); details.dispatchEvent(event) } },
    hidePopover: { configurable: true, value: () => { opened = false } }
  })
  await act(async () => chip.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse', buttons: 0 })))
  await act(async () => chip.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })))
  expect(opened).toBe(true)
  await act(async () => root!.render(<Workbench visible={false} />))
  expect(composer('low').details).toBe(details); expect(opened).toBe(false)
  expect(chip.getAttribute('aria-expanded')).toBe('false')
  await act(async () => chip.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse', buttons: 0 })))
  expect(opened).toBe(false)
  await act(async () => root!.render(<Workbench />))
  expect(composer('low').details).toBe(details); expect(opened).toBe(false)
})
