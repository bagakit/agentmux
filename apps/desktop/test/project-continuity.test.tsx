// @vitest-environment happy-dom
import { act } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { createWorkspaceLayout } from '@agentmux/layout'
import { addProjectTopic, projectTopicZoneId } from '@agentmux/core/spatial-graph'
import type { ProjectLinkChange, ProjectLinks } from '@agentmux/core/control'
import { WorkspaceZonesPanel } from '../src/renderer/src/components/WorkspaceZonesPanel'
import { desktopBindingsFromSpatial, desktopSpatialGraph } from '../src/renderer/src/lib/desktop-spatial-state'
import { api } from '../src/renderer/src/lib/api'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { useAppStore } from '../src/renderer/src/store'
import { directoryIdentity, workspaceZoneId } from '../src/shared/space-addresses'
import { defaultWorktreePath, workspaceProjectId } from '../src/renderer/src/lib/workspace-projects'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { connectWorkbenchCloseApiOwner } from './helpers/workbench-close-api-owner'
import { initializeSpatialControlFixture } from './helpers/spatial-control-owner-fixture'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'

const dom = composerDOM()
const repo = { id: 'repo', name: 'Search', hostId: 'local', path: fixturePath('views/search'), kind: 'folder' as const }
const tree = { ...repo, id: 'tree', name: 'Trial', path: fixturePath('views/trial'), kind: 'worktree' as const, repoPath: repo.path }
const other = { ...repo, id: 'other', name: 'Elsewhere', path: fixturePath('views/elsewhere') }
const spaceId = directoryIdentity(repo.hostId, repo.path)
const otherSpaceId = directoryIdentity(other.hostId, other.path)
const topicId = '23456789ABCD', topicZoneId = projectTopicZoneId(topicId)
const scope = { spaceId, topicZoneId }
const target = { hostId: tree.hostId, zoneId: workspaceZoneId(spaceId, tree.id), workspaceId: tree.id, workspacePath: tree.path, zonePath: tree.path }
const link = { kind: 'workface' as const, target, targetSpaceId: spaceId, share: 'workface' as const }
const secondTarget = { hostId: other.hostId, zoneId: workspaceZoneId(otherSpaceId, other.id), workspaceId: other.id, workspacePath: other.path, zonePath: other.path }
const secondLink = { kind: 'workface' as const, target: secondTarget, targetSpaceId: otherSpaceId, share: 'workface' as const }
const original = { ...scope, revision: 1, links: [] }
const added = { ...scope, revision: 2, links: [link], diskDurability: 'confirmed' as const }
const show = '[aria-label="Linked views"]'
const open = 'button.project-link-target'
const state = useAppStore.getState
const panel = <WorkspaceZonesPanel workspace={repo} onManageWorktrees={vi.fn()}/>
function trialAddButton() {
  return [...dom.container.querySelectorAll<HTMLButtonElement>('.project-linked-view > button:last-child')]
    .find(button => button.parentElement?.textContent?.includes('Trial'))
}

const gitFolder = {
  kind: 'ready' as const, hostId: repo.hostId, workspacePath: repo.path, repoPath: repo.path,
  checkedAt: 1, warnings: [], directories: [{ kind: 'directory' as const, path: repo.path, canonicalPath: repo.path }],
  worktrees: [{ kind: 'main' as const, path: repo.path, branch: 'main', detached: false, aliases: [] }]
}

async function mount(git?: Awaited<ReturnType<typeof api.git.worktrees>>) {
  const observation = vi.spyOn(api.git, 'worktrees')
  if (git) observation.mockResolvedValue(git)
  else observation.mockRejectedValue(new Error('Git observation unavailable'))
  const config = { ...composerConfig, workspaces: [repo, tree, other] }
  useAppStore.setState({ config, activeWorkspaceId: repo.id, layouts: { repo: createWorkspaceLayout('root'), tree: createWorkspaceLayout('trial') },
    tabs: {}, spaceZoneBindings: {}, workbenchSpaceSelection: null, projectViewTrail: [], scratchTopicSnapshots: {}, topicCategories: [], projectGroups: [] })
  const graph = addProjectTopic(desktopSpatialGraph(state(), []), {
    spaceId, sourceZoneId: workspaceZoneId(spaceId, repo.id), title: 'Ranking', topicId, expectedRevision: 1 })
  const bindings = desktopBindingsFromSpatial(graph, config)
  bindings[target.zoneId] = { ...bindings[target.zoneId]!, relations: { ...bindings[target.zoneId]!.relations, [otherSpaceId]: true } }
  useAppStore.setState({ spaceZoneBindings: bindings })
  state().openLauncher({ workspaceId: repo.id, zoneId: topicZoneId, tabGroupId: 'root', reveal: true })
  const choice = state().workbenchSpaceSelection!
  expect(choice).toMatchObject({ spaceId, zoneId: topicZoneId, regionId: expect.any(String) })
  useAppStore.setState({ agentComposerDrafts: { [choice.regionId!]: 'Original unsent input' } })
  const call = vi.spyOn(api.topics, 'call')
  await dom.render(panel)
  return { choice, call }
}

