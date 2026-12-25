// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { createWorkspaceLayout } from '@agentmux/layout'
import { ProjectBackupRecovery } from '../src/renderer/src/components/settings/ProjectBackupRecovery'
import { recoverBackupItem, recoveryAction } from '../src/renderer/src/lib/project-backup-recovery'
import { createWorkbenchTab, fileDocumentKey } from '../src/renderer/src/lib/workbench-tabs'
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

it('keeps the current modified file and earlier draft, de-duplicates repeated recovery and uses the live baseline only', async () => {
  const surface = { kind: 'file' as const, regionId: 'editor', workspaceId: project.id, path: 'file.txt' }
  const tab = createWorkbenchTab('editing', surface)
  const key = fileDocumentKey(surface)
  const document = { path: surface.path, content: 'my current edits', revision: 'current' }
  const openFile = vi.fn().mockResolvedValue(true)
  useAppStore.setState({
    config,
    activeWorkspaceId: project.id,
    tabs: { editing: tab },
    layouts: { [project.id]: createWorkspaceLayout('g', ['editing']) },
    documents: { [key]: document },
    dirtyDocuments: { [key]: true },
    retainedDocumentDrafts: {},
    selectWorkspace: vi.fn().mockResolvedValue(undefined),
    openFile
  })
  const recover = () => recoverBackupItem(target, source, { ...item, path: surface.path, revision: 'saved' }, () => true)
  await recover()
  await recover()
  expect(openFile).toHaveBeenCalledWith(surface.path, undefined, undefined, project.id)
  const state = useAppStore.getState()
  expect(state.documents[key]).toBe(document)
  expect(state.retainedDocumentDrafts[key]).toEqual([{ path: surface.path, content: item.content, revision: 'saved' }])
  state.useRetainedDocumentDraft(tab.id, surface.regionId)
  expect(useAppStore.getState().documents[key]).toMatchObject({ content: item.content, revision: document.revision })
  expect(useAppStore.getState().retainedDocumentDrafts[key]).toEqual([document])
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
  await expect(recoverBackupItem(target, source, item, () => true)).rejects.toThrow(/changed/)
  expect(openLauncher).not.toHaveBeenCalled()
  useAppStore.setState({ config: { ...config, workspaces: [project, { ...project, id: 'duplicate' }] } })
  expect(plan(item)).toBeUndefined()
})
