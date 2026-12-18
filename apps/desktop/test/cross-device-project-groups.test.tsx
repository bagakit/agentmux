import { fixturePath as _hygiene_fixturePath } from "../scripts/lib/fixture-values.mjs"
// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentMuxSpatialStateStore } from '../../../packages/core/src/spatial-state'
import { spaceMountKey } from '../src/shared/space-mount'
import { meshSpaceSourceId } from '../src/shared/mesh-space-source'
import { reopenWorkbenchDocument } from './helpers/reopen-workbench-document'
import { originalGroupId } from '../src/renderer/src/lib/cross-device-project-groups'
import { hideSourceFolderInput, openSourceFolderInput } from '../src/renderer/src/lib/space-mount-view'
import { WorkspaceSidebar } from '../src/renderer/src/components/WorkspaceSidebar'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { fixture, cleanupGroups, group, ids } from './helpers/cross-device-project-groups'
import { readStyleSheet } from './helpers/styles'

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
let root: Root | undefined, container: HTMLDivElement
afterEach(async () => { await act(async () => root?.unmount()); root = undefined; container?.remove(); await cleanupGroups() })
async function mount() {
  const owner = await fixture()
  vi.spyOn(api.git, 'projectIdentity').mockImplementation(async workspaceId => ({ kind: 'known', hostId: workspaceId === 'local-project' ? 'local' : 'farm', repoPath: workspaceId === 'local-project' ? _hygiene_fixturePath("local/shared") : _hygiene_fixturePath("remote/shared"), identities: ['git.example/team/shared'] }))
  vi.spyOn(api.workspaces, 'appearance').mockImplementation(async id => ({ kind: 'directory', icon: `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><text y="12">${id === 'local-project' ? 'L' : 'R'}</text></svg>`)}` }))
  useAppStore.setState({ mainSurface: 'workbench', activeWorkspaceId: 'local-project', collapsedProjectGroups: {}, projectRailOpen: true })
  container = document.createElement('div'); document.body.append(container)
  root = createRoot(container)
  await act(async () => root!.render(createElement(WorkspaceSidebar)))
  return owner
}
function button(label: string) {
  const result = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.getAttribute('aria-label') === label || button.textContent?.trim() === label)
  expect(result, `Actual button ${label} is mounted`).toBeTruthy()
  return result!
}
async function click(element: HTMLElement) { await act(async () => element.click()) }
async function search(value: string) {
  const input = container.querySelector<HTMLInputElement>('[aria-label="Find Spaces"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
describe('actual Space cross-device group interaction', () => {
  it('shows Git associations through the real API consumer and creates a manually chosen group', async () => {
    const owner = await mount()
    await vi.waitFor(() => expect(document.querySelectorAll('.project-association')).toHaveLength(2))
    await click(button('Related projects for Shared project'))
    expect(document.querySelector('[role="dialog"]')).toBeTruthy()
    const name = document.querySelector<HTMLInputElement>('.project-group-dialog__name input')!
    await act(async () => { const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!; setter.call(name, 'Shared across devices'); name.dispatchEvent(new Event('input', { bubbles: true })) })
    const checkboxes = [...document.querySelectorAll<HTMLInputElement>('.project-group-dialog__member input')]
    expect(checkboxes).toHaveLength(2)
    await click(checkboxes.find(checkbox => !checkbox.checked)!)
    await click(button('Create group'))
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull())
    expect((await owner.read())!.graph.projectGroups![0]!.projectIds).toEqual(expect.arrayContaining(ids))
    expect(document.querySelectorAll('[data-project-group-reference]')).toHaveLength(2)
    expect(document.querySelectorAll('[data-project-group-member]')).toHaveLength(2)
    expect(document.querySelector('[data-project-group-member][aria-current="page"]')).toBeTruthy()
    expect(document.querySelectorAll('[data-project-group-reference][aria-current="page"]')).toHaveLength(1)
    expect(document.querySelectorAll('.project-association')).toHaveLength(2)
  })
  it('keeps original folder entries, directly selects the exact original folder and dissolves without moving the original workface', async () => {
    const owner = await mount()
    await act(async () => { await useAppStore.getState().saveProjectGroup(group) })
    const before = useAppStore.getState(), originalTabs = before.tabs, originalLayouts = before.layouts
    const alias = [...document.querySelectorAll<HTMLButtonElement>('[data-project-group-reference]')].find(element => element.dataset.workspaceId === 'remote-project')!
    expect(alias.getAttribute('aria-current')).toBeNull()
    expect(alias.classList.contains('project-rail-row--group-reference')).toBe(false)
    await act(async () => useAppStore.setState({ collapsedProjectGroups: { 'project-group:shared-group': true } }))
    await click(alias)
    expect(useAppStore.getState().collapsedProjectGroups['project-group:shared-group']).toBe(true)
    await act(async () => useAppStore.setState({ collapsedProjectGroups: {} }))
    await vi.waitFor(() => expect(document.querySelector('[data-project-group-member][aria-current="page"]')?.getAttribute('data-project-group-member')).toBe(ids[1]))
    expect(useAppStore.getState().activeWorkspaceId).toBe('remote-project')
    expect(useAppStore.getState().tabs).toEqual(originalTabs)
    expect(useAppStore.getState().layouts['local-project']).toEqual(originalLayouts['local-project'])
    await click(button('Dissolve Shared project'))
    await click(button('Dissolve group'))
    await vi.waitFor(() => expect(document.querySelectorAll('[data-project-group-reference]')).toHaveLength(0))
    expect(document.querySelectorAll('[data-space-folder]')).toHaveLength(2)
    await vi.waitFor(async () => expect((await owner.read())!.graph.projectGroups).toEqual([]))
    expect(useAppStore.getState().activeWorkspaceId).toBe('remote-project')
    expect(useAppStore.getState().tabs).toEqual(originalTabs)
  })
  it('retains unavailable members and distinguishes the group from Git observation failure', async () => {
    await mount()
    await act(async () => { await useAppStore.getState().saveProjectGroup(group) })
    await act(async () => { useAppStore.setState(state => ({ config: { ...state.config!, workspaces: state.config!.workspaces.filter(workspace => workspace.hostId !== 'farm') } })) })
    const member = [...document.querySelectorAll<HTMLButtonElement>('[data-project-group-member]')].find(element => element.dataset.projectGroupMember === ids[1])!
    expect(member.getAttribute('aria-disabled')).toBe('true')
    expect(member.getAttribute('aria-description')).toContain(_hygiene_fixturePath("remote/shared"))
    expect(member.textContent).toContain('Unavailable')
    expect(useAppStore.getState().projectGroups).toEqual([group])
  })
  it('separates host folders, keeps independent disclosure and renders original member icons in overlapping groups', async () => {
    await mount()
    expect(document.querySelector('[aria-label="Project groups"]')).toBeNull()
    expect(document.querySelectorAll('[data-folder-host]')).toHaveLength(2)
    const local = document.querySelector('[data-folder-host="local"]')!
    const remote = document.querySelector('[data-folder-host="farm"]')!
    expect(local.textContent).toContain('This Mac')
    expect(remote.textContent).toContain('Farm machine')
    expect(local.querySelectorAll('[data-space-folder]')).toHaveLength(1)
    expect(remote.querySelectorAll('[data-space-folder]')).toHaveLength(1)
    await click(button('Collapse This Mac'))
    expect(local.querySelectorAll('[data-space-folder]')).toHaveLength(0)
    expect(remote.querySelectorAll('[data-space-folder]')).toHaveLength(1)
    await act(async () => {
      await useAppStore.getState().saveProjectGroup(group)
      await useAppStore.getState().saveProjectGroup({ ...group, groupId: 'second-purpose', name: 'Review queue' })
    })
    expect(document.querySelectorAll('[data-project-group-member]')).toHaveLength(4)
    expect(document.querySelectorAll('[data-project-group-member] .project-rail-row__icon')).toHaveLength(4)
    await click(button('Edit Review queue'))
    expect(document.querySelectorAll('.project-group-dialog__member input:disabled')).toHaveLength(0)
    expect(document.querySelectorAll('.project-group-dialog__member input:checked')).toHaveLength(2)
    expect(document.querySelector('.project-group-dialog')?.textContent).toContain('Also in Shared project')
  })
  it('opens remote folders on the exact host and retains the path after a registration failure', async () => {
    await mount()
    const add = vi.spyOn(api.workspaces, 'add').mockRejectedValueOnce(new Error('Remote temporarily unavailable'))
      .mockResolvedValueOnce({ id: 'new-remote', hostId: 'farm', name: 'new', path: _hygiene_fixturePath("remote/new"), kind: 'folder' })
    await click(button('Open Folder on Farm machine'))
    const input = document.querySelector<HTMLInputElement>('.host-folder-dialog__path input')!
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, _hygiene_fixturePath("remote/new")); input.dispatchEvent(new Event('input', { bubbles: true })) })
    await click(button('Open Folder'))
    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toContain('temporarily unavailable'))
    expect(input.value).toBe(_hygiene_fixturePath("remote/new"))
    expect(useAppStore.getState().activeWorkspaceId).toBe('local-project')
    await click(button('Open Folder'))
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull())
    expect(add).toHaveBeenLastCalledWith({ hostId: 'farm', expectedHost: expect.objectContaining({ id: 'farm' }), path: _hygiene_fixturePath("remote/new") })
    expect(useAppStore.getState().activeWorkspaceId).toBe('new-remote')
    expect(document.querySelector('[data-folder-host="farm"] [data-workspace-id="new-remote"]')).toBeTruthy()
  })
  it('hides the empty Space search message for a group-only search and restores it for no matches', async () => {
    await mount()
    await act(async () => { await useAppStore.getState().saveProjectGroup({ ...group, name: 'Satellite' }) })
    const style = document.createElement('style')
    style.textContent = readStyleSheet('./space-tree.css')
    document.head.append(style)
    try {
      const emptyMessage = () => container.querySelector<HTMLElement>('.space-devices-empty[role="status"]')!
      await search('Satellite')
      expect(container.querySelectorAll('[data-project-group-member]')).toHaveLength(2)
      expect(container.querySelector('.space-devices')!.childElementCount).toBe(0)
      expect(getComputedStyle(emptyMessage()).display).toBe('none')
      await search('No such project')
      expect(container.querySelector('.project-groups')).toBeNull()
      expect(emptyMessage().textContent).toBe('No matches in loaded Spaces')
      expect(getComputedStyle(emptyMessage()).display).not.toBe('none')
    } finally { style.remove() }
  })
  it('omits the device total while filtering and restores it after clearing the search', async () => {
    await mount()
    await act(async () => useAppStore.setState(state => ({ config: { ...state.config!, workspaces: [...state.config!.workspaces,
      { id: 'engine', name: 'Engine', hostId: 'local', kind: 'folder', path: _hygiene_fixturePath('local/engine') }] } })))
    const local = container.querySelector<HTMLElement>('[data-folder-host="local"]')!
    const home = local.querySelector<HTMLButtonElement>('.space-section-label')!
    expect(home.querySelector('small')?.textContent).toBe('2')
    await search('Engine')
    expect(local.querySelectorAll('[data-space-folder]')).toHaveLength(1)
    expect(local.querySelector('[data-workspace-id="engine"]')).toBeTruthy()
    expect(home.disabled).toBe(false)
    expect(home.querySelector('small')).toBeNull()
    await search('')
    expect(home.querySelector('small')?.textContent).toBe('2')
    expect(local.querySelectorAll('[data-space-folder]')).toHaveLength(2)
  })
  it('navigates Project groups by keyboard without opening hidden members or changing the saved fold while searching', async () => {
    await mount()
    await act(async () => { await useAppStore.getState().saveProjectGroup(group) })
    const select = vi.spyOn(useAppStore.getState(), 'selectWorkspace')
    const header = container.querySelector<HTMLButtonElement>('[data-space-nav="space:project-groups"]')!
    const heading = container.querySelector<HTMLButtonElement>('.project-group__heading .project-rail-row')!
    const members = () => [...container.querySelectorAll<HTMLButtonElement>('[data-project-group-member]')]
    async function press(key: string, target: HTMLElement) {
      await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })) })
      expect(document.activeElement).toBe(target)
    }
    header.focus()
    await press('ArrowRight', heading)
    await press('ArrowRight', members()[0]!)
    await press('ArrowLeft', heading)
    await click(heading)
    expect(members()).toHaveLength(0)
    expect(heading.getAttribute('aria-expanded')).toBe('false')
    await press('ArrowLeft', header)
    await search('Farm')
    expect(members().map(item => item.dataset.projectGroupMember)).toEqual([ids[1]])
    expect(heading.querySelector('small')?.textContent).toBe('1')
    header.focus()
    await press('ArrowRight', heading)
    await press('ArrowRight', members()[0]!)
    await press('ArrowLeft', heading)
    await press('ArrowLeft', header)
    await click(heading)
    expect(select).not.toHaveBeenCalled()
    expect(useAppStore.getState().activeWorkspaceId).toBe('local-project')
    await click(members()[0]!)
    expect(useAppStore.getState().activeWorkspaceId).toBe('remote-project')
    await search('')
    expect(members()).toHaveLength(0)
    await click(heading)
    expect(members()).toHaveLength(2)
    expect(select).toHaveBeenCalledExactlyOnceWith('remote-project')
    await search('No such member')
    expect(container.querySelector('.project-groups')).toBeNull()
  })
  it('opens a pinned branch only at a unique Project checkout and keeps the pin recoverable otherwise', async () => {
    await mount()
    const inventory = vi.spyOn(api.git, 'worktrees').mockRejectedValue(new Error('Git inventory unavailable'))
    const local = ids[0]!
    const root = _hygiene_fixturePath('local/shared')
    const review = { id: 'review-tree', name: 'Review', hostId: 'local', repoPath: root, path: _hygiene_fixturePath('local/review'),
      branch: 'review', kind: 'worktree' as const }
    const other = { ...review, id: 'other-tree', path: _hygiene_fixturePath('local/other') }
    const foreign = { ...review, id: 'foreign-tree', path: _hygiene_fixturePath('remote/review'),
      hostId: 'farm', repoPath: _hygiene_fixturePath('remote/shared') }
    const original = useAppStore.getState().config!
    const select = vi.spyOn(useAppStore.getState(), 'selectWorkspace')
    const pin = () => button('review')
    async function openChoices() {
      const row = pin()
      row.focus()
      await act(async () => { row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
      await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).toBeTruthy())
      return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    }
    await act(async () => useAppStore.setState({
      config: { ...original, workspaces: [...original.workspaces, foreign] }, activeWorkspaceId: 'remote-project',
      pinnedItems: { [local]: ['review', 'next'] }, workspaceTool: 'files-branches', toolsOpen: false
    }))
    expect(inventory).toHaveBeenCalledExactlyOnceWith({ workspaceId: 'local-project', expectedResource: { hostId: 'local', workspacePath: root } })
    expect(pin().getAttribute('aria-description')).toContain('No registered worktree')
    pin().focus()
    await act(async () => { pin().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })) })
    expect(document.activeElement).toBe(button('next'))
    expect(document.querySelector('[role="menu"]')).toBeNull()
    const lookup = await openChoices()
    expect(select).not.toHaveBeenCalled()
    expect(useAppStore.getState().activeWorkspaceId).toBe('remote-project')
    expect(lookup.map(item => item.textContent)).toEqual(['Open Branches in Shared project'])
    await click(lookup[0]!)
    await vi.waitFor(() => expect(useAppStore.getState()).toMatchObject({ activeWorkspaceId: 'local-project',
      workspaceGitView: 'branches', workspaceTool: 'git', toolsOpen: true }))
    await act(async () => useAppStore.setState({ config: { ...original, workspaces: [...original.workspaces, foreign, review, other] } }))
    expect(pin().getAttribute('aria-description')).toContain('Choose a worktree')
    expect(pin().getAttribute('aria-haspopup')).toBe('menu')
    const choices = await openChoices()
    expect(select).toHaveBeenCalledTimes(1)
    expect(choices.map(item => item.textContent)).toEqual([review.path, other.path, 'Open Branches in Shared project'])
    await click(choices[1]!)
    expect(useAppStore.getState().activeWorkspaceId).toBe(other.id)
    await act(async () => useAppStore.setState({ config: { ...original, workspaces: [...original.workspaces, foreign, review] } }))
    const detail = pin().getAttribute('aria-description')
    expect(detail).toContain(review.path)
    expect(detail).toContain('Last registered directory')
    expect(pin().hasAttribute('aria-haspopup')).toBe(false)
    expect(pin().disabled).toBe(false)
    await click(pin())
    expect(useAppStore.getState().activeWorkspaceId).toBe(review.id)
    expect(select.mock.calls.map(([id]) => id)).toEqual(['local-project', other.id, review.id])
    await click(button('Unpin next'))
    expect(useAppStore.getState().pinnedItems[local]).toEqual(['review'])
    expect(document.activeElement?.getAttribute('data-space-nav')).toBe(local)
    expect(useAppStore.getState().activeWorkspaceId).toBe(review.id)
  })
  it('keeps the existing remote worktree selected when its group is renamed or its member is selected again', async () => {
    await mount()
    await act(async () => {
      await useAppStore.getState().saveProjectGroup(group)
      useAppStore.setState(state => ({ config: { ...state.config!, workspaces: [...state.config!.workspaces,
        { id: 'remote-worktree', name: 'Review', path: _hygiene_fixturePath("remote/review"), repoPath: _hygiene_fixturePath("remote/shared"), branch: 'review', kind: 'worktree', hostId: 'farm' }] }, activeWorkspaceId: 'remote-worktree' }))
    })
    await click(button('Edit Shared project'))
    await click(button('Save group'))
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull())
    expect(useAppStore.getState().activeWorkspaceId).toBe('remote-worktree')
    await click(document.querySelector<HTMLButtonElement>('[data-project-group-member][aria-current="page"]')!)
    expect(useAppStore.getState().activeWorkspaceId).toBe('remote-worktree')
    await click(document.querySelector<HTMLButtonElement>('[data-project-group] .project-group__heading .project-rail-row')!)
    expect(useAppStore.getState().activeWorkspaceId).toBe('remote-worktree')
  })
  it('keeps the group editor open when a save resolves with unconfirmed durability and no reason', async () => {
    await mount()
    vi.spyOn(useAppStore.getState(), 'saveProjectGroup').mockResolvedValue({ layoutApplied: true, clientStateWritten: true, storageFlushRequested: true, diskDurability: 'unconfirmed', reason: null })
    await click(button('Related projects for Shared project'))
    await click(button('Create group'))
    await vi.waitFor(() => expect(document.querySelector('[role="status"]')?.textContent).toContain('Saving is unconfirmed'))
    expect(document.querySelector('[role="dialog"]')).toBeTruthy()
    expect(button('Retry saving')).toBeTruthy()
  })
  it('keeps the dissolution confirmation open until its exact save is confirmed', async () => {
    await mount()
    await act(async () => { await useAppStore.getState().saveProjectGroup(group) })
    const dissolve = vi.spyOn(useAppStore.getState(), 'dissolveProjectGroup').mockResolvedValue({ layoutApplied: true, clientStateWritten: true, storageFlushRequested: true, diskDurability: 'unconfirmed', reason: null })
    await click(button('Dissolve Shared project'))
    await click(button('Dissolve group'))
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Saving is unconfirmed'))
    expect(button('Retry saving dissolution')).toBeTruthy()
    expect(dissolve).toHaveBeenCalledWith(group.groupId)
  })
})

const reference = { runtimeId: 'studio-runtime', spaceId: 'original-space' }
const hostId = meshSpaceSourceId({ ...reference, domain: 'studio-network', serverId: 'studio-owner',
  peerId: 'a'.repeat(64), daemonPublicKeyB64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=' })
const target = { hostId, reference, zoneId: 'zone-studio', workspaceId: 'local-project' }
const resource = { id: target.workspaceId, name: 'Design', path: '/studio/design', hostId: 'local', kind: 'folder' }
const folder = { target, resource }
const key = spaceMountKey(reference)
const input = { ...folder, drafts: { first: 'keep me' }, memberInputs: { first: { operationId: 'retain-original' } } }

it('groups an opened source folder, hides its entry only here, and reopens the original after a restart', async () => {
  const owner = await mount()
  const config = vi.spyOn(api.config, 'save')
  const source = vi.spyOn(api.spaceMounts, 'call')
  await act(async () => useAppStore.setState({ mountedSpaceInputs: { [key]: input } }))
  const entry = () => container.querySelector<HTMLButtonElement>('[data-device-runtime] .source-folder-projects .project-rail-row')
  async function menu(label: string) {
    expect(entry()).toBeTruthy()
    await act(async () => entry()!.dispatchEvent(new MouseEvent('contextmenu', { button: 2, bubbles: true })))
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => node.textContent === label)
    expect(item, label).toBeDefined()
    await click(item!)
  }
  await menu('Group across devices...')
  const choices = [...document.querySelectorAll<HTMLInputElement>('.project-group-dialog__member input')]
  expect(choices.filter(item => item.checked).map(item => item.closest('label')!.querySelector('strong')!.textContent)).toEqual(['Design'])
  await click(choices.find(item => !item.checked)!)
  await click(button('Create group'))
  await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull())
  const groups = (await owner.read())!.graph.projectGroups!
  expect(groups).toHaveLength(1)
  const sourceId = originalGroupId(reference)
  expect(groups[0]!.projectIds).toEqual(expect.arrayContaining([sourceId, ids[0]]))
  const member = () => [...container.querySelectorAll<HTMLButtonElement>('[data-project-group-member]')].find(el => el.dataset.projectGroupMember === sourceId)!
  await click(member())
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ sourceRuntimeId: reference.runtimeId, zoneId: target.zoneId })
  const before = useAppStore.getState()
  const writes = vi.mocked(api.spatial.commit).mock.calls.length
  await menu('Remove from Project Rail')
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('this device')
  await click(button('Remove view'))
  await vi.waitFor(() => expect(entry()).toBeNull())
  const after = useAppStore.getState()
  expect(after.workbenchSpaceSelection).toBe(before.workbenchSpaceSelection)
  expect(after.tabs).toBe(before.tabs)
  expect(after.layouts).toBe(before.layouts)
  expect(after.projectGroups).toEqual(groups)
  expect(config).not.toHaveBeenCalled()
  expect(source).not.toHaveBeenCalled()
  expect(vi.mocked(api.spatial.commit).mock.calls.length).toBe(writes)
  const saved = useAppStore.persist.getOptions().partialize!(after)
  const reopened = await reopenWorkbenchDocument(saved)
  const restoredGroups = (await new AgentMuxSpatialStateStore(owner.path).read())!.graph.projectGroups!
  expect(restoredGroups).toEqual(groups)
  expect(reopened.mountedSpaceInputs[key]).toMatchObject({ ...input, hiddenFromProjectRail: true })
  await act(async () => {
    useAppStore.setState({ mountedSpaceInputs: reopened.mountedSpaceInputs, projectGroups: restoredGroups })
    useAppStore.getState().openOriginalSpaceLocation({ target }, false)
  })
  expect(entry()).toBeNull()
  await click(member())
  expect(entry()?.textContent).toContain('Design')
  expect(useAppStore.getState().mountedSpaceInputs).toMatchObject({ [key]: input })
  expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ sourceRuntimeId: reference.runtimeId, zoneId: target.zoneId })
  expect(source).not.toHaveBeenCalled()
}, 20000)

it('keeps unrelated source drafts opaque and refuses removal after the confirmed target changed', () => {
  for (const count of [0, 400]) {
    const read = vi.fn()
    const others = Object.fromEntries(Array.from({ length: count }, (_, i) => [String(i), { get drafts() { read(); return {} } }]))
    const value = { ...others, [key]: input }
    const hidden = hideSourceFolderInput(value, folder)
    expect(hideSourceFolderInput(hidden, folder)).toBe(hidden)
    expect(Object.keys(hidden)).toHaveLength(count + 1)
    expect(JSON.stringify(hidden[key]).length - JSON.stringify(input).length).toBeLessThan(40)
    expect(openSourceFolderInput(hidden, target, resource)[key]).toEqual(input)
    expect(read).not.toHaveBeenCalled()
    expect(() => hideSourceFolderInput(value, { target: { ...target, zoneId: 'new-zone' }, resource })).toThrow('changed')
    expect(value[key]).toBe(input)
  }
})