async function mountWithMultipleTargetLocations() {
  const mounted = await mount()
  const first = createWorkbenchTab('linked-first', { kind: 'launcher', workspaceId: tree.id, regionId: 'linked-first-region' })
  first.space = { spaceId, zoneId: target.zoneId }
  const second = createWorkbenchTab('linked-second', { kind: 'launcher', workspaceId: tree.id, regionId: 'linked-second-region' })
  second.space = { spaceId, zoneId: target.zoneId }
  await act(async () => useAppStore.setState(current => ({
    tabs: { ...current.tabs, [first.id]: first, [second.id]: second },
    layouts: { ...current.layouts, [tree.id]: createWorkspaceLayout('linked-group', [first.id, second.id]) }
  })))
  await dom.render(panel)
  return { ...mounted, first, second }
}

async function mountSharedSession() {
  await initializeSpatialControlFixture()
  const mounted = await mount()
  // A presentation key can differ from the Session ID sent to the Core owner.
  const session = { ...composerSession('search-agent'), id: 'search-display', workspacePath: tree.path }
  const sourceId = '3456789ABCDE'
  const zoneId = projectTopicZoneId(sourceId)
  const graph = addProjectTopic(desktopSpatialGraph(state(), []), {
    spaceId, sourceZoneId: target.zoneId, title: 'Indexing', topicId: sourceId, expectedRevision: 1
  })
  const tab = createWorkbenchTab('index-tab', {
    kind: 'agent', phase: 'attached', regionId: 'index-region', workspaceId: tree.id, sessionId: session.id
  })
  tab.space = { spaceId, zoneId }
  await act(async () => useAppStore.setState(current => ({
    spaceZoneBindings: desktopBindingsFromSpatial(graph, current.config!),
    sessions: [...current.sessions, session],
    tabs: { ...current.tabs, [tab.id]: tab },
    layouts: { ...current.layouts, [tree.id]: createWorkspaceLayout('index-group', [tab.id]) }
  })))
  const linked = {
    kind: 'session' as const, targetSpaceId: spaceId, share: 'session' as const,
    target: {
      hostId: session.control.hostId, agentSessionId: session.control.agentSessionId, runId: session.control.run.runId,
      zoneId, tabId: tab.id, regionId: 'index-region', displayWorkspaceId: tree.id, groupId: 'index-group'
    }
  }
  const saved = { ...scope, revision: 2, links: [linked], diskDurability: 'confirmed' as const }
  mounted.call.mockResolvedValueOnce(original).mockResolvedValue(saved)
  await dom.click(show)
  const share = [...dom.container.querySelectorAll('button')].find(button => button.textContent === 'Share Session')!
  await act(async () => share.click())
  expect(mounted.call).toHaveBeenCalledWith('topic.project.link', { ...scope, action: 'add', expectedRevision: 1, link: linked })
  return { ...mounted, session, linked, tab }
}

