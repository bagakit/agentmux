// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { ClusterNodeSettingsPane } from '../src/renderer/src/components/settings/ClusterNodeSettingsPane'
import { HostPermissions } from '../src/renderer/src/components/settings/HostPermissions'
import { HostSettingsPane } from '../src/renderer/src/components/settings/HostSettingsPane'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { createWorkspaceLayout } from '@agentmux/layout'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { installDesktopPresentationOwner } from '../src/renderer/src/lib/desktop-presentation'
import { executorEnvironmentRevision } from '../src/shared/executor-probe-context'
import type { SessionSnapshot } from '../src/shared/contracts'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { installNoteCanvasGeometry } from './helpers/note-canvas-dom'
import { connectionsConfig } from '../scripts/fixtures/settings-connections/data'
import { fixtureEpoch as _historyFixtureEpoch } from '../../../test/fixture-values.mjs'


const dom = composerDOM(), H = 'host-01', J = 'host-02'
let config = connectionsConfig(composerConfig)
const onSave = vi.fn(async () => {}), onClose = vi.fn()
beforeEach(() => {
  installNoteCanvasGeometry()
  config = connectionsConfig(composerConfig)
  useAppStore.setState({ config, sessions: [], hostChecks: {} })
  onSave.mockClear(); onClose.mockClear()
})
const onPermissions = vi.fn()
const show = (active = true) => dom.render(<HostSettingsPane onPermissions={onPermissions} config={config} active={active} onSave={onSave} onClose={onClose} />)
const editor = () => dom.container.querySelector<HTMLElement>('[data-resource-editor]')!
async function mode(name: 'Topology' | 'List') {
  await dom.click(`[aria-label="${name}"]`)
}
async function leaf(id: string, panel = 'connection') {
  await mode('List')
  await dom.click(`[data-host-disclosure="${id}"] [data-host-panel="${panel}"]`)
}
async function fill(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function graph(id: string) {
  await mode('Topology')
  await vi.waitFor(() => expect(dom.container.querySelector(`[data-host-node="${id}"]`)).not.toBeNull())
  const node = dom.container.querySelector<HTMLButtonElement>(`[data-host-node="${id}"]`)!
  await act(async () => { node.focus(); node.click() })
  return node
}

async function showSessions() {
  const disclosure = [...editor().querySelectorAll<HTMLDetailsElement>('.remote-host-section')].find(node => node.querySelector('summary')!.textContent!.startsWith('Session references'))!
  expect(disclosure).toBeDefined()
  await act(async () => { disclosure.open = true; disclosure.dispatchEvent(new Event('toggle')) })
}

it('graph: an actual topology node selects the exact Host overview without moving focus into its editor', async () => {
  await show()
  const node = await graph(J)
  expect(editor()?.dataset.resourceEditor, 'Topology activation selects its exact Host detail').toBe(J)
  expect(editor().dataset.hostView).toBe('overview')
  expect(dom.container.querySelectorAll('[data-host-node]')).toHaveLength(24)
  expect(dom.container.querySelector('[data-host-disclosure]')?.closest('[hidden]')).not.toBeNull()
  expect(dom.container.querySelector('[data-host-name]')).toBeNull()
  expect(document.activeElement, 'Node selection retains the graph keyboard target').toBe(node)
  expect(onSave).not.toHaveBeenCalled()
})

function trackLayoutWorkers() {
  const workers: WorkerProbe[] = []
  class WorkerProbe {
    terminated = false
    constructor() { workers.push(this) }
    postMessage = vi.fn()
    terminate() { this.terminated = true }
  }
  vi.stubGlobal('Worker', WorkerProbe)
  onTestFinished(() => { vi.unstubAllGlobals() })
  return workers
}

it('topology-hidden: switching the actual workbench to List cancels layout without restarting it', async () => {
  const workers = trackLayoutWorkers()
  await show()
  await mode('Topology')
  expect(workers).toHaveLength(1)
  expect(workers[0]!.postMessage).toHaveBeenCalledOnce()
  expect(workers[0]!.terminated).toBe(false)
  await mode('List')
  expect(workers[0]!.terminated, 'Inactive topology cancels the original layout').toBe(true)
  await act(async () => useAppStore.setState({ sessions: [composerSession('unrelated-observation')] }))
  expect(workers, 'Inactive topology does not restart layout on an unrelated observation').toHaveLength(1)
})

it('mode changes and same-name Host nodes preserve the original connection draft and explicit edit navigation', async () => {
  const check = vi.spyOn(api.hosts, 'check')
  await show(); await leaf(H)
  const original = dom.container.querySelector<HTMLInputElement>('[data-host-name]')!
  await fill(original, 'Authored topology draft')
  await graph(J)
  expect(editor().dataset.resourceEditor).toBe(J)
  expect(editor().dataset.hostView).toBe('overview')
  await graph(H)
  expect(editor().dataset.resourceEditor).toBe(H)
  await leaf(H)
  expect(dom.container.querySelector<HTMLInputElement>('[data-host-name]')!.value).toBe('Authored topology draft')
  expect(document.activeElement).toBe(dom.container.querySelector('[data-host-name]'))
  expect(dom.container.querySelector('[data-host-node]')?.closest('[hidden]')).not.toBeNull()
  expect(dom.container.querySelectorAll('[data-resource-editor]')).toHaveLength(1)
  expect(check).not.toHaveBeenCalled()
  expect(onSave).not.toHaveBeenCalled()
})

it('inactive Settings release layout work and retain the original graph and Host draft on return', async () => {
  const workers = trackLayoutWorkers()
  vi.spyOn(api.ui, 'readLocalRuntimeRecovery').mockResolvedValue(null)
  const connections = { section: 'network-node', field: 'mesh-devices' } as const
  const showNode = (active: boolean) => dom.render(<ClusterNodeSettingsPane config={config} active={active}
    onClose={onClose} onNavigate={vi.fn()} navigationRequest={connections} />)
  await showNode(true)
  expect(workers, 'The default List does not start layout').toHaveLength(0)
  await leaf(H)
  await fill(dom.container.querySelector<HTMLInputElement>('[data-host-name]')!, 'Retained while away')
  const node = await graph(H)
  expect(workers).toHaveLength(1)
  expect(workers[0]!.terminated).toBe(false)
  await showNode(false)
  expect(workers[0]!.terminated, 'Inactive Settings stop layout').toBe(true)
  await act(async () => useAppStore.setState({ sessions: [composerSession('while-away')] }))
  expect(workers).toHaveLength(1)
  await showNode(true)
  expect(workers, 'The interrupted layout resumes on return').toHaveLength(2)
  expect(workers[1]!.terminated).toBe(false)
  await dom.click('[role="tab"][aria-controls$="-incoming"]')
  expect(node.closest('[hidden][inert]')).not.toBeNull()
  expect(workers[1]!.terminated, 'Leaving Connections stops layout').toBe(true)
  await dom.click('[role="tab"][aria-controls$="-mesh-devices"]')
  expect(dom.container.querySelector(`[data-host-node="${H}"]`)).toBe(node)
  expect(node.closest('[hidden], [inert]')).toBeNull()
  await leaf(H)
  expect(dom.container.querySelector<HTMLInputElement>('[data-host-name]')!.value).toBe('Retained while away')
})


it('session-navigation: existing Agent and Terminal rows on same-path Hosts navigate through the original Store action to their original projections', async () => {
  const base = composerSession('host-a-agent')
  const agent: SessionSnapshot = { ...base, hostId: H, workspacePath: config.workspaces[0]!.path,
    control: { ...base.control, hostId: H } }
  const shell: SessionSnapshot = { ...base, id: 'host-a-terminal', kind: 'terminal', providerId: null,
    hostId: H, workspacePath: agent.workspacePath, label: 'Original terminal',
    control: { kind: 'terminal', hostId: H, runId: 'terminal-run', run: { runId: 'terminal-run' } } }
  const other: SessionSnapshot = { ...base, id: 'host-b-agent', hostId: J, workspacePath: agent.workspacePath,
    control: { ...base.control, hostId: J, agentSessionId: 'host-b-agent' } }
  const tabs = [agent, shell, other].map(session => createWorkbenchTab(`tab-${session.id}`, {
    kind: session.kind, phase: 'attached', regionId: `region-${session.id}`, workspaceId: 'project-a', sessionId: session.id
  }))
  const originalSelect = useAppStore.getState().selectSession
  const select = vi.fn((...args: Parameters<typeof originalSelect>) => originalSelect(...args))
  useAppStore.setState({ sessions: [agent, shell, other], tabs: Object.fromEntries(tabs.map(tab => [tab.id, tab])),
    layouts: { 'project-a': createWorkspaceLayout('original-group', tabs.map(tab => tab.id)) },
    activeWorkspaceId: 'project-a', workbenchSpaceSelection: null, selectSession: select,
    agentFocus: { execution: { sessionId: null, history: [] }, pmo: { sessionId: null } } })
  const releasePresentation = installDesktopPresentationOwner(() => ({ loading: false, overlays: { settings: true, quickSwitcher: false }, floating: null }))
  try {
  await show(); await graph(H); await showSessions()
  expect([...dom.container.querySelectorAll<HTMLElement>('[data-host-session]')].map(node => node.dataset.hostSession)).toEqual([agent.id, shell.id])
  expect(dom.container.querySelector('[data-host-session] [data-semantic-icon="action.open-external"]')).toBeNull()
  for (const session of [agent, shell]) {
    await dom.click(`[data-host-session="${session.id}"]`)
    expect(select).toHaveBeenLastCalledWith(session.id)
    expect(useAppStore.getState().workbenchSpaceSelection?.regionId, 'Original Store navigates despite the Settings overlay').toBe(`region-${session.id}`)
    expect(useAppStore.getState().agentFocus.execution.sessionId).toBe(session.id)
    expect(useAppStore.getState().tabs[`tab-${session.id}`]!.layout.activeRegionId).toBe(`region-${session.id}`)
  }
  expect(onClose).toHaveBeenCalledTimes(2)
  await graph(J); await showSessions()
  expect([...dom.container.querySelectorAll<HTMLElement>('[data-host-session]')].map(node => node.dataset.hostSession)).toEqual([other.id])
  expect(useAppStore.getState().sessions).toEqual([agent, shell, other])
  expect(Object.keys(useAppStore.getState().tabs)).toEqual(tabs.map(tab => tab.id))
  expect(onSave).not.toHaveBeenCalled()
  } finally { releasePresentation() }
})

it('session-navigation: a retained Session can create its original projection before Settings closes', async () => {
  const base = composerSession('unprojected-agent')
  const session: SessionSnapshot = { ...base, hostId: H, workspacePath: config.workspaces[0]!.path, control: { ...base.control, hostId: H } }
  useAppStore.setState({ sessions: [session], tabs: {}, layouts: { 'project-a': createWorkspaceLayout('original-group') },
    activeWorkspaceId: 'project-a', workbenchSpaceSelection: null,
    agentFocus: { execution: { sessionId: null, history: [] }, pmo: { sessionId: null } } })
  const release = installDesktopPresentationOwner(() => ({ loading: false, overlays: { settings: true, quickSwitcher: false }, floating: null }))
  try {
    await show(); await graph(H); await showSessions(); await dom.click(`[data-host-session="${session.id}"]`)
    expect(onClose).toHaveBeenCalledOnce()
    const state = useAppStore.getState(), selection = state.workbenchSpaceSelection
    expect(selection?.tabId).toBeTypeOf('string')
    expect(Object.keys(state.tabs)).toHaveLength(1)
    expect(state.tabs[selection!.tabId!]!.regions[selection!.regionId!]).toMatchObject({ kind: 'agent', sessionId: session.id })
    expect(state.sessions).toEqual([session])
  } finally { release() }
})

it.each(['missing resource', 'ambiguous occurrence'])('session-navigation: %s retains Remote context when the original owner refuses', async refusal => {
  const base = composerSession('retained-agent')
  const session: SessionSnapshot = { ...base, hostId: H, workspacePath: config.workspaces[0]!.path, control: { ...base.control, hostId: H } }
  const tabs = refusal === 'ambiguous occurrence' ? ['first', 'second'].map(name => createWorkbenchTab(name, {
    kind: 'agent', phase: 'attached', regionId: `${name}-region`, workspaceId: 'project-a', sessionId: session.id
  })) : []
  if (refusal === 'missing resource') config = { ...config, workspaces: [] }
  const state = { config, sessions: [session], tabs: Object.fromEntries(tabs.map(tab => [tab.id, tab])),
    layouts: { 'project-a': createWorkspaceLayout('original-group', tabs.map(tab => tab.id)) }, activeWorkspaceId: 'project-a',
    workbenchSpaceSelection: null, agentFocus: { execution: { sessionId: null, history: [] }, pmo: { sessionId: null } } }
  useAppStore.setState(state)
  const release = installDesktopPresentationOwner(() => ({ loading: false, overlays: { settings: true, quickSwitcher: false }, floating: null }))
  try {
    await show(); await graph(H); await showSessions(); await dom.click(`[data-host-session="${session.id}"]`)
    expect(onClose, 'Remote keeps context after owner navigation refusal').not.toHaveBeenCalled()
    expect(editor().dataset.resourceEditor).toBe(H)
    expect(useAppStore.getState().workbenchSpaceSelection).toBeNull()
    expect(useAppStore.getState().tabs).toEqual(state.tabs)
    expect(useAppStore.getState().layouts).toEqual(state.layouts)
    expect(useAppStore.getState().sessions).toEqual([session])
  } finally { release() }
})

it('Agent configuration Refresh uses original local detection and exact remote discovery rather than guessing from a global template', async () => {
  const originalDetect = useAppStore.getState().detectExecutors
  const detect = vi.fn((id: string) => originalDetect(id))
  const local = vi.spyOn(api.executors, 'detect').mockImplementation(async (executorId, hostId) => {
    const executor = config.executors[executorId]!, host = config.hosts.find(value => value.id === hostId)!
    return { input: { executorId, providerId: executor.providerId, command: executor.command,
      environmentRevision: executorEnvironmentRevision(executor.env), host }, availability: 'available', executable: executor.command }
  })
  const remote = vi.spyOn(api.executors, 'discover').mockImplementation(async hostId => ({ routeHostId: hostId,
    runtimeId: `runtime-${hostId}`, executors: [] }))
  useAppStore.setState({ detectExecutors: detect, hostExecutorInventories: {}, executorDetections: {} })
  await show(); await leaf('local', 'agents')
  expect(local).toHaveBeenCalledWith('codex', 'local')
  expect(remote).not.toHaveBeenCalled()
  local.mockClear(); detect.mockClear()
  await act(async () => [...dom.container.querySelectorAll<HTMLButtonElement>('[aria-label="Executors on this environment"] button')].find(node => !node.closest('[hidden],[inert]') && node.textContent === 'Refresh')!.click())
  expect(detect).toHaveBeenCalledExactlyOnceWith('local')
  expect(local).toHaveBeenCalledExactlyOnceWith('codex', 'local')
  await leaf(J, 'agents')
  expect(remote).toHaveBeenCalledWith(J)
  remote.mockClear(); detect.mockClear()
  await act(async () => [...dom.container.querySelectorAll<HTMLButtonElement>('[aria-label="Executors on this environment"] button')].find(node => !node.closest('[hidden],[inert]') && node.textContent === 'Refresh')!.click())
  expect(detect).toHaveBeenCalledExactlyOnceWith(J)
  expect(remote).toHaveBeenCalledExactlyOnceWith(J)
})


it('access: Apps & access opens the selected Host in the unified page without probing hidden connections', async () => {
  const trust = vi.spyOn(api.hosts, 'creationTrust').mockRejectedValue(new Error('Controlled trust read unavailable'))
  await show(); await leaf(H, 'agents')
  expect(editor().textContent).toContain('Apps & access')
  const access = dom.container.querySelector<HTMLElement>(`[data-host-access="${H}"]`)!
  expect(access.hidden, 'Source trust belongs to the Apps & access facet').toBe(false)
  const original = access.querySelector('button')!
  await act(async () => original.click())
  expect(onPermissions).toHaveBeenCalledExactlyOnceWith(H)
  expect(trust).not.toHaveBeenCalled()
  await leaf(J, 'connection')
  expect(access.hidden).toBe(true)
  await leaf(H, 'agents')
  expect(access.querySelector('button')).toBe(original)
  expect(trust).not.toHaveBeenCalled()
  await leaf(H, 'connection')
  expect(access.hidden).toBe(true)
  expect(dom.container.querySelector('[data-host-access="host-02"]')?.hasAttribute('hidden')).toBe(true)
})

it('connection action: a typed failed check opens its exact original connection without testing or writing', async () => {
  const input = config.hosts.find(host => host.id === H)!
  const check = vi.spyOn(api.hosts, 'check'), trust = vi.spyOn(api.hosts, 'creationTrust')
  useAppStore.setState({ hostChecks: { [H]: { state: 'error', input, result: { input, outcome: 'check-failed', detail: 'Original reader failure' }, detail: 'Original reader failure', observedAt: _historyFixtureEpoch(0, 1, 0) } } })
  await show(); await leaf(H, 'overview')
  expect(editor().textContent).toContain('Original reader failure')
  await dom.click('.remote-overview__connection-action')
  expect(editor().dataset.resourceEditor).toBe(H)
  expect(editor().dataset.hostView).toBe('connection')
  expect(dom.container.querySelector('[data-host-name]')).not.toBeNull()
  expect(check).not.toHaveBeenCalled()
  expect(trust).not.toHaveBeenCalled()
  expect(onSave).not.toHaveBeenCalled()
})


it('keeps an unconfirmed original approval across Host selection and inactive Settings without replay', async () => {
  const input = config.hosts.find(host => host.id === H)!
  const snapshot = { source: { runtimeId: 'source-runtime', publicKey: 'source-key', fingerprint: 'a'.repeat(64) },
    target: { routeHostId: H, authority: { runtimeId: 'target-runtime', publicKey: 'target-key', fingerprint: 'b'.repeat(64) }, sources: [] } }
  const read = vi.spyOn(api.hosts, 'creationTrust').mockResolvedValue(snapshot)
  const approve = vi.spyOn(api.hosts, 'trustCreationSource').mockRejectedValue(new Error('Original response lost'))
  const visit = (id: string, active = true) => dom.render(<HostPermissions active={active} hosts={config.hosts} onNavigate={vi.fn()}
    request={{ section: 'context-access', field: 'host-access', hostId: id }} />)
  await visit(H)
  const access = `[data-settings-host="${H}"] .host-creation-trust:not(.host-message-trust)`
  await dom.click(`${access} input[type="checkbox"]`)
  await dom.click(`${access} .primary-button`)
  expect(approve).toHaveBeenCalledExactlyOnceWith(input, snapshot)
  expect(dom.container.querySelector(access)?.textContent).toContain('Approval result unconfirmed')
  await visit(J)
  expect(dom.container.querySelector(access)?.closest('[hidden]')).not.toBeNull()
  await visit(H, false); await visit(H)
  expect(dom.container.querySelector(access)?.textContent).toContain('Approval result unconfirmed')
  expect(dom.container.querySelector(access)?.textContent).toContain('Original response lost')
  expect(dom.container.querySelector<HTMLInputElement>(`${access} input[type="checkbox"]`)?.checked).toBe(false)
  expect(read.mock.calls.map(([host]) => host.id)).toEqual([H, J])
  expect(approve).toHaveBeenCalledTimes(1)
  expect(onSave).not.toHaveBeenCalled()
})


it('route: the mounted workbench labels the exact configured user, port and binding without borrowing SSH defaults', async () => {
  const other = config.hosts.find(host => host.id === J)!
  if (other.kind !== 'ssh') throw new Error('SSH fixture required')
  const { user: _user, port: _port, runtimeId: _runtimeId, ...inherited } = other
  config = { ...config, hosts: config.hosts.map(host => host.id === J ? inherited : host) }
  useAppStore.setState({ config })
  await show(); await graph(H)
  const node = dom.container.querySelector(`[data-host-node="${H}"]`)!
  await act(async () => node.dispatchEvent(new FocusEvent('focusin', { bubbles: true })))
  const detail = () => document.querySelector('[role="tooltip"]')!
  expect(detail().querySelector('[data-route-user]')?.textContent, 'Configured SSH user is readable on the exact Host focus').toBe('developer')
  expect(detail().querySelector('[data-route-port]')?.textContent).toBe('2222')
  expect(detail().querySelector('[data-route-runtime]')?.textContent).toBe('controlled-bound-runtime')
  await graph(J)
  const adjacent = dom.container.querySelector(`[data-host-node="${J}"]`)!
  await act(async () => adjacent.dispatchEvent(new FocusEvent('focusin', { bubbles: true })))
  expect(detail().querySelector('[data-route-user]')?.textContent).toBe('SSH config')
  expect(detail().querySelector('[data-route-port]')?.textContent).toBe('SSH config')
  expect(detail().querySelector('[data-route-runtime]')?.textContent).toBe('Unconfirmed')
  expect(dom.container.querySelector('.react-flow__background')).toBeNull()
  expect(onSave).not.toHaveBeenCalled()
})

it('provenance: a node shows the original check time and drops a result for an edited route', async () => {
  const input = config.hosts.find(host => host.id === H)!
  const at = _historyFixtureEpoch(1, 0, 0)
  useAppStore.setState({ hostChecks: { [H]: { state: 'ready', input, observedAt: at } } })
  await show(); await graph(H)
  const node = () => dom.container.querySelector(`[data-host-node="${H}"]`)!
  expect(node().querySelector('time')?.getAttribute('datetime')).toBe(new Date(at).toISOString())
  expect(node().textContent).toContain('Ready')
  config = { ...config, hosts: config.hosts.map(host => host.id === H && host.kind === 'ssh' ? { ...host, hostname: 'different-route.invalid' } : host) }
  await act(async () => useAppStore.setState({ config }))
  await show()
  expect(node().querySelector('time')).toBeNull()
  expect(node().textContent).toContain('Not tested')
  expect(node().getAttribute('data-check-state')).toBe('idle')
})
