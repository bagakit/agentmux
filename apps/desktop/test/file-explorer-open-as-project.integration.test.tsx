const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
// @vitest-environment happy-dom
import { act } from 'react'
import { reopenWorkbenchDocument } from './helpers/reopen-workbench-document'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFileTreeGeometry } from './helpers/file-tree-geometry'
import { deferred } from './helpers/deferred'

vi.hoisted(() => { vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true) })

const { configGet, addWorkspace, writeClipboard, listTopics, tree, defaultChildren } = vi.hoisted(() => {
  const defaultChildren = [
    { path: 'packages/core', name: 'core', isDirectory: true, isSymlink: false, ignored: false, depth: 0 },
    { path: 'README.md', name: 'README.md', isDirectory: false, isSymlink: false, ignored: false, depth: 0 }
  ]
  const dirCache: Record<string, { children: typeof defaultChildren }> = { '': { children: defaultChildren } }
  return { configGet: vi.fn(), addWorkspace: vi.fn(), writeClipboard: vi.fn(), listTopics: vi.fn(), tree: { children: defaultChildren, dirCache }, defaultChildren }
})
const { stat, resolveFolder, registerFolder, readHome } = vi.hoisted(() => ({ stat: vi.fn(), resolveFolder: vi.fn(), registerFolder: vi.fn(), readHome: vi.fn() }))
vi.mock('../src/renderer/src/lib/api.js', () => ({
  api: {
    hosts: { home: readHome },
    sourceFiles: { call: stat, resolve: resolveFolder },
    spaceMounts: { call: registerFolder },
    config: { get: configGet },
    ui: { writeClipboardText: writeClipboard },
    scratch: { listTopics },
    workspaces: { addFromFile: addWorkspace, checkLocalFolder: async () => ({ status: 'current' }) },
    files: { readDirectory: vi.fn(), reveal: vi.fn() }
  }
}))

vi.mock('../src/renderer/src/hooks/useGitStatus.js', () => ({
  useGitStatus: () => ({ status: null, refresh: vi.fn(async () => true) })
}))

vi.mock('../src/renderer/src/components/file-tree/useWorkspaceFileTree.js', () => ({
  flattenFileTree: (children: readonly unknown[]) => children,
  useWorkspaceFileTree: () => ({
    assertCurrent: vi.fn(),
    dirCache: tree.dirCache,
    rootCache: {
      // 目录节点在前、文件节点在后：flattenFileTree 直通保序，(a) 依赖目录行仍是第一行。
      children: tree.children
    },
    refreshTree: vi.fn(async () => true),
    refreshDir: vi.fn(async () => true),
    loadDir: vi.fn(async () => true),
    rootError: null,
    isDirStale: () => false
  })
}))

import * as moveModel from '../src/renderer/src/lib/file-explorer-move.js'
import { SourceFilesAccess } from '../src/renderer/src/components/SourceFilesAccess'
import { FileExplorer } from '../src/renderer/src/components/FileExplorer.js'
import { CONFIG_VERSION, type AppConfig, type WorkspaceRecord } from '../src/shared/contracts.js'
import { meshSpaceSourceId } from '../src/shared/mesh-space-source'
import * as storeModule from '../src/renderer/src/store'
import { useAppStore } from '../src/renderer/src/store.js'
import { joinWorkspacePath } from '../src/renderer/src/lib/workspace-paths.js'
import { createWorkspaceLayout } from '@agentmux/layout'
import { SCRATCH_WORKSPACE_ID, scratchTopicDirectoryName } from '@agentmux/host/mote-model'
import { scratchTopicsScope } from '../src/renderer/src/lib/scratch-topic-snapshots'

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)

const initialStore = useAppStore.getState()
const workspace = { id: 'root', name: 'repo', hostId: 'local', path: _hygiene_fixturePath("repo"), kind: 'folder' as const }
const created = { id: 'core-project', name: 'core', hostId: 'local', path: _hygiene_fixturePath("repo/packages/core"), kind: 'folder' as const }
beforeEach(() => installFileTreeGeometry())

