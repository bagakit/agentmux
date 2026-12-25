// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { createWorkspaceLayout } from '@agentmux/layout'
import { ProjectBackupRecovery } from '../src/renderer/src/components/settings/ProjectBackupRecovery'
import { recoverBackupItem, recoveryAction } from '../src/renderer/src/lib/project-backup-recovery'
import {
  desktopPresentationCommitted,
  installDesktopPresentationOwner
} from '../src/renderer/src/lib/desktop-presentation'
import { fileSurface } from '../src/renderer/src/lib/file-document-bookkeeping'
import { fileDocumentKey } from '../src/renderer/src/lib/workbench-tabs'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'
import type { ProjectBackupItem, ProjectBackupPreview } from '../src/shared/project-backup'

const dom = composerDOM()
const source = { id: 'original', label: 'Server', runtimeId: 'former', kind: 'ssh' as const, hostname: 'old.invalid' }
const target = { ...source, id: 'current', runtimeId: 'new', hostname: 'new.invalid' }
const project = { id: 'new-editor', path: '/work', hostId: target.id, name: 'Editor', kind: 'folder' as const }
const original = { ...project, id: 'old-editor', hostId: source.id }
const config = { ...composerConfig, hosts: [...composerConfig.hosts, source, target], workspaces: [original, project] }
const item: ProjectBackupItem = {
  id: '1',
  title: 'Plan',
  kind: 'draft',
  workspaceId: original.id,
  workspacePath: original.path,
  content: 'unsent'
}
const preview: ProjectBackupPreview = {
  source,
  digest: 'a'.repeat(64),
  projectCount: 1,
  tabCount: 1,
  queuedCount: 1,
  items: [item]
}

it('checks the selected backup again, rejects a damaged version and opens the selected draft in a new real launcher only once', async () => {
  const read = vi
    .spyOn(api.workspaces, 'projectBackups')
    .mockResolvedValueOnce([{ digest: preview.digest, savedAt: 1, bytes: 901 }])
    .mockResolvedValueOnce(preview)
    .mockRejectedValueOnce(Error('Integrity failure'))
    .mockResolvedValue(preview)
  const before = { editing: 'not submitted' }
  useAppStore.setState({
    config,
    activeWorkspaceId: project.id,
    layouts: { [project.id]: createWorkspaceLayout('g', []) },
    tabs: {},
    agentComposerDrafts: before,
    selectWorkspace: vi.fn().mockResolvedValue(undefined)
  })
  await dom.render(<ProjectBackupRecovery target={target} active />)
  expect(read).not.toHaveBeenCalled()
  await dom.click('.host-migration__toggle')
  expect(read).toHaveBeenCalledExactlyOnceWith({ hostId: target.id, runtimeId: target.runtimeId })
  const button = '.project-backups li button'
  await dom.click(button)
  expect(dom.container.textContent).toContain('aaaaaaaa')
  expect(dom.container.querySelector('details pre')?.textContent).toBe(item.content)
  await dom.click(button)
  expect(dom.container.querySelector('li [role=alert]')?.textContent).toContain('Integrity failure')
  expect(useAppStore.getState().tabs).toEqual({})
  await act(async () => {
    const next = dom.container.querySelector<HTMLButtonElement>(button)!
    next.click()
    next.click()
  })
  expect(read).toHaveBeenCalledTimes(4)
  expect(read).toHaveBeenLastCalledWith({ hostId: target.id, runtimeId: target.runtimeId, digest: preview.digest })
  const state = useAppStore.getState()
  expect(Object.keys(state.tabs)).toHaveLength(1)
  const tab = Object.values(state.tabs)[0]!
  expect(tab.regions[tab.layout.activeRegionId]?.kind).toBe('launcher')
  expect(state.agentComposerDrafts).toEqual({ ...before, [tab.layout.activeRegionId]: item.content })
  expect(dom.container.querySelector('li [role=status]')).toBeTruthy()
})

