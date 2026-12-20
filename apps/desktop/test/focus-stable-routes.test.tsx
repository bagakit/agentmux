// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { GlobalFocusSurface } from '../src/renderer/src/components/GlobalFocusSurface'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { applyConfigEdit } from '../src/shared/config-edit'
import { parseFocusProjects } from '../src/shared/focus-project-preferences'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { createWorkspaceLayout } from '@agentmux/layout'
import { desktopSpatialGraph } from '../src/renderer/src/lib/desktop-spatial-state'
import { initializeSpatialControlFixture } from './helpers/spatial-control-owner-fixture'
import { configOwnerFixture } from './helpers/config-owner-fixture'
import { focusScanAction } from './fixtures/focus-scan-actions'
import { executeSettingsControl } from '../src/main/settings-control'
import { createFocusCardViewport, FocusContextCards } from '../src/renderer/src/components/FocusContextCards'
import { agentContextForSession, groupFocusContexts } from '../src/renderer/src/lib/focus-context'
import { currentFocusSourceAccess } from '../src/renderer/src/lib/focus-source-model'
import { FocusGroupHeader, FocusGroupMembers } from '../src/renderer/src/components/FocusGroupHeader'
import { createRef } from 'react'
vi.mock('electron', async () => { const { tmpdir } = await import('node:os'); return { app: { getPath: () => tmpdir() } } })
vi.mock('../src/renderer/src/components/SessionPane', () => ({ SessionPane: () => null }))
const dom = composerDOM()
const key = (id: string) => JSON.stringify(['local', id])
const preference = (id: string) => ({ key: key(id), pinned: true, note: '', color: 'blue' as const, collapsed: null })
async function scene(quiet = false) {
  const workspaces = ['one', 'two', 'three'].map(id => ({ ...composerConfig.workspaces[0]!, id, name: id, path: composerConfig.workspaces[0]!.path + '/' + id }))
  const sessions = workspaces.map(workspace => {
    const state = quiet ? workspace.id === 'two' ? 'running' as const : 'done' as const : 'working' as const
    const status = { state, source: 'native-hook' as const, observedAt: Date.now() }
    return { ...composerSession(workspace.id), workspacePath: workspace.path, status,
      semanticStatus: { ...status, ...(quiet && workspace.id !== 'two' ? { stateEnteredAt: Date.now() - 4 * 86400000 } : {}) } }
  })
  const tabs = Object.fromEntries(workspaces.map(workspace => { const tab = createWorkbenchTab('tab-' + workspace.id, { kind: 'agent', phase: 'attached', regionId: 'r-' + workspace.id, workspaceId: workspace.id, sessionId: workspace.id }); return [tab.id, tab] }))
  useAppStore.setState({ config: { ...composerConfig, workspaces, focus: { recentActivityHours: 48, projects: [preference('one'), preference('two')] } },
    mainSurface: 'agents', sessions, tabs, layouts: Object.fromEntries(workspaces.map(workspace => [workspace.id, createWorkspaceLayout('g-' + workspace.id, ['tab-' + workspace.id])])),
    timelines: {}, agentNames: {}, agentFocus: { execution: { sessionId: null, history: [] }, pmo: { sessionId: null } } })
  vi.spyOn(api.spatial, 'read').mockResolvedValue({ schemaVersion: 1, revision: 1, graph: desktopSpatialGraph(useAppStore.getState(), []) })
  await initializeSpatialControlFixture()
  const save = vi.spyOn(api.config, 'save').mockImplementation(async (next, expected) => {
    parseFocusProjects(next.focus?.projects)
    return applyConfigEdit(useAppStore.getState().config!, expected!, next)
  })
  await dom.render(<GlobalFocusSurface />)
  return { save, before: useAppStore.getState() }
}
function rows() { return [...dom.container.querySelectorAll<HTMLElement>('[data-project-id][data-lane-id]')] }
function button(label: string) { const element = document.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`); expect(element).not.toBeNull(); return element! }
async function click(label: string) { await act(async () => button(label).click()) }

it('the actual Focus consumer persists exact pin order by keyboard and drag without replacing workface or Runs', async () => {
  const { before } = await scene()
  await click('Pinned first')
  expect(rows().map(row => row.dataset.projectId)).toEqual(['one', 'two', 'three'])
  const original = dom.container.querySelector('[data-session-id="one"]')
  await act(async () => button('Reorder pinned project · two').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true })))
  expect(rows().map(row => row.dataset.projectId)).toEqual(['two', 'one', 'three'])
  const transfer = new DataTransfer()
  const drag = (type: string) => { const event = new Event(type, { bubbles: true, cancelable: true }); Object.defineProperty(event, 'dataTransfer', { value: transfer }); return event }
  await act(async () => button('Reorder pinned project · one').dispatchEvent(drag('dragstart')))
  await act(async () => rows()[0]!.dispatchEvent(drag('drop')))
  expect(rows().map(row => row.dataset.projectId)).toEqual(['one', 'two', 'three'])
  expect(dom.container.querySelector('[data-session-id="one"]')).toBe(original)
  for (const field of ['sessions', 'tabs', 'layouts', 'agentFocus', 'agentComposerDrafts'] as const) expect(useAppStore.getState()[field]).toBe(before[field])
})

it('actual project editing retains a failed draft, saves note/color to ConfigOwner and isolates original identity', async () => {
  const { save, before } = await scene()
  await click('Project preferences · one')
  await click('Project appearance')
  const input = document.querySelector<HTMLInputElement>('[aria-label="Project note"]')!
  expect(input).not.toBeNull()
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Daily route')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await click('Project color · violet')
  save.mockRejectedValueOnce(Error('Private disk unavailable'))
  await click('Save project preferences')
  expect(document.querySelector('[data-focus-project-preferences]')?.textContent).toContain('Private disk unavailable')
  expect(input.value).toBe('Daily route')
  await click('Save project preferences')
  expect(useAppStore.getState().config?.focus?.projects?.find(item => item.key === key('one'))).toMatchObject({ pinned: true, note: 'Daily route', color: 'violet' })
  expect(rows()[0]!.dataset.focusProjectColor).toBe('violet')
  expect(rows()[0]!.querySelector('[data-focus-project-note]')?.textContent).toBe('Daily route')
  expect(useAppStore.getState().config?.focus?.projects?.find(item => item.key === key('two'))).toEqual(preference('two'))
  for (const field of ['sessions', 'tabs', 'layouts', 'agentFocus', 'agentComposerDrafts'] as const) expect(useAppStore.getState()[field]).toBe(before[field])
})

it('the public settings owner validates and durably retains project preferences without changing runtime settings', async () => {
  const f = await configOwnerFixture()
  const projects = [preference('one'), { ...preference('one'), key: JSON.stringify(['remote', 'one']), note: 'Other machine', color: 'green' as const }]
  const reply = await executeSettingsControl({ schemaVersion: 5, requestId: 'personal-projects', operation: 'settings.set', key: 'focus.projects', value: JSON.stringify(projects) }, f.owner)
  expect(reply).toMatchObject({ operation: 'settings.set', entry: { key: 'focus.projects', value: JSON.stringify(projects) } })
  expect((await f.disk()).focus?.projects).toEqual(projects)
  expect(f.owner.current.workspaces).toEqual(f.store.validate(f.owner.current).workspaces)
  const saved = await f.bytes()
  for (const invalid of [[projects[0], projects[0]], [{ ...projects[0], color: 'neon' }], [{ ...projects[0], key: 'one' }], [{ ...projects[0], extra: true }]]) {
    await expect(executeSettingsControl({ schemaVersion: 5, requestId: 'invalid-projects', operation: 'settings.set', key: 'focus.projects', value: JSON.stringify(invalid) }, f.owner)).rejects.toThrow()
    expect(await f.bytes()).toBe(saved)
  }
})

it('the actual scan compacts only known old quiet projects, preserves pinned and unknown work and exposes the original search target', async () => {
  const { before } = await scene(true)
  const old = rows().find(row => row.dataset.projectId === 'three')!
  expect(old.dataset.collapsed).toBe('true')
  expect(rows().find(row => row.dataset.projectId === 'one')!.dataset.collapsed).toBeUndefined()
  expect(rows().find(row => row.dataset.projectId === 'two')!.dataset.collapsed).toBeUndefined()
  expect(old.querySelector('.focus-project-lanes__status-rail')?.textContent).toContain('1')
  const slot = old.querySelector<HTMLElement>('[data-focus-card-key]')!
  expect(slot.dataset.focusCardBody).toBe('pending')
  expect(old.querySelector('[data-focus-heat]')?.getAttribute('data-focus-heat')).toBe('cool')
  await click('Expand project · three')
  const card = old.querySelector('[data-session-id="three"]')
  expect(old.dataset.collapsed).toBeUndefined()
  expect(useAppStore.getState().config?.focus?.projects?.find(item => item.key === key('three'))?.collapsed).toBe(false)
  expect(old.querySelector('[data-focus-card-key]')).toBe(slot)
  expect(slot.dataset.focusCardBody).toBe('mounted')
  await click('Collapse project · three')
  expect(old.dataset.collapsed).toBe('true')
  const search = button('Search contexts') as unknown as HTMLInputElement
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'three')
    search.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const result = rows().find(row => row.dataset.projectId === 'three')!
  expect(result.dataset.collapsed).toBeUndefined()
  expect(result.querySelector('[data-session-id="three"]')).toBe(card)
  for (const field of ['sessions', 'tabs', 'layouts', 'agentFocus', 'agentComposerDrafts'] as const) expect(useAppStore.getState()[field]).toBe(before[field])
})

it('new work reopens a previously quiet lane once and completion cannot silently fold it again', async () => {
  await scene(true)
  const old = rows().find(row => row.dataset.projectId === 'three')!
  expect(old.dataset.collapsed).toBe('true')
  const update = async (state: 'working' | 'done') => act(async () => useAppStore.setState(current => ({ sessions: current.sessions.map(session => {
    if (session.id !== 'three' || session.kind !== 'agent') return session
    const status = { state, source: 'native-hook' as const, observedAt: Date.now(), stateEnteredAt: Date.now() }
    return { ...session, status, semanticStatus: status }
  }) })))
  await update('working')
  expect(old.dataset.collapsed).toBeUndefined()
  await update('done')
  expect(old.dataset.collapsed).toBeUndefined()
  expect(old.querySelector('[data-focus-heat]')?.getAttribute('data-focus-heat')).toBe('recent')
})

it('heat changes only presentation while a newer unknown observation cannot be hidden by the old quiet projection', async () => {
  await scene(true)
  await click('Pinned first')
  const old = rows().find(row => row.dataset.projectId === 'three')!, slot = old.querySelector('[data-focus-card-key]')
  expect(old.dataset.collapsed).toBe('true')
  await act(async () => useAppStore.setState(state => ({ sessions: state.sessions.map(session => {
    if (session.id !== 'three' || session.kind !== 'agent') return session
    const { semanticStatus: _unobserved, ...rest } = session
    return { ...rest, status: { state: 'running' as const, source: 'run-process' as const, observedAt: Date.now() } }
  }) })))
  expect(old.dataset.collapsed).toBeUndefined()
  expect(old.querySelector('[data-focus-card-key]')).toBe(slot)
  expect(old.querySelector('[data-focus-heat]')?.getAttribute('data-focus-heat')).toBe('unknown')
  expect(rows().map(row => row.dataset.projectId)).toEqual(['one', 'two', 'three'])
})

it('a bad future visit cannot erase an already confirmed recent visit and hide its exact project', async () => {
  await scene(true)
  const old = rows().find(row => row.dataset.projectId === 'three')!
  expect(old.dataset.collapsed).toBe('true')
  const session = useAppStore.getState().sessions.find(session => session.id === 'three')!
  const identity = { name: 'three', kind: 'agent' as const, providerId: 'codex', hostId: 'local', workspacePath: session.workspacePath }
  await act(async () => useAppStore.setState(state => ({ agentFocus: { ...state.agentFocus, execution: { ...state.agentFocus.execution, history: [
    { sessionId: 'three', focusedAt: Date.now() - 3600000, identity }, { sessionId: 'three', focusedAt: Date.now() + 3600000, identity }
  ] } } })))
  expect(old.dataset.collapsed).toBeUndefined()
  expect(old.querySelector('[data-focus-heat]')?.getAttribute('data-focus-heat')).toBe('warm')
})

it('distinguishes equal delivery names by original Source Runtime, Host and Session', async () => {
  const open = vi.fn(), at = Date.now() - 1000
  const rows = ['east', 'west'].map(runtimeId => ({
    ...agentContextForSession(composerSession('shared'), undefined, 'Same agent', composerConfig.workspaces[0], null),
    id: JSON.stringify(['display', runtimeId, 'shared']), hostId: JSON.stringify(['route', runtimeId]),
    access: { identity: { runtimeId, agentSessionId: 'shared' }, executionHostId: 'original-host',
      locations: [], select() {}, open() {}, refresh() {} }
  }))
  await dom.render(<FocusGroupMembers.Provider value={{ groups: groupFocusContexts(rows), changed: new Set() }}>
    <FocusGroupHeader name="Shared" active project compact={false} identity="Shared" activityAt={at} actions={null}
      delivery={{ at, members: rows.map(context => ({ context, outsideFilter: false })) }} onOpenDelivery={open} />
  </FocusGroupMembers.Provider>)
  await click('Show last delivery · Shared')
  const contributors = [...document.querySelectorAll<HTMLButtonElement>('.focus-delivery-member')]
  expect(contributors.map(item => item.querySelector('small')?.textContent)).toEqual(rows.map(row =>
    [row.workspaceName, row.access.identity.runtimeId, 'original-host', 'shared'].filter(Boolean).join(' · ')))
  await act(async () => contributors[1]!.click())
  expect(open).toHaveBeenCalledWith(rows[1])
  const held = rows[1]!.access.identity
  const current = { ...rows[1]!.access, select: vi.fn() }
  const aliases = new Map([['local-card', current]])
  expect(currentFocusSourceAccess(held, { contexts: [rows[0]!], aliases: new Map() })).toBeUndefined()
  expect(currentFocusSourceAccess(held, { contexts: rows, aliases })).toBeUndefined()
  currentFocusSourceAccess(held, { contexts: [rows[0]!], aliases })?.select()
  expect(current.select).toHaveBeenCalledOnce()
})

it('the original card consumer defers hidden source reads and pauses summary demand while retaining its visited body', async () => {
  const read = vi.fn(async () => {}), laterRead = vi.fn(async () => {})
  const session = composerSession('external')
  const context = { ...agentContextForSession(session, undefined, 'External source', composerConfig.workspaces[0], null),
    access: { identity: { runtimeId: 'original-source', agentSessionId: 'external' }, locations: [], select() {}, open() {}, refresh() {}, readConversation: read } }
  const ref = createRef<HTMLDivElement>(), viewport = createFocusCardViewport()
  const render = (visible: boolean, readConversation = read) => dom.render(<FocusContextCards contexts={[{ ...context, access: { ...context.access, readConversation } }]} viewport={viewport} scrollRef={ref} visible={visible} selectedId={null} goalLinks={new Map()} identities={new Map()} onSelect={() => {}} />)
  await render(false)
  expect(read).not.toHaveBeenCalled()
  expect(dom.container.querySelector('[data-focus-card-body]')?.getAttribute('data-focus-card-body')).toBe('pending')
  await render(true)
  expect(read).toHaveBeenCalledOnce()
  const body = dom.container.querySelector('[data-session-id="external"]')
  expect(body).not.toBeNull()
  await render(false, laterRead)
  expect(laterRead).not.toHaveBeenCalled()
  expect(dom.container.querySelector('[data-session-id="external"]')).toBe(body)
  await render(true, laterRead)
  expect(laterRead).toHaveBeenCalledOnce()
  expect(dom.container.querySelector('[data-session-id="external"]')).toBe(body)
})

it('keeps the position of tied projects when pinned first is turned on and off', async () => {
  await scene()
  await focusScanAction(dom.container, 'Recent deliveries')
  const before = rows().map(row => row.dataset.projectId)
  expect(before).toHaveLength(3)
  await click('Pinned first')
  expect(rows().map(row => row.dataset.projectId)).toEqual(['one', 'two', 'three'])
  await click('Pinned first')
  expect(rows().map(row => row.dataset.projectId)).toEqual(before)
})

it('places newcomers against ordinary projects independently of the pinned clock', async () => {
  const { before } = await scene()
  const now = Date.now()
  const publish = async (ages: number[]) => act(async () => useAppStore.setState({
    config: { ...before.config!, focus: { recentActivityHours: 48, projects: [preference('one')] } },
    sessions: before.sessions.slice(0, ages.length).map((session, index) => {
      const status = { state: 'done' as const, source: 'native-hook' as const, observedAt: now }
      return { ...session, status, semanticStatus: { ...status, stateEnteredAt: now - ages[index]! } }
    })
  }))
  await publish([100, 120])
  await click('Pinned first')
  expect(rows().map(row => row.dataset.projectId)).toEqual(['one', 'two'])
  await publish([100, 70])
  await publish([100, 70, 90])
  expect(rows().map(row => row.dataset.projectId)).toEqual(['one', 'two', 'three'])
  expect(button('Focus actions').hasAttribute('aria-description')).toBe(false)
})

it.each(['list', 'cards'] as const)('keeps the entire %s scan stable until an explicit refresh', async focusTaskLayout => {
  const { before } = await scene()
  // Rebuild the scan after the directory first reported no work.
  if (focusTaskLayout === 'cards') {
    await act(async () => useAppStore.setState({ sessions: [], tabs: {}, layouts: {} }))
    expect(dom.container.querySelector('.focus-project-lanes__rows')).toBeNull()
  }
  const now = Date.now()
  const publish = async (times: number[]) => {
    await act(async () => useAppStore.setState({
      focusTaskLayout, tabs: before.tabs, layouts: before.layouts, config: { ...before.config!, focus: { recentActivityHours: 48, projects: [] } },
      sessions: before.sessions.map((session, index) => {
        const status = { state: 'done' as const, source: 'native-hook' as const, observedAt: now }
        return { ...session, status, semanticStatus: { ...status, stateEnteredAt: now - times[index]! } }
      })
    }))
  }
  const order = () => rows().map(row => row.dataset.projectId)
  await publish([300, 200, 100])
  await focusScanAction(dom.container, 'Recent activity')
  expect(order()).toEqual(['three', 'two', 'one'])
  const original = rows()[1]!
  await act(async () => original.dispatchEvent(new MouseEvent('pointerover', { bubbles: true })))
  await publish([300, 40, 100])
  expect(order()).toEqual(['three', 'two', 'one'])
  await act(async () => original.dispatchEvent(new MouseEvent('pointerout', { bubbles: true })))
  expect(order()).toEqual(['three', 'two', 'one'])
  const target = original.querySelector<HTMLButtonElement>('[data-focus-project-scope-control]')!
  await act(async () => target.focus())
  await publish([30, 200, 100])
  expect(order()).toEqual(['three', 'two', 'one'])
  expect(rows()[1]).toBe(original)
  expect(document.activeElement).toBe(target)
  await act(async () => target.blur())
  await publish([30, 10, 100])
  expect(order()).toEqual(['three', 'two', 'one'])
  expect(button('Focus actions').getAttribute('aria-description')).toContain('Updated project order')
  await focusScanAction(dom.container, 'Refresh card order')
  expect(order()).toEqual(['three', 'two', 'one'])
  await vi.waitFor(() => expect(document.activeElement).toBe(button('Focus actions')))
  await focusScanAction(dom.container, 'Update project order')
  expect(order()).toEqual(['two', 'one', 'three'])
  expect(button('Focus actions').hasAttribute('aria-description')).toBe(false)
  expect(rows()[0]).toBe(original)
  expect(useAppStore.getState().agentFocus).toBe(before.agentFocus)
})

it.each(['list', 'cards'] as const)('omits local badges in %s while keeping remote and unknown hosts distinct', async focusTaskLayout => {
  const { before } = await scene()
  const remote = { id: 'remote', kind: 'ssh' as const, label: 'Build node', hostname: 'build.invalid' }
  await act(async () => useAppStore.setState({
    focusTaskLayout, config: { ...before.config!, hosts: [...before.config!.hosts, remote],
      workspaces: before.config!.workspaces.map(workspace => workspace.id === 'three' ? { ...workspace, hostId: remote.id } : workspace) },
    sessions: before.sessions.map(session => session.id === 'three' && session.kind === 'agent' ? { ...session, hostId: remote.id, control: { ...session.control, hostId: remote.id } } : session)
  }))
  const heading = (id: string) => rows().find(row => row.dataset.projectId === id)!.querySelector('.focus-project-lanes__axis')!
  expect(heading('one').querySelector('strong')?.textContent).toBe('one')
  expect(heading('one').querySelector('[data-host-id]')).toBeNull()
  const badge = () => heading('three').querySelector('[data-host-id="remote"]')
  expect(badge()?.textContent).toContain('Remote')
  expect(badge()?.textContent).toContain(remote.label)
  expect(badge()?.getAttribute('aria-label')).toContain(remote.label)
  await act(async () => useAppStore.setState(state => ({ config: { ...state.config!, hosts: before.config!.hosts } })))
  expect(badge()?.textContent).toContain('Unknown')
  expect(badge()?.textContent).toContain(remote.id)
  expect(heading('one').querySelector('[data-host-id]')).toBeNull()
})

it.each([
  ['list', 'after'], ['cards', 'before'], ['list', 'same project']
] as const)('restores %s project order when newer pre-existing activity arrives after the first visible snapshot (live update: %s)', async (focusTaskLayout, live) => {
  const { before } = await scene()
  await dom.render(null)
  const base = Date.now() - 60_000
  const sessions = before.sessions.map((session, index) => {
    const status = { state: 'done' as const, source: 'native-hook' as const, observedAt: base }
    return { ...session, status, semanticStatus: { ...status, stateEnteredAt: base + [10, 20, 5][index]! } }
  })
  const order = () => rows().map(row => row.dataset.projectId)
  const directory = (retainedTaskActivityAt: number) => ({
    [key('one')]: { hostId: 'local', agentSessionId: 'one', providerId: 'codex', executorId: 'codex',
      workspacePath: sessions[0]!.workspacePath, label: 'One', state: 'active' as const, retainedTaskActivityAt }
  })
  const restored = { focusTaskLayout, sessions, sessionNameMetadata: directory(base + 30) }
  useAppStore.setState(restored)
  await dom.render(<GlobalFocusSurface />)
  expect(order()).toEqual(['one', 'two', 'three'])
  await dom.render(null)
  useAppStore.setState({ ...restored, sessionNameMetadata: {} })
  await dom.render(<GlobalFocusSurface />)
  expect(order()).toEqual(['two', 'one', 'three'])
  const firstProject = rows()[1]
  const advance = async (id: string) => {
    const current = Date.now()
    await act(async () => useAppStore.setState({ sessions: sessions.map(session => session.id !== id ? session :
      { ...session, semanticStatus: { ...session.semanticStatus, stateEnteredAt: current } }) }))
  }
  // The same opening facts must win whether a neighbour goes live before or after the directory responds.
  if (live === 'before') await advance('two')
  if (live === 'same project') {
    await advance('one')
    expect(order()).toEqual(['two', 'one', 'three'])
  }
  await act(async () => useAppStore.setState({ sessionNameMetadata: restored.sessionNameMetadata }))
  expect(order()).toEqual(['one', 'two', 'three'])
  expect(rows()[0]).toBe(firstProject)
  if (live !== 'before') {
    expect(button('Focus actions').hasAttribute('aria-description')).toBe(false)
    if (live === 'same project') return
    await advance('two')
  }
  await act(async () => useAppStore.setState({ sessionNameMetadata: directory(base + 35) }))
  expect(order()).toEqual(['one', 'two', 'three'])
  expect(button('Focus actions').getAttribute('aria-description')).toContain('Updated project order')
  await focusScanAction(dom.container, 'Update project order')
  expect(order()).toEqual(['two', 'one', 'three'])
  expect(rows()[1]).toBe(firstProject)
})