function config(workspaces: WorkspaceRecord[] = [workspace]): AppConfig {
  return {
    version: CONFIG_VERSION,
    hosts: [{ id: 'local', kind: 'local', label: 'This Mac' }],
    executors: {},
    workspaces,
    appearance: { terminalTheme: 'graphite' },
    browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } }
  }
}

afterEach(() => {
  vi.clearAllMocks()
  tree.children = defaultChildren
  tree.dirCache = { '': { children: defaultChildren } }
  vi.restoreAllMocks()
  useAppStore.setState(initialStore, true)
  document.body.replaceChildren()
})

describe('FileExplorer directory context menu', () => {
  it('keeps a visible window of 500 closed row menus free of target enumeration and opens only the selected item against one current tree index', async () => {
    tree.children = Array.from({ length: 500 }, (_, i) => ({ ...defaultChildren[1]!,
      path: i < 100 ? `dir-${i}` : `file-${i}.txt`, name: i < 100 ? `dir-${i}` : `file-${i}.txt`, isDirectory: i < 100 }))
    tree.dirCache = { '': { children: tree.children } }
    const targets = vi.spyOn(moveModel, 'fileExplorerMoveTargets'), index = vi.spyOn(moveModel, 'createFileExplorerMoveIndex')
    const rename = vi.fn(async () => {}), drafts = { original: 'Keep original draft' }, dirty = { original: true }
    useAppStore.setState({ config: config(), activeWorkspaceId: workspace.id, loading: false,
      layouts: { [workspace.id]: createWorkspaceLayout('files-group') }, renamePath: rename,
      agentComposerDrafts: drafts, dirtyDocuments: dirty,
      lastActiveFileByWorkspace: { [workspace.id]: 'file-100.txt' } })
    const before = useAppStore.getState(), host = document.createElement('div'); document.body.append(host)
    const root = createRoot(host)
    try {
    await act(async () => root.render(<FileExplorer />))
    expect(host.querySelectorAll('[data-tree-path]').length).toBeGreaterThan(0)
    expect(host.querySelectorAll('[data-tree-path]').length).toBeLessThan(40)
    expect(targets).not.toHaveBeenCalled()
    expect(index).toHaveBeenCalledTimes(1)
    await act(async () => root.render(<FileExplorer />))
    expect(index).toHaveBeenCalledTimes(1)
    expect(targets).not.toHaveBeenCalled()
    const row = host.querySelector<HTMLElement>('[data-tree-path="file-100.txt"]')!
    await act(async () => row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, button: 2 })))
    expect(targets.mock.calls.length).toBeGreaterThan(0)
    expect(targets.mock.calls.every(([, path]) => path === 'file-100.txt')).toBe(true)
    expect(index).toHaveBeenCalledTimes(1)
    const trigger = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => el.textContent?.includes('Move This Item to'))!
    expect(trigger, 'actual Move submenu must be reachable').toBeDefined()
    expect(trigger.getAttribute('data-disabled')).toBeNull()
    await act(async () => { trigger.click() })
    const destination = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(el => el.textContent === 'dir-0')
    expect(destination, 'open Move submenu must contain actual indexed destinations').toBeDefined()
    await act(async () => destination!.click())
    expect(rename).toHaveBeenCalledExactlyOnceWith('file-100.txt', 'dir-0/file-100.txt', workspace.id, undefined)
    expect(useAppStore.getState().sessions).toBe(before.sessions)
    expect(useAppStore.getState().tabs).toBe(before.tabs)
    expect(useAppStore.getState().agentComposerDrafts).toBe(drafts)
    expect(useAppStore.getState().dirtyDocuments).toBe(dirty)
    targets.mockClear()
    tree.dirCache = { ...tree.dirCache, 'dir-0': { children: [{ ...defaultChildren[1]!, path: 'dir-0/file-100.txt' }] } }
    await act(async () => root.render(<FileExplorer />))
    expect(index).toHaveBeenCalledTimes(2)
    expect(targets).not.toHaveBeenCalled()
    await act(async () => { row.focus(); row.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true })) })
    expect(targets.mock.calls.length, 'Shift+F10 must open the same actual row menu').toBeGreaterThan(0)
    expect(targets.mock.results.at(-1)!.value.map((target: { path: string }) => target.path)).not.toContain('dir-0')
    expect(targets.mock.results.at(-1)!.value.length).toBeGreaterThan(0)
    } finally { await act(async () => root.unmount()) }
  })

  it.each(['topics', 'motes'] as const)('uses the physical %s directory for original copy/terminal/project actions while relative file keys stay unchanged', async kind => {
    const id = 'launcher:physical-' + kind, logical = scratchTopicDirectoryName(id)
    const owner = { ...workspace, id: SCRATCH_WORKSPACE_ID, path: _hygiene_fixturePath("data/scratch") }
    const physical = _hygiene_fixturePath("data/") + kind + '/' + logical
    tree.children = [{ ...defaultChildren[0]!, path: logical, name: logical }]
    const launch = vi.fn(async () => {}), draft = { original: 'Keep this draft' }
    let currentConfig = config([owner])
    const project = { ...created, path: physical, name: logical }
    configGet.mockImplementation(async () => currentConfig)
    addWorkspace.mockImplementation(async () => {
      currentConfig = config([owner, project]); useAppStore.getState().setConfig(currentConfig); return project
    })
    useAppStore.setState({ config: currentConfig, activeWorkspaceId: owner.id, loading: false, localHome: '',
      layouts: { [owner.id]: createWorkspaceLayout('files-group') }, launchTerminal: launch,
      agentComposerDrafts: draft, scratchTopicSnapshots: { [owner.id]: { scope: scratchTopicsScope(owner), revision: 0,
        topics: [{ id, title: kind, summary: '', collaborators: [], directoryPath: logical, topicPath: logical + '/topic.md',
          identityDirectoryPath: owner.path + '/' + logical, physicalDirectoryPath: physical }], error: null, reading: false } } })
    listTopics.mockImplementation(async () => useAppStore.getState().scratchTopicSnapshots[owner.id]!.topics)
    for (const label of ['Copy Path', 'Copy Relative Path', 'Open in Terminal', 'Open as Project']) {
      const { root } = await openMenu(logical)
      const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(entry => entry.textContent === label)
      expect(item, 'actual directory menu is missing ' + label).not.toBeUndefined()
      await act(async () => item!.click())
      await act(async () => root.unmount())
    }
    expect(writeClipboard.mock.calls).toEqual([[physical], [logical]])
    expect(launch).toHaveBeenCalledExactlyOnceWith('files-group', undefined, physical)
    expect(addWorkspace).toHaveBeenCalledExactlyOnceWith({ kind: 'workspace', workspaceId: owner.id, path: logical }, { hostId: 'local', path: physical, name: logical })
    expect(useAppStore.getState().agentComposerDrafts).toBe(draft)
    expect(useAppStore.getState().activeWorkspaceId).toBe(project.id)
  })

  it('retains original state and reports an unconfirmed directory instead of guessing a cwd or copying a broken path', async () => {
    const logical = scratchTopicDirectoryName('launcher:unconfirmed'), owner = { ...workspace, id: SCRATCH_WORKSPACE_ID, path: _hygiene_fixturePath("data/scratch") }
    tree.children = [{ ...defaultChildren[0]!, path: logical, name: logical }]
    const launch = vi.fn(async () => {}), draft = { original: 'Keep this draft' }
    useAppStore.setState({ config: config([owner]), activeWorkspaceId: owner.id, loading: false, error: null,
      layouts: { [owner.id]: createWorkspaceLayout('files-group') }, launchTerminal: launch,
      scratchTopicSnapshots: {}, agentComposerDrafts: draft })
    listTopics.mockResolvedValue([])
    const before = useAppStore.getState()
    let retainedRoot: ReturnType<typeof createRoot> | undefined
    for (const label of ['Copy Path', 'Open in Terminal', 'Open as Project']) {
      const { root } = await openMenu(logical)
      const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(entry => entry.textContent === label)
      expect(item).not.toBeUndefined()
      await act(async () => item!.click())
      if (label === 'Open as Project') retainedRoot = root
      else await act(async () => root.unmount())
    }
    expect(writeClipboard).not.toHaveBeenCalled(); expect(launch).not.toHaveBeenCalled(); expect(addWorkspace).not.toHaveBeenCalled()
    expect(useAppStore.getState().error).toContain('original directory read is not confirmed')
    expect(useAppStore.getState().agentComposerDrafts).toBe(draft)
    expect(useAppStore.getState().tabs).toBe(before.tabs)
    expect(useAppStore.getState().sessions).toBe(before.sessions)
    expect(useAppStore.getState().activeWorkspaceId).toBe(owner.id)
    const physical = _hygiene_fixturePath("data/motes/") + logical
    listTopics.mockResolvedValue([{ id: 'launcher:unconfirmed', title: 'Recovered original directory', summary: '', collaborators: [],
      directoryPath: logical, topicPath: logical + '/topic.md', physicalDirectoryPath: physical, identityDirectoryPath: physical }])
    const refresh = document.querySelector<HTMLButtonElement>('[title="Refresh explorer"]')
    expect(refresh).not.toBeNull()
    const reads = listTopics.mock.calls.length
    await act(async () => refresh!.click())
    expect(listTopics.mock.calls.length).toBeGreaterThan(reads)
    expect(listTopics).toHaveBeenLastCalledWith(owner.id)
    for (const label of ['Copy Path', 'Open in Terminal']) {
      const row = document.querySelector<HTMLElement>('[data-tree-path="' + logical + '"]')!
      await act(async () => row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, button: 2 })))
      const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(entry => entry.textContent === label)
      expect(item).not.toBeUndefined(); await act(async () => item!.click())
    }
    expect(writeClipboard).toHaveBeenCalledExactlyOnceWith(physical)
    expect(launch).toHaveBeenCalledExactlyOnceWith('files-group', undefined, physical)
    expect(useAppStore.getState().agentComposerDrafts).toBe(draft)
    expect(useAppStore.getState().tabs).toBe(before.tabs); expect(useAppStore.getState().sessions).toBe(before.sessions)
    await act(async () => retainedRoot!.unmount())
  })

  it('opens a nested directory as a Workspace and selects the returned project', async () => {
    let currentConfig = config()
    configGet.mockImplementation(async () => currentConfig)
    addWorkspace.mockImplementation(async (_input: { hostId: string; path: string; name?: string }) => {
      currentConfig = config([...currentConfig.workspaces, created])
      useAppStore.getState().setConfig(currentConfig)
      return created
    })
    useAppStore.setState({ config: currentConfig, activeWorkspaceId: workspace.id, loading: false })

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    await act(async () => { root.render(<FileExplorer />) })

    const row = host.querySelector<HTMLElement>('[data-tree-path="packages/core"]')
    expect(row, 'directory row did not render; menu assertion would be vacuous').not.toBeNull()
    await act(async () => {
      row!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, button: 2 }))
    })
    const menuItem = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find((item) => item.textContent?.includes('Open as Project'))
    expect(menuItem, 'directory context menu did not expose Open as Project').not.toBeUndefined()

    await act(async () => { menuItem!.click() })
    expect(addWorkspace).toHaveBeenCalledWith({ kind: 'workspace', workspaceId: workspace.id, path: 'packages/core' }, { hostId: 'local', path: _hygiene_fixturePath("repo/packages/core"), name: 'core' })
    expect(useAppStore.getState().activeWorkspaceId).toBe('core-project')
    expect(useAppStore.getState().config?.workspaces).toContainEqual(created)
    await act(async () => root.unmount())
  })

  /** 渲染 FileExplorer 并对某一行开右键菜单，返回可点的 'Open as Project' 菜单项（可能为 undefined）。 */
  async function openMenu(treePath: string): Promise<{ item: HTMLElement | undefined; root: ReturnType<typeof createRoot> }> {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    await act(async () => { root.render(<FileExplorer />) })
    const row = host.querySelector<HTMLElement>(`[data-tree-path="${treePath}"]`)
    expect(row, `行 ${treePath} 未渲染；菜单断言会落空`).not.toBeNull()
    await act(async () => {
      row!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, button: 2 }))
    })
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find((entry) => entry.textContent?.includes('Open as Project'))
    return { item, root }
  }

  it.each(['local', 'ssh', 'reselect'])('keeps the later Workspace choice when registration arrives · %s', async scenario => {
    const hostId = scenario === 'ssh' ? 'ssh' : 'local'
    const origin = { ...workspace, hostId }, project = { ...created, hostId }
    const later = { ...workspace, id: 'later', path: _hygiene_fixturePath('later') }
    const current = config([origin, later])
    if (hostId === 'ssh') current.hosts.push({ id: hostId, kind: 'ssh', label: 'Studio', hostname: 'studio.invalid' })
    useAppStore.setState({ config: current, activeWorkspaceId: origin.id, loading: false, layouts: { [origin.id]: createWorkspaceLayout('original-group') } })
    let finish!: () => void
    addWorkspace.mockImplementationOnce(() => new Promise<WorkspaceRecord>(resolve => {
      finish = () => {
        useAppStore.getState().setConfig({ ...current, workspaces: [...current.workspaces, project] })
        resolve(project)
      }
    }))
    const { item, root } = await openMenu('packages/core')
    try {
      await act(async () => item!.click())
      expect(addWorkspace).toHaveBeenCalledOnce()
      const selected = scenario === 'reselect' ? origin.id : later.id
      await act(async () => useAppStore.getState().selectWorkspace(selected))
      await act(async () => finish())
      expect(useAppStore.getState().config?.workspaces).toContainEqual(project)
      expect(useAppStore.getState().activeWorkspaceId).toBe(selected)
    } finally { await act(async () => root.unmount()) }
  })

  it.each(['Files', 'Home'])('honors the later %s click while both Home and project registration are pending', async last => {
    const home = { ...workspace, id: 'home', hostId: 'ssh', path: _hygiene_fixturePath('home') }
    const current = config([workspace, home])
    current.hosts.push({ id: 'ssh', kind: 'ssh', label: 'Studio', hostname: 'studio.invalid' })
    useAppStore.setState({ config: current, activeWorkspaceId: workspace.id, loading: false })
    const read = deferred<{ routeHostId: string; homeDirectory: string }>(), registration = deferred<WorkspaceRecord>()
    readHome.mockReturnValueOnce(read.promise)
    addWorkspace.mockReturnValueOnce(registration.promise)
    const { item, root } = await openMenu('packages/core')
    let opened!: Promise<void>
    const startHome = () => { opened = useAppStore.getState().openHostHome(home.hostId) }
    const finishHome = () => act(async () => {
      read.resolve({ routeHostId: home.hostId, homeDirectory: home.path })
      await opened
    })
    const finishFiles = () => act(async () => {
      useAppStore.getState().setConfig({ ...current, workspaces: [...current.workspaces, created] })
      registration.resolve(created)
    })
    try {
      if (last === 'Files') startHome()
      await act(async () => item!.click())
      if (last === 'Home') startHome()
      expect(readHome).toHaveBeenCalledOnce()
      expect(addWorkspace).toHaveBeenCalledOnce()
      const [first, second] = last === 'Files' ? [finishHome, finishFiles] as const : [finishFiles, finishHome] as const
      await first()
      const interim = useAppStore.getState().activeWorkspaceId
      await second()
      expect(interim).toBe(workspace.id)
      expect(useAppStore.getState().activeWorkspaceId).toBe(last === 'Files' ? created.id : home.id)
      expect(useAppStore.getState().config?.workspaces).toContainEqual(created)
    } finally { await act(async () => root.unmount()) }
  })

  it('releases the project navigation subscription when Files closes before registration replies', async () => {
    useAppStore.setState({ config: config(), activeWorkspaceId: workspace.id, loading: false })
    const registration = deferred<WorkspaceRecord>()
    addWorkspace.mockReturnValueOnce(registration.promise)
    const { item, root } = await openMenu('packages/core')
    const subscribe = useAppStore.subscribe, pending = new Set<() => void>()
    vi.spyOn(useAppStore, 'subscribe').mockImplementation(listener => {
      const release = subscribe(listener)
      pending.add(release)
      return () => { pending.delete(release); release() }
    })
    try {
      await act(async () => item!.click())
      expect(pending.size).toBeGreaterThan(0)
    } finally { await act(async () => root.unmount()) }
    const retained = pending.size
    await act(async () => registration.resolve(created))
    expect(retained).toBe(0)
    expect(useAppStore.getState().activeWorkspaceId).toBe(workspace.id)
  })

  it.each(['registered', 'new', 'lost reply', 'missing', 'found', 'changed', 'moved away'] as const)('opens a Mesh directory on its original device only · %s', async scenario => {
    const hostId = meshSpaceSourceId({ domain: 'team', peerId: 'peer', runtimeId: 'remote', serverId: 'server', daemonPublicKeyB64: 'key' })
    const target = { hostId, reference: { runtimeId: 'remote', spaceId: 'home' }, zoneId: 'home-zone', workspaceId: workspace.id }
    const child = { hostId, reference: { runtimeId: 'remote', spaceId: 'child' }, zoneId: 'child-zone', workspaceId: created.id }
    const resource = { hostId: 'local', workspaceId: workspace.id, workspacePath: workspace.path, zoneId: target.zoneId, zonePath: workspace.path, path: '.' }
    const directory = { hostId: 'local' as const, workspacePath: created.path, projectRootPath: created.path, witness: { realPath: created.path, device: '1', inode: '2' } }
    const packet = { runtimeId: 'remote', directory }
    const located = { status: 'located', locator: { mount: child, resource: { ...resource, workspaceId: created.id, zoneId: child.zoneId,
      workspacePath: created.path, zonePath: created.path } } }
    const checkpoint = vi.spyOn(storeModule, 'checkpointMountedSpaceInputs').mockResolvedValue()
    const reportError = vi.fn()
    useAppStore.setState({ config: config(), loading: false, reportError })
    useAppStore.getState().openOriginalSpaceLocation({ target, resource: workspace })
    const id = useAppStore.getState().activeWorkspaceId!
    const inputs = useAppStore.getState().sourceFilesInputs
    const unrelated = scenario === 'missing' ? Object.fromEntries(Array.from({ length: 400 }, (_, n) => ['other-' + n,
      { packet, target: { hostId, expectedRuntimeId: packet.runtimeId }, workspace: { ...workspace, id: 'other-' + n } }])) : {}
    useAppStore.setState({ sourceFilesInputs: { ...inputs, folderRequests: unrelated, selections: { [id]: { ...inputs.selections[id]!, locator: { mount: target, resource } } } } })
    stat.mockResolvedValue({ carrierCurrent: true, result: { resource: { ...resource, path: 'packages/core' },
      result: { status: 'observed', observation: { entry: { kind: 'directory' } } } } })
    resolveFolder.mockResolvedValue(located)
    if (scenario !== 'registered') resolveFolder.mockResolvedValueOnce({ status: 'registration-required', registration: packet })
    registerFolder.mockImplementation(async () => {
      if (scenario === 'lost reply' || (['found', 'missing', 'changed'].includes(scenario) && registerFolder.mock.calls.length === 1)) throw Error('connection lost')
      if (scenario === 'moved away') useAppStore.setState({ activeWorkspaceId: workspace.id })
      return { ...child, diskDurability: 'confirmed', directory, resource: directory }
    })
    const chooseProject = async () => {
      const { item, root } = await openMenu('packages/core')
      try { await act(async () => item!.click()) } finally { await act(async () => root.unmount()) }
    }
    await chooseProject()
    expect(addWorkspace).not.toHaveBeenCalled()
    expect(resolveFolder).toHaveBeenNthCalledWith(1, { hostId, expectedRuntimeId: 'remote' }, { kind: 'directory', path: created.path })
    if (scenario === 'registered') {
      expect(registerFolder).not.toHaveBeenCalled()
      expect(checkpoint).not.toHaveBeenCalled()
    } else {
      expect(registerFolder).toHaveBeenCalledExactlyOnceWith('register', { hostId, registration: packet })
      expect(checkpoint.mock.invocationCallOrder[0]).toBeLessThan(registerFolder.mock.invocationCallOrder[0]!)
    }
    if (scenario === 'lost reply') {
      expect(useAppStore.getState().activeWorkspaceId).toBe(id)
      expect(reportError).toHaveBeenCalled()
      expect(Object.values(useAppStore.getState().sourceFilesInputs.folderRequests)[0]?.packet).toEqual(packet)
      await chooseProject()
      expect(resolveFolder).toHaveBeenLastCalledWith({ hostId, expectedRuntimeId: 'remote' }, { kind: 'directory', path: created.path, expectedResource: directory })
      expect(registerFolder).toHaveBeenCalledTimes(1)
    }
    if (['found', 'missing', 'changed'].includes(scenario)) {
      const saved = useAppStore.getState().sourceFilesInputs
      const restored: typeof saved = scenario === 'missing'
        ? (await reopenWorkbenchDocument(useAppStore.persist.getOptions().partialize!(useAppStore.getState()))).sourceFilesInputs
        : structuredClone(saved)
      expect(restored.folderRequests).toEqual(saved.folderRequests)
      const parent = restored.selections[id]!
      const checkParent = vi.fn().mockResolvedValue({ status: 'located', locator: parent.locator })
      useAppStore.setState({ sourceFilesInputs: restored, resolveFilesSource: checkParent, observeFilesSource: vi.fn().mockResolvedValue(() => {}) })
      const panel = document.createElement('div')
      const root = createRoot(panel)
      const action = async (label: string) => {
        const button = [...panel.querySelectorAll('button')].find(item => item.textContent === label)
        expect(button, panel.textContent ?? '').toBeTruthy()
        await act(async () => button!.click())
      }
      await act(async () => root.render(<SourceFilesAccess visible workspace={{ ...workspace, ...parent.workspace }} />))
      expect(panel.textContent).toContain('connection lost')
      expect(registerFolder).toHaveBeenCalledTimes(1)
      if (scenario === 'found') {
        // The later Check and open owns navigation even if an earlier Home read finishes first.
        const read = deferred<{ routeHostId: string; homeDirectory: string }>()
        readHome.mockReturnValueOnce(read.promise)
        const earlier = useAppStore.getState().openHostHome('local')
        resolveFolder.mockImplementationOnce(async () => {
          read.resolve({ routeHostId: 'local', homeDirectory: workspace.path })
          await earlier
          return located
        })
      } else resolveFolder.mockResolvedValueOnce({ status: 'registration-required', registration: packet })
      await action('Check and open')
      expect(registerFolder).toHaveBeenCalledTimes(1)
      expect(resolveFolder).toHaveBeenLastCalledWith({ hostId, expectedRuntimeId: 'remote' }, { kind: 'directory', path: created.path, expectedResource: directory })
      if (scenario !== 'found') {
        expect(useAppStore.getState().activeWorkspaceId).toBe(id)
        resolveFolder.mockResolvedValueOnce(scenario === 'changed' ? { status: 'unconfirmed', issue: { message: 'original directory changed' } } :
          { status: 'registration-required', registration: packet })
        await action('Register and open')
        expect(resolveFolder).toHaveBeenCalledTimes(3)
        if (scenario === 'changed') {
          expect(panel.textContent).toContain('original directory changed')
          expect(registerFolder).toHaveBeenCalledTimes(1)
          expect(useAppStore.getState().activeWorkspaceId).toBe(id)
          expect(useAppStore.getState().sourceFilesInputs.folderRequests).toEqual(saved.folderRequests)
          await act(async () => root.unmount())
          return
        }
        expect(registerFolder).toHaveBeenCalledTimes(2)
        expect(registerFolder).toHaveBeenLastCalledWith('register', { hostId, registration: packet })
      }
      expect(useAppStore.getState().sourceFilesInputs.folderRequests).toEqual(unrelated)
      expect(checkpoint).toHaveBeenCalledTimes(scenario === 'missing' ? 2 : 1)
      await act(async () => root.unmount())
    }
    if (scenario === 'moved away') expect(useAppStore.getState().activeWorkspaceId).toBe(workspace.id)
    else expect(useAppStore.getState().workbenchSpaceSelection).toMatchObject({ sourceRuntimeId: 'remote', spaceId: 'child', zoneId: 'child-zone' })
    expect(useAppStore.getState().config?.workspaces).toEqual([workspace])
    expect(useAppStore.getState().sourceFilesInputs.selections[id]?.locator?.mount).toEqual(target)
  })

  it('已注册的目录不重复添加，改选中已存在的项目', async () => {
    // Main owns same-location reuse; the Renderer uses the returned original identity.
    const existingPath = joinWorkspacePath(workspace.path, 'packages/core')
    const seeded = { ...created, id: 'already-here', path: existingPath }
    configGet.mockImplementation(async () => config([workspace, seeded]))
    addWorkspace.mockResolvedValue(seeded)
    useAppStore.setState({ config: config([workspace, seeded]), activeWorkspaceId: workspace.id, loading: false })

    const { item, root } = await openMenu('packages/core')
    expect(item, '目录右键菜单未暴露 Open as Project').not.toBeUndefined()
    await act(async () => { item!.click() })

    expect(addWorkspace).toHaveBeenCalledExactlyOnceWith({ kind: 'workspace', workspaceId: workspace.id, path: 'packages/core' }, { hostId: 'local', path: existingPath, name: 'core' })
    expect(configGet).not.toHaveBeenCalled()
    expect(useAppStore.getState().activeWorkspaceId).toBe('already-here')
    await act(async () => root.unmount())
  })

  it('文件行不暴露 Open as Project 入口', async () => {
    // (c) 文件没有这个入口。去掉 FileTreeContextMenu.tsx:103 的 isDirectory 守卫 → 文件也长出入口 → 本条红。
    configGet.mockImplementation(async () => config())
    useAppStore.setState({ config: config(), activeWorkspaceId: workspace.id, loading: false })

    const { item, root } = await openMenu('README.md')
    expect(item, '文件行不应出现 Open as Project').toBeUndefined()
    await act(async () => root.unmount())
  })

  it('添加失败对用户可见（进 error 状态而非被吞）', async () => {
    // (d) 失败可见：add 抛错时 error 必须点亮（TransientErrorNotice 的载体）。
    // 把 FileExplorer.tsx:667 的 reportError(error) 换成 {} → error 保持 null → 本条红。
    configGet.mockImplementation(async () => config())
    addWorkspace.mockImplementation(async () => { throw new Error('add failed') })
    useAppStore.setState({ config: config(), activeWorkspaceId: workspace.id, loading: false })
    expect(useAppStore.getState().error).toBeNull()

    const { item, root } = await openMenu('packages/core')
    expect(item, '目录右键菜单未暴露 Open as Project').not.toBeUndefined()
    await act(async () => { item!.click() })

    expect(useAppStore.getState().error).toBeTruthy()
    await act(async () => root.unmount())
  })
})