it('closes Settings before revealing the exact file and keeps both drafts against its live revision', async () => {
  const file = { ...item, path: 'file.txt', revision: 'saved' }
  const get = useAppStore.getState
  const read = vi.spyOn(api.files, 'read').mockResolvedValue({
    status: 'read',
    document: { path: file.path, content: 'on disk', revision: 'current' }
  })
  vi.spyOn(api.files, 'observe').mockResolvedValue(undefined)
  vi.spyOn(api.files, 'unobserve').mockResolvedValue(undefined)
  const write = vi.spyOn(api.files, 'write')
  vi.spyOn(api.workspaces, 'projectBackups')
    .mockResolvedValueOnce([{ digest: preview.digest, savedAt: 1, bytes: 901 }])
    .mockResolvedValue({ ...preview, items: [file] })
  useAppStore.setState({
    config,
    activeWorkspaceId: project.id,
    mainSurface: 'workbench',
    workbenchSpaceSelection: null,
    tabs: {},
    layouts: { [project.id]: createWorkspaceLayout('g', []) },
    documents: {},
    dirtyDocuments: {},
    retainedDocumentDrafts: {},
    selectWorkspace: vi.fn().mockResolvedValue(undefined)
  })
  let settings = true
  const release = installDesktopPresentationOwner(() => ({
    loading: false,
    overlays: { settings, quickSwitcher: false },
    floating: null
  }))
  try {
    const close = vi.fn()
    await dom.render(<ProjectBackupRecovery target={target} active onClose={close} />)
    await dom.click('.host-migration__toggle')
    await dom.click('.project-backups li button')
    await dom.click('.project-backups li button')
    expect(close).toHaveBeenCalledTimes(1)
    expect(read).not.toHaveBeenCalled()
    await dom.render(null)
    await act(async () => {
      settings = false
      desktopPresentationCommitted()
    })
    const selected = get().workbenchSpaceSelection!
    const surface = fileSurface(get().tabs[selected.tabId!], selected.regionId!)!
    const key = fileDocumentKey(surface)
    const prior = { path: file.path, content: item.content, revision: 'saved' }
    expect(get().retainedDocumentDrafts[key]).toEqual([prior])
    const document = { ...get().documents[key]!, content: 'my current edits' }
    useAppStore.setState({
      documents: { [key]: document },
      dirtyDocuments: { [key]: true }
    })
    await recoverBackupItem(target, source, file, recoveryAction(get(), target, source, file)!, () => true)
    expect(get().documents[key]).toBe(document)
    expect(get().retainedDocumentDrafts[key]).toEqual([prior])
    get().useRetainedDocumentDraft(selected.tabId!, surface.regionId)
    expect(get().documents[key]).toMatchObject({
      content: item.content,
      revision: document.revision
    })
    expect(get().retainedDocumentDrafts[key]).toEqual([document])
    expect(read).toHaveBeenCalledTimes(1)
    expect(write).not.toHaveBeenCalled()
  } finally {
    release()
  }
})

it('keeps a later workspace selection when Settings finishes closing', async () => {
  vi.spyOn(api.workspaces, 'projectBackups')
    .mockResolvedValueOnce([{ digest: preview.digest, savedAt: 1, bytes: 901 }])
    .mockResolvedValue(preview)
  const selectWorkspace = vi.fn()
  const reportError = vi.fn()
  useAppStore.setState({
    config,
    activeWorkspaceId: project.id,
    selectWorkspace,
    reportError
  })
  await dom.render(
    <ProjectBackupRecovery
      target={target}
      active
      onClose={() => useAppStore.setState({ activeWorkspaceId: original.id })}
    />
  )
  await dom.click('.host-migration__toggle')
  await dom.click('.project-backups li button')
  await dom.click('.project-backups li button')
  await act(async () => desktopPresentationCommitted())
  expect(selectWorkspace).not.toHaveBeenCalled()
  expect(useAppStore.getState().activeWorkspaceId).toBe(original.id)
  expect(reportError).toHaveBeenCalledWith(expect.any(Error), {
    kind: 'indeterminate'
  })
})

it('never transfers a session, uses a rebound host, guesses an ambiguous destination or opens an unsafe path', async () => {
  const session = { ...item, kind: 'agent' as const, sessionId: 'missing' }
  const plan = (row: ProjectBackupItem) => recoveryAction(useAppStore.getState(), target, source, row)
  const openLauncher = vi.fn()
  useAppStore.setState({
    config,
    openLauncher,
    selectWorkspace: async () => {
      useAppStore.setState({
        config: { ...config, hosts: [source, { ...target, port: 2200 }] },
        activeWorkspaceId: project.id
      })
    }
  })
  expect(plan(session)).toBeUndefined()
  expect(plan({ ...item, path: '../outside' })).toBeUndefined()
  expect(plan(item)).toMatchObject({ kind: 'launcher' })
  await expect(recoverBackupItem(target, source, item, plan(item)!, () => true)).rejects.toThrow(/changed/)
  expect(openLauncher).not.toHaveBeenCalled()
  useAppStore.setState({ config })
  const chosen = plan(item)!
  useAppStore.setState({
    config: { ...config, workspaces: [{ ...project, id: 'replacement' }] }
  })
  await expect(recoverBackupItem(target, source, item, chosen, () => true)).rejects.toThrow(/changed/)
  expect(openLauncher).not.toHaveBeenCalled()
  useAppStore.setState({
    config: {
      ...config,
      workspaces: [project, { ...project, id: 'duplicate' }]
    }
  })
  expect(plan(item)).toBeUndefined()
})