describe('Project continuity', () => {
  it('remembers only the explicit project view, without navigating or reading links on the cold path', async () => {
    const { choice, call } = await mount()
    expect(state().projectTopicViews).toEqual({})
    await dom.click('.project-zone-views button:first-child')
    expect(state().projectTopicViews).toEqual({ [spaceId]: false })
    await dom.render(null)
    await dom.render(panel)
    expect(dom.container.querySelector('.project-zone-views button:first-child')?.getAttribute('aria-pressed')).toBe('true')
    expect(state().workbenchSpaceSelection).toEqual(choice)
    expect(call).not.toHaveBeenCalled()
  })

  it('links and revisits another saved worktree then returns to the exact draft without duplicating a tab or changing members', async () => {
    const { choice, call } = await mount()
    const before = state()
    const start = vi.spyOn(api.sessions, 'launchAgent')
    const focus = vi.spyOn(state(), 'executeControl')
    call.mockResolvedValueOnce(original).mockResolvedValueOnce(added).mockResolvedValueOnce(added)
      .mockResolvedValueOnce({ ...original, revision: 3, diskDurability: 'confirmed' })
    await dom.click(show)
    expect(call).toHaveBeenCalledWith('topic.project.links', scope)
    expect(dom.container.querySelector('.project-link-list')!.textContent).toContain('Elsewhere')
    const add = trialAddButton()
    expect(add).toBeDefined()
    await act(async () => add!.click())
    expect(call).toHaveBeenCalledWith('topic.project.link', { ...scope, action: 'add', expectedRevision: 1, link })
    expect(focus).not.toHaveBeenCalled()
    await dom.click(open)
    expect(state().workbenchSpaceSelection).toMatchObject({ spaceId, zoneId: target.zoneId })
    await act(async () => { await focus.mock.results[0]!.value })
    expect(state().projectViewTrail).toHaveLength(1)
    await dom.click('.project-view-back')
    await act(async () => { await focus.mock.results[1]!.value })
    expect(state().workbenchSpaceSelection).toEqual(choice)
    expect(focus.mock.calls[1]![0]).toMatchObject({ inputPolicy: 'preserve', target: {
      spaceId, zoneId: topicZoneId, tabId: choice.tabId, regionId: choice.regionId, groupId: choice.groupId } })
    await dom.click(show)
    await dom.click('.project-linked-view > button:last-child')
    expect(call).toHaveBeenCalledWith('topic.project.link', { ...scope, action: 'remove', expectedRevision: 2, link })
    expect(dom.container.querySelector(open)).toBeNull()
    expect(state().agentComposerDrafts).toEqual(before.agentComposerDrafts)
    expect(Object.keys(state().tabs)).toEqual(Object.keys(before.tabs))
    expect(state().sessions).toEqual(before.sessions)
    expect(start).not.toHaveBeenCalled()
    await dom.click('.project-zone-views button:first-child')
    const row = [...dom.container.querySelectorAll<HTMLButtonElement>('[data-zone-id]')].find(entry => entry.dataset.zoneId === target.zoneId)!
    await act(async () => row.click())
    expect(state().workbenchSpaceSelection?.zoneId).toBe(target.zoneId)
  })

  it('retains the original target when confirmation is lost, refreshes without replay and refuses a remapped directory', async () => {
    const { choice, call } = await mount()
    call.mockResolvedValueOnce(original).mockRejectedValueOnce(new Error('Confirmation unavailable')).mockResolvedValueOnce(added)
    const focus = vi.spyOn(state(), 'executeControl')
    await dom.click(show)
    await act(async () => trialAddButton()!.click())
    expect(dom.container.textContent).toContain(tree.path)
    expect(dom.container.textContent).toContain('Confirmation unavailable')
    await act(async () => trialAddButton()!.click())
    expect(call).toHaveBeenCalledTimes(2)
    await dom.click('[aria-label="Refresh links"]')
    expect(call).toHaveBeenLastCalledWith('topic.project.links', scope)
    await act(async () => useAppStore.setState({ config: { ...composerConfig, workspaces: [repo, { ...tree, path: other.path }] } }))
    expect(dom.container.querySelector<HTMLButtonElement>(open)?.disabled).toBe(true)
    await dom.click(open)
    expect(state().workbenchSpaceSelection).toEqual(choice)
    expect(focus).not.toHaveBeenCalled()
  })

  it('shares files through a separate Launcher instead of reusing the target workface', async () => {
    const { choice } = await mount()
    const beforeTabs = state().tabs
    const call = vi.spyOn(api.topics, 'call')
    const originalLinks = { ...original, revision: 1, links: [] }
    const filesLink = { ...link, targetSpaceId: otherSpaceId, share: 'files' as const }
    call.mockResolvedValueOnce({ ...originalLinks, revision: 2, links: [filesLink], diskDurability: 'confirmed' })
    const report = vi.spyOn(state(), 'reportError')
    await dom.click(show)
    await dom.click(open)
    expect(report).not.toHaveBeenCalled()
    expect(state().workbenchSpaceSelection).toMatchObject({ spaceId: otherSpaceId, zoneId: target.zoneId, workspaceId: tree.id })
    const opened = state().workbenchSpaceSelection?.tabId
    expect(opened).toBeDefined()
    expect(opened).not.toBe(choice.tabId)
    expect(Object.keys(state().tabs)).toHaveLength(Object.keys(beforeTabs).length + 1)
    expect(state().tabs[opened!]).toMatchObject({
      workspaceId: tree.id,
      space: { spaceId: otherSpaceId, zoneId: target.zoneId }
    })
    await vi.waitFor(() => expect(state().projectViewTrail).toHaveLength(1))
    await dom.click('.project-view-back')
    await vi.waitFor(() => expect(state().workbenchSpaceSelection).toMatchObject({ ...choice }))
    expect(state().agentComposerDrafts).toEqual({ [choice.regionId!]: 'Original unsent input' })
    expect(state().tabs[choice.tabId!]).toBe(beforeTabs[choice.tabId!])
  })

  it('chooses a confirmed exact workface location before focusing a Zone with multiple Tabs', async () => {
    const { call, first, second } = await mountWithMultipleTargetLocations()
    const focus = vi.spyOn(state(), 'executeControl')
    call.mockResolvedValueOnce({ ...original, revision: 1, links: [link] })
    await dom.click(show)
    await dom.click(open)
    const choices = [...dom.container.querySelectorAll<HTMLButtonElement>('[aria-label="Choose exact workface"] button')]
    expect(choices).toHaveLength(2)
    await act(async () => choices[1]!.click())
    await vi.waitFor(() => expect(focus).toHaveBeenCalledOnce())
    const request = focus.mock.calls[0]![0]
    if (request.operation !== 'focus' || request.target.kind !== 'space') throw new Error('Expected a Space focus')
    expect(request.target).toMatchObject({
      tabId: second.id, groupId: 'linked-group', regionId: 'linked-second-region', displayWorkspaceId: tree.id
    })
    expect(request.target.tabId).not.toBe(first.id)
  })

  it('invalidates an open exact-location picker when its link is removed before selection', async () => {
    const { call } = await mountWithMultipleTargetLocations()
    const focus = vi.spyOn(state(), 'executeControl')
    call.mockResolvedValueOnce({ ...original, revision: 1, links: [link] })
      .mockResolvedValueOnce({ ...original, revision: 2, links: [] })
    await dom.click(show)
    await dom.click(open)
    expect(dom.container.querySelector('[aria-label="Choose exact workface"]')).not.toBeNull()
    await dom.click('button[title="Remove this link and keep the view"]')
    await vi.waitFor(() => expect(call).toHaveBeenCalledWith('topic.project.link', {
      ...scope, action: 'remove', expectedRevision: 1, link
    }))
    expect(dom.container.querySelector('[aria-label="Choose exact workface"]')).toBeNull()
    expect(focus).not.toHaveBeenCalled()
  })

  it.each([
    { name: 'first then second', order: [0, 1] as const },
    { name: 'second then first', order: [1, 0] as const }
  ])('keeps trail.from stable after a late focus receipt when arriving $name', async ({ order }) => {
    const { choice, call } = await mount()
    type ExecuteControl = ReturnType<typeof state>['executeControl']
    const originalFocus = state().executeControl
    const focus = vi.spyOn(state(), 'executeControl')
    const releases: (() => void)[] = []
    focus.mockImplementation(async (...args: Parameters<ExecuteControl>) => {
      const result = await originalFocus(...args)
      await new Promise<void>(resolve => releases.push(resolve))
      return result
    })
    call.mockResolvedValue({ ...original, revision: 1, links: [link, secondLink] })
    await dom.click(show)

    const links = [...dom.container.querySelectorAll<HTMLButtonElement>('button.project-link-target')]
    await act(async () => links[order[0]]!.click())
    await vi.waitFor(() => expect(releases).toHaveLength(1))
    expect(state().projectViewTrail).toHaveLength(1)
    expect(state().projectViewTrail[0]!.from).toMatchObject(choice)

    await dom.click('.project-view-back')
    await vi.waitFor(() => expect(releases).toHaveLength(2))
    expect(state().projectViewTrail).toEqual([])
    expect(state().workbenchSpaceSelection).toMatchObject(choice)

    await dom.render(panel)
    await vi.waitFor(() => expect(dom.container.querySelector('[aria-label="Linked views"]')).not.toBeNull())
    const linkedViews = dom.container.querySelector<HTMLButtonElement>('[aria-label="Linked views"]')
    if (linkedViews?.getAttribute('aria-expanded') !== 'true') await dom.click(show)
    const nextLinks = [...dom.container.querySelectorAll<HTMLButtonElement>('button.project-link-target')]
    await act(async () => nextLinks[order[1]]!.click())
    await vi.waitFor(() => expect(releases).toHaveLength(3))
    expect(state().projectViewTrail).toHaveLength(1)
    expect(state().projectViewTrail[0]!.from).toMatchObject(choice)
    expect(state().projectViewTrail[0]!.to).toBe(order[1] === 0 ? target.zoneId : secondTarget.zoneId)

    releases[0]!()
    await act(async () => { await Promise.resolve() })
    expect(state().projectViewTrail).toHaveLength(1)
    expect(state().projectViewTrail[0]!.to).toBe(order[1] === 0 ? target.zoneId : secondTarget.zoneId)

    releases[1]!()
    await act(async () => { await Promise.resolve() })
    expect(state().projectViewTrail).toHaveLength(1)
    expect(state().projectViewTrail[0]!.to).toBe(order[1] === 0 ? target.zoneId : secondTarget.zoneId)

    releases[2]!()
    await act(async () => { await Promise.resolve() })
    expect(state().projectViewTrail).toHaveLength(1)
    expect(state().projectViewTrail[0]!.to).toBe(order[1] === 0 ? target.zoneId : secondTarget.zoneId)
  })

  it('shows one original Session in a new Topic Tab and closes just that view', async () => {
    const { choice, session, linked, tab } = await mountSharedSession()
    const start = vi.spyOn(api.sessions, 'launchAgent')
    const stop = vi.spyOn(api.sessions, 'stop')
    const control = vi.spyOn(state(), 'executeControl')
    const before = state()
    await dom.click('.project-session-add')
    await act(async () => { await control.mock.results[0]!.value })
    expect(control).toHaveBeenCalledOnce()
    expect(control.mock.calls[0]![0]).toMatchObject({
      operation: 'agent.open', content: { kind: 'agent-session', agentSessionId: session.control.agentSessionId },
      destination: { spaceId, zoneId: topicZoneId, displayWorkspaceId: choice.workspaceId, groupId: choice.groupId, newTab: true },
      focus: true
    })
    const here = state().workbenchSpaceSelection!
    expect(here).toMatchObject({ ...choice, tabId: expect.any(String), regionId: expect.any(String) })
    expect(here.tabId).not.toBe(choice.tabId)
    expect(here.regionId).not.toBe(linked.target.regionId)
    expect(state().tabs[tab.id]).toEqual(tab)
    expect(state().tabs[here.tabId!]!.regions[here.regionId!]).toMatchObject({ kind: 'agent', phase: 'attached', sessionId: session.id })
    const occurrences = () => desktopSpatialGraph(state(), []).regions.filter(region => region.agentSessionId === session.control.agentSessionId)
    expect(occurrences().map(region => region.regionId).sort()).toEqual([linked.target.regionId, here.regionId!].sort())
    for (const region of occurrences()) expect(region).toMatchObject({
      runId: session.control.run.runId, execution: { hostId: session.hostId, cwd: session.workspacePath }
    })
    const owner = await connectWorkbenchCloseApiOwner()
    try {
      await act(async () => {
        const approved = await state().prepareWorkbenchClose({
          target: { kind: 'tab-occurrence', displayWorkspaceId: here.workspaceId, groupId: here.groupId!, tabId: here.tabId! },
          keepAgentSessions: true
        })
        expect(approved.plan.projection.resources).toEqual([])
        await state().closeTab(here.workspaceId, here.groupId!, here.tabId!, { keepAgentSessions: true, approved })
        // The preview client cannot acknowledge Desktop user-state durability.
        const { operation } = await api.workbenchClose.call('space.close.inspect', { operationId: approved.operationId })
        expect(operation?.clientProjection).toMatchObject({ applied: true, removedRegions: [here.regionId], retainedRegions: [] })
        expect(operation?.spatialContribution.save?.diskDurability).toBe('confirmed')
      })
    } finally { await owner.dispose() }
    expect(occurrences()).toEqual([expect.objectContaining({ regionId: linked.target.regionId, runId: session.control.run.runId })])
    expect(state().sessions).toEqual(before.sessions)
    expect(state().tabs[tab.id]).toEqual(tab)
    expect(state().agentComposerDrafts[choice.regionId!]).toBe('Original unsent input')
    expect(start).not.toHaveBeenCalled()
    expect(stop).not.toHaveBeenCalled()
  })

  it.each(['Host', 'Run', 'Session', 'location', 'link'])('keeps both workfaces unchanged after the saved %s changes', async changed => {
    const { session, call } = await mountSharedSession()
    const control = vi.spyOn(state(), 'executeControl')
    if (changed === 'link') call.mockResolvedValue({ ...original, revision: 3 })
    else if (changed === 'location') await act(async () => useAppStore.setState(current => ({
      layouts: { ...current.layouts, [tree.id]: createWorkspaceLayout('other-group', ['index-tab']) }
    })))
    else await act(async () => useAppStore.setState(current => ({
      sessions: current.sessions.map(item => item !== session ? item : { ...session, control: { ...session.control,
        ...(changed === 'Host' ? { hostId: 'foreign' } : changed === 'Run' ? { run: { runId: 'later' } } : { agentSessionId: 'another' }) } })
    })))
    const before = state()
    await dom.click('.project-session-add')
    expect(control).not.toHaveBeenCalled()
    expect(state().tabs).toBe(before.tabs)
    expect(state().workbenchSpaceSelection).toBe(before.workbenchSpaceSelection)
    expect(dom.container.querySelector('.project-link-list [role=status]')!.textContent).toContain('Refresh links')
  })

  it('refuses a Run rotation while saving the shared view intent before any new Region is persisted', async () => {
    const { session } = await mountSharedSession()
    const before = state()
    const control = vi.spyOn(state(), 'executeControl')
    let rotated = false
    vi.mocked(api.ui.requestStorageFlush).mockImplementation(async () => {
      if (rotated || before.spatialRequests === state().spatialRequests) return
      rotated = true
      useAppStore.setState(current => ({ sessions: current.sessions.map(item => item !== session ? item :
        { ...session, control: { ...session.control, run: { runId: 'replacement' } } }) }))
    })
    await dom.click('.project-session-add')
    await act(async () => { await control.mock.results[0]!.value })
    expect(rotated).toBe(true)
    expect(state().tabs).toBe(before.tabs)
    expect(state().layouts).toBe(before.layouts)
    expect(state().workbenchSpaceSelection).toEqual(before.workbenchSpaceSelection)
    expect(desktopSpatialGraph(state(), []).regions.filter(region => region.agentSessionId === session.control.agentSessionId)).toHaveLength(1)
    expect(dom.container.querySelector('.project-link-list [role=status]')!.textContent).toContain('Refresh links')
  })

  it('opens the saved Session occurrence with expected identity and rejects a changed Run', async () => {
    const { call, choice } = await mount()
    const linkedSession = composerSession('linked-session')
    const linkedTab = createWorkbenchTab('linked-tab', {
      kind: 'agent', phase: 'attached', regionId: 'linked-region', workspaceId: tree.id, sessionId: linkedSession.id
    })
    linkedTab.space = { spaceId, zoneId: target.zoneId }
    await act(async () => useAppStore.setState(current => ({
      sessions: [...current.sessions, linkedSession],
      tabs: { ...current.tabs, [linkedTab.id]: linkedTab },
      layouts: { ...current.layouts, [tree.id]: createWorkspaceLayout('linked-group', [linkedTab.id]) }
    })))
    await dom.render(panel)
    const link = {
      kind: 'session' as const,
      targetSpaceId: spaceId,
      share: 'session' as const,
      target: {
        hostId: linkedSession.control.hostId, agentSessionId: linkedSession.id, runId: linkedSession.control.run.runId,
        zoneId: target.zoneId, tabId: linkedTab.id, regionId: 'linked-region', displayWorkspaceId: tree.id, groupId: 'linked-group'
      }
    }
    call.mockResolvedValue({ ...scope, revision: 1, links: [link] })
    await dom.click(show)
    await dom.click('button.project-link-target')
    await vi.waitFor(() => expect(state().workbenchSpaceSelection).toMatchObject({
      spaceId, zoneId: target.zoneId, workspaceId: tree.id, tabId: linkedTab.id, regionId: 'linked-region'
    }))
    await vi.waitFor(() => expect(state().projectViewTrail).toHaveLength(1))
    await dom.click('.project-view-back')
    await vi.waitFor(() => expect(state().workbenchSpaceSelection).toMatchObject({ ...choice }))
    await dom.click(show)

    const report = vi.spyOn(state(), 'reportError').mockImplementation(() => {})
    await act(async () => useAppStore.setState(current => ({
      sessions: current.sessions.map(session => session.kind === 'agent' && session.id === linkedSession.id
        ? { ...session, control: { ...session.control, run: { runId: 'changed-run' } } }
        : session)
    })))
    await dom.click('button.project-link-target')
    expect(report).toHaveBeenCalledWith(expect.objectContaining({
      message: expect.stringContaining('shared Session occurrence changed')
    }))
  })

  it('rejects a Session link when its Run rotates during focus application', async () => {
    await mount()
    const linkedSession = composerSession('rotating-session')
    const linkedTab = createWorkbenchTab('rotating-tab', {
      kind: 'agent', phase: 'attached', regionId: 'rotating-region', workspaceId: tree.id, sessionId: linkedSession.id
    })
    linkedTab.space = { spaceId, zoneId: target.zoneId }
    await act(async () => useAppStore.setState(current => ({
      sessions: [...current.sessions, linkedSession],
      tabs: { ...current.tabs, [linkedTab.id]: linkedTab },
      layouts: { ...current.layouts, [tree.id]: createWorkspaceLayout('rotating-group', [linkedTab.id]) }
    })))
    const originalFocusRegion = state().focusRegion
    const rotate = vi.spyOn(state(), 'focusRegion').mockImplementation((workspaceId, tabId, regionId, cause, groupId) => {
      originalFocusRegion(workspaceId, tabId, regionId, cause, groupId)
      act(() => useAppStore.setState(current => ({ sessions: current.sessions.map(session => session.kind === 'agent' && session.id === linkedSession.id
        ? { ...session, control: { ...session.control, run: { runId: 'rotated-run' } } } : session) })))
    })
    await act(async () => {
      const result = await state().executeControl({
        schemaVersion: 5, requestId: 'project-continuity-run-rotation', operation: 'focus', inputPolicy: 'preserve',
        target: { kind: 'space', spaceId, zoneId: target.zoneId, tabId: linkedTab.id, regionId: 'rotating-region',
          displayWorkspaceId: tree.id, groupId: 'rotating-group' },
        expectedAgentSessionId: linkedSession.id, expectedAgentHostId: linkedSession.control.hostId
      }, undefined, { expectedAgentRunId: linkedSession.control.run.runId })
      if (result.operation !== 'focus') throw new Error('Expected a focus receipt')
      expect(result.navigation.state).toBe('unconfirmed')
      expect(result.issues.some(issue => issue.code === 'AGENT_LOCATION_CHANGED')).toBe(true)
      expect(rotate).toHaveBeenCalledOnce()
    })
  })

  it('finds Topics from an ordinary Worktree and returns to its exact workface', async () => {
    await mount()
    const worktreeTopicId = '3456789ABCDE'
    const graph = addProjectTopic(desktopSpatialGraph(state(), []), {
      spaceId, sourceZoneId: target.zoneId, title: 'Trial Topic', topicId: worktreeTopicId, expectedRevision: 1
    })
    await act(async () => useAppStore.setState(current => ({
      spaceZoneBindings: desktopBindingsFromSpatial(graph, current.config!)
    })))
    await act(async () => {
      state().prepareWorkbenchLayout(tree.id)
      expect(state().openLauncher({
        workspaceId: tree.id, displayWorkspaceId: tree.id, zoneId: target.zoneId,
        targetSpaceId: spaceId, reveal: true
      })).toEqual(expect.any(String))
    })
    expect(state().workbenchSpaceSelection).toMatchObject({ spaceId, zoneId: target.zoneId, workspaceId: tree.id })
    await dom.render(<WorkspaceZonesPanel workspace={tree} onManageWorktrees={vi.fn()} />)
    expect(dom.container.textContent).toContain('Topics using this Worktree')
    expect(dom.container.textContent).toContain('Open Topic Trial Topic')
    await dom.click('button.project-link-target')
    await vi.waitFor(() => expect(state().workbenchSpaceSelection).toMatchObject({
      spaceId, zoneId: projectTopicZoneId(worktreeTopicId), workspaceId: tree.id
    }))
    expect(state().projectViewTrail).toHaveLength(1)
    await dom.click('.project-view-back')
    await vi.waitFor(() => expect(state().workbenchSpaceSelection).toMatchObject({ spaceId, zoneId: target.zoneId, workspaceId: tree.id }))
  })

  it('offers every Topic position from its directory and refuses a position removed while choosing', async () => {
    const { choice } = await mount()
    const directoryZoneId = workspaceZoneId(spaceId, repo.id)
    await act(async () => {
      state().openLauncher({ workspaceId: repo.id, zoneId: topicZoneId, reveal: true })
    })
    const second = state().workbenchSpaceSelection!
    expect(second.tabId).not.toBe(choice.tabId)
    await act(async () => {
      state().openLauncher({ workspaceId: repo.id, zoneId: directoryZoneId, reveal: true })
    })
    const directory = state().workbenchSpaceSelection!
    expect(directory.zoneId).toBe(directoryZoneId)
    const focus = vi.spyOn(state(), 'executeControl')
    const report = vi.spyOn(state(), 'reportError')
    const tabs = Object.keys(state().tabs)
    await dom.click(open)
    const positions = [...dom.container.querySelectorAll<HTMLButtonElement>('[aria-label="Choose exact workface"] button')]
    expect(positions).toHaveLength(2)
    expect(focus).not.toHaveBeenCalled()
    expect(state().workbenchSpaceSelection).toEqual(directory)
    const removed = positions.find(button => button.textContent?.includes(second.regionId!))!
    const kept = positions.find(button => button.textContent?.includes(choice.regionId!))!
    await act(async () => useAppStore.setState({
      layouts: { ...state().layouts, [repo.id]: createWorkspaceLayout('root', [choice.tabId!, directory.tabId!]) }
    }))
    await act(async () => removed.click())
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('location changed') }))
    expect(focus).not.toHaveBeenCalled()
    expect(state().workbenchSpaceSelection).toEqual(directory)
    await act(async () => kept.click())
    await vi.waitFor(() => expect(state().workbenchSpaceSelection).toEqual(choice))
    expect(state().agentComposerDrafts[choice.regionId!]).toBe('Original unsent input')
    await dom.click('.project-view-back')
    await vi.waitFor(() => expect(state().workbenchSpaceSelection).toEqual(directory))
    expect(Object.keys(state().tabs)).toEqual(tabs)
  })

  it.each([
    ['ordinary folder', { ...gitFolder, kind: 'not-a-git-repository' as const }],
    ['foreign Host', { ...gitFolder, hostId: 'foreign' }],
    ['other Workspace', { ...gitFolder, workspacePath: other.path }],
    ['nested folder', { ...gitFolder, repoPath: other.path, worktrees: [{ ...gitFolder.worktrees[0]!, path: other.path }] }],
    ['bare repository', { ...gitFolder, worktrees: [{ ...gitFolder.worktrees[0]!, kind: 'bare' as const, branch: null }] }]
  ] satisfies [string, Awaited<ReturnType<typeof api.git.worktrees>>][])('does not offer a Worktree trial for the %s observation', async (_, observation) => {
    const { call } = await mount(observation)
    call.mockResolvedValue(original)
    await dom.click(show)
    expect(dom.container.querySelector('.project-link-list')!.textContent).not.toContain('Start independent Worktree trial')
  })

  it('keeps a trial draft without dispatching to a folder after it leaves the Git inventory', async () => {
    const { call } = await mount(gitFolder)
    call.mockResolvedValue(original)
    const create = vi.spyOn(api.workspaces, 'createZoneResource')
    await dom.click(show)
    await dom.click('.project-link-list > button')
    vi.mocked(api.git.worktrees).mockResolvedValueOnce({ ...gitFolder, kind: 'not-a-git-repository' })
    await dom.click('[aria-label="Refresh Zone Git metadata"]')
    await dom.click('.project-worktree-trial button[type="submit"]')
    expect(create).not.toHaveBeenCalled()
    expect(dom.container.querySelector<HTMLInputElement>('[aria-label="Trial branch"]')!.value).toBe('trial/ranking')
    expect(dom.container.querySelector('.project-link-issue')!.textContent).toContain('Refresh directories and worktrees')
  })

  it.each([repo.path, fixturePath('views/physical-search')])('opens a trial once from a registered Git folder without repoPath at %s and returns to the saved Worktree Tab, Region and draft', async repoPath => {
    const { call, choice } = await mount({
      ...gitFolder, repoPath, directories: [{ ...gitFolder.directories[0]!, canonicalPath: repoPath }],
      worktrees: [{ ...gitFolder.worktrees[0]!, path: repoPath, aliases: repoPath === repo.path ? [] : [repo.path] }]
    })
    expect(api.git.worktrees).toHaveBeenCalledWith({
      workspaceId: repo.id, expectedResource: { hostId: repo.hostId, workspacePath: repo.path }
    })
    const createdPath = defaultWorktreePath(repoPath, 'trial/ranking')
    const createdWorkspace = { ...tree, id: 'created-tree', name: 'Created trial', repoPath, path: createdPath, branch: 'trial/ranking' }
    const createdConfig = { ...composerConfig, workspaces: [repo, tree, other, createdWorkspace] }
    const graph = desktopSpatialGraph(state(), [])
    vi.spyOn(api.spatial, 'read').mockResolvedValue({ schemaVersion: 1, revision: 1, graph })
    vi.spyOn(api.spatial, 'commit').mockImplementation(async input => ({
      schemaVersion: 1, revision: input.expectedRevision + 1, graph: input.graph
    }))
    const create = vi.spyOn(api.workspaces, 'createZoneResource').mockResolvedValue({
      config: createdConfig,
      workspace: createdWorkspace,
      resource: { projectId: workspaceProjectId(repo), sourceWorkspaceId: repo.id, hostId: repo.hostId,
        path: createdPath, workspaceId: createdWorkspace.id, kind: 'worktree', branch: createdWorkspace.branch }
    })
    let saved: ProjectLinks = original
    call.mockImplementation(async (method, params) => {
      if (method === 'topic.project.links') return saved
      const change = params as ProjectLinkChange
      saved = { ...scope, revision: change.expectedRevision + 1, links: [change.link] }
      return { ...saved, diskDurability: 'confirmed' as const }
    })

    await dom.click(show)
    const start = [...dom.container.querySelectorAll<HTMLButtonElement>('button')]
      .find(button => button.textContent === 'Start independent Worktree trial')
    expect(start).toBeDefined()
    await act(async () => start!.click())
    const submit = () => dom.container.querySelector<HTMLButtonElement>('.project-worktree-trial button[type="submit"]')!
    await act(async () => submit().click())

    expect(create).toHaveBeenCalledWith({
      spaceId,
      resource: {
        kind: 'worktree',
        projectId: workspaceProjectId(repo),
        sourceWorkspaceId: repo.id,
        path: createdPath,
        branch: 'trial/ranking',
        createBranch: true
      }
    })
    expect(state().config?.workspaces).toContainEqual(createdWorkspace)
    expect(state().workbenchSpaceSelection).toMatchObject({ spaceId, zoneId: expect.any(String) })
    expect(state().workbenchSpaceSelection?.zoneId).not.toBe(topicZoneId)
    expect(state().projectViewTrail).toHaveLength(1)
    const trial = state().workbenchSpaceSelection!
    expect(trial).toMatchObject({ workspaceId: createdWorkspace.id, tabId: expect.any(String), regionId: expect.any(String) })
    const tabs = Object.keys(state().tabs)
    const sessions = state().sessions
    const launch = vi.spyOn(api.sessions, 'launchAgent')
    await act(async () => useAppStore.setState({
      agentComposerDrafts: { ...state().agentComposerDrafts, [trial.regionId!]: 'Trial notes' }
    }))
    for (let visit = 0; visit < 2; visit++) {
      await dom.click('.project-view-back')
      await vi.waitFor(() => expect(state().workbenchSpaceSelection).toEqual(choice))
      await dom.click(show)
      await dom.click(open)
      await vi.waitFor(() => expect(state().workbenchSpaceSelection).toEqual(trial))
      expect(Object.keys(state().tabs)).toEqual(tabs)
      expect(state().agentComposerDrafts[trial.regionId!]).toBe('Trial notes')
      expect(state().agentComposerDrafts[choice.regionId!]).toBe('Original unsent input')
    }
    expect(saved.links).toEqual([expect.objectContaining({ kind: 'workface', share: 'workface',
      target: expect.objectContaining({ workspaceId: createdWorkspace.id, zoneId: trial.zoneId, zonePath: createdPath }) })])
    expect(create).toHaveBeenCalledOnce()
    expect(state().sessions).toEqual(sessions)
    expect(launch).not.toHaveBeenCalled()
  })

  it('continues a retained Worktree registration without creating a second Worktree', async () => {
    await mount()
    await act(async () => useAppStore.setState({
      config: { ...composerConfig, workspaces: [{ ...repo, repoPath: repo.path }, tree, other] }
    }))
    const retainedPath = defaultWorktreePath(repo.path, 'trial/ranking')
    const createdWorkspace = { ...tree, id: 'created-tree', name: 'Created trial', path: retainedPath, branch: 'trial/ranking' }
    const createdConfig = { ...composerConfig, workspaces: [{ ...repo, repoPath: repo.path }, tree, other, createdWorkspace] }
    const graph = desktopSpatialGraph(state(), [])
    vi.spyOn(api.spatial, 'read').mockResolvedValue({ schemaVersion: 1, revision: 1, graph })
    vi.spyOn(api.spatial, 'commit').mockImplementation(async input => ({
      schemaVersion: 1, revision: input.expectedRevision + 1, graph: input.graph
    }))
    const create = vi.spyOn(api.workspaces, 'createZoneResource').mockResolvedValueOnce({
      config: composerConfig,
      workspace: null,
      resource: { projectId: workspaceProjectId({ ...repo, repoPath: repo.path }), sourceWorkspaceId: repo.id, hostId: repo.hostId, path: createdWorkspace.path,
        workspaceId: null, kind: 'worktree', branch: createdWorkspace.branch ?? null },
      issue: { code: 'WORKTREE_REGISTRATION_UNCONFIRMED', message: 'Workspace registration unavailable' }
    }).mockResolvedValueOnce({
      config: createdConfig,
      workspace: createdWorkspace,
      resource: { projectId: workspaceProjectId({ ...repo, repoPath: repo.path }), sourceWorkspaceId: repo.id, hostId: repo.hostId, path: createdWorkspace.path,
        workspaceId: createdWorkspace.id, kind: 'worktree', branch: createdWorkspace.branch ?? null }
    })
    const call = vi.spyOn(api.topics, 'call').mockImplementation(async (method, params) => method === 'topic.project.links'
      ? original
      : { ...scope, revision: (params as { expectedRevision: number }).expectedRevision + 1,
        links: [(params as { link: unknown }).link as never], diskDurability: 'confirmed' as const })
    await dom.click(show)
    const start = [...dom.container.querySelectorAll<HTMLButtonElement>('button')]
      .find(button => button.textContent === 'Start independent Worktree trial')
    expect(start).toBeDefined()
    await act(async () => start!.click())
    const submit = () => dom.container.querySelector<HTMLButtonElement>('.project-worktree-trial button[type="submit"]')!
    await act(async () => submit().click())
    expect(create).toHaveBeenCalledTimes(1)
    expect(dom.container.textContent).toContain('Workspace registration unavailable')
    await act(async () => submit().click())
    expect(create).toHaveBeenCalledTimes(2)
    expect(create.mock.calls[1]![0]).toEqual({
      spaceId,
      resource: {
        kind: 'worktree',
        projectId: workspaceProjectId({ ...repo, repoPath: repo.path }),
        sourceWorkspaceId: repo.id,
        path: retainedPath,
        branch: 'trial/ranking',
        createBranch: false,
        registerExisting: true
      }
    })
    expect(call).toHaveBeenCalledWith('topic.project.link', expect.objectContaining({
      action: 'add', link: expect.objectContaining({ kind: 'workface', share: 'workface',
        target: expect.objectContaining({ workspaceId: createdWorkspace.id, zonePath: retainedPath }) })
    }))
    expect(state().config?.workspaces).toContainEqual(createdWorkspace)
    expect(state().projectViewTrail).toHaveLength(1)
    expect(state().workbenchSpaceSelection).toMatchObject({
      spaceId,
      zoneId: expect.any(String)
    })
    expect(state().workbenchSpaceSelection?.zoneId).not.toBe(topicZoneId)
  })
})
