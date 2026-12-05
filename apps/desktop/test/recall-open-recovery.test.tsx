// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { createWorkspaceLayout } from '@agentmux/layout'
import { NOTES_WORKSPACE_ID as workspaceId } from '@agentmux/host/notes-library'
import { newNoteDocument, serializeNoteDocument } from '@agentmux/client-ui/note/note-document'
import recallReturn from '@agentmux/client-ui/brand/illustrations/concepts/recall-return.avif'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'
import { directoryIdentity, homeZoneId } from '../src/shared/space-addresses'
import { sourceFilesQuery } from '../src/shared/source-files'
import { EditorPane } from '../src/renderer/src/components/EditorPane'
import { EditorUnavailableState } from '../src/renderer/src/components/EditorUnavailableState'
import { api } from '../src/renderer/src/lib/api'
import { revealInFileManagerLabel } from '../src/renderer/src/lib/host-platform'
import { openNotebookPage } from '../src/renderer/src/lib/recall-notebooks'
import { emptySourceFilesInputs } from '../src/renderer/src/lib/source-files-workbench'
import { createWorkbenchTab, documentKey, fileViewPointerKey } from '../src/renderer/src/lib/workbench-tabs'
import { useAppStore } from '../src/renderer/src/store'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const path = 'journal.recall.md', key = documentKey(workspaceId, path)
const workspace = { id: workspaceId, hostId: 'local', path: fixturePath('notebook'), kind: 'folder' as const, name: 'Recall' }
const spaceId = directoryIdentity(workspace.hostId, workspace.path), zoneId = homeZoneId(spaceId)
const resource = { hostId: workspace.hostId, workspaceId, workspacePath: workspace.path, path }
const page = { noteId: 'original-note', resource, workface: { zoneId, workspaceId } }
const surface = { kind: 'file' as const, regionId: 'original-region', workspaceId, path }
const tab = { ...createWorkbenchTab('original-tab', surface), space: { spaceId, zoneId } }
const documentValue = { path, revision: 'original', content: serializeNoteDocument(newNoteDocument('Private body', page.noteId, 'paragraph')) }
const mount = { hostId: 'peer', reference: { runtimeId: 'another-runtime', spaceId }, zoneId, workspaceId }
const locator = { mount, resource: { ...resource, path: '.', zoneId, zonePath: workspace.path } }
const selection = { workspace, target: mount, selection: { kind: 'mount' as const, mount }, locator }

function setup(unrelated = 0) {
  const other = Object.fromEntries(Array.from({ length: unrelated }, (_, i) => [String(i), { ...documentValue, path: 'other-' + i }]))
  useAppStore.setState({ config: { ...composerConfig, workspaces: [workspace] }, loading: false, mainSurface: 'recall',
    activeWorkspaceId: workspaceId, recallNotebookId: 'quick-notes', recallNoteId: page.noteId,
    tabs: { [tab.id]: tab }, layouts: { [workspaceId]: createWorkspaceLayout('original-group', [tab.id]) },
    documents: other, dirtyDocuments: {}, documentIssues: {}, retainedDocumentDrafts: {},
    sourceFilesInputs: { ...emptySourceFilesInputs(), selections: { [workspaceId]: selection } } })
  const read = vi.spyOn(api.files, 'read').mockResolvedValue({ status: 'read', document: documentValue })
  const wrongSource = vi.spyOn(api.sourceFiles, 'call').mockRejectedValue(new Error('Unrelated mount'))
  const write = vi.spyOn(api.files, 'write').mockRejectedValue(new Error('Reading must not write'))
  vi.spyOn(api.files, 'observe').mockResolvedValue(undefined)
  vi.spyOn(api.files, 'unobserve').mockResolvedValue(undefined)
  return { read, wrongSource, write }
}
afterEach(() => { vi.restoreAllMocks() })

it.each([0, 128])('reads the registered original and refreshes it independently of the Files mount with %i unrelated documents', async count => {
  const { read, wrongSource, write } = setup(count)
  expect(await openNotebookPage(page)).toBe(true)
  expect(useAppStore.getState().documents[key]?.content).toBe(documentValue.content)
  await useAppStore.getState().refreshDocument(workspaceId, path)
  expect(read).toHaveBeenCalledTimes(2)
  expect(read).toHaveBeenCalledWith(workspaceId, path)
  expect(wrongSource).not.toHaveBeenCalled()
  expect(write).not.toHaveBeenCalled()
  expect(useAppStore.getState().sourceFilesInputs.selections[workspaceId]).toBe(selection)
})

it('keeps a retained exact Source binding on its own reader even in Recall', async () => {
  const { read, wrongSource } = setup()
  const source = { target: mount, resource: { ...locator.resource, path }, query: sourceFilesQuery(locator, path) }
  useAppStore.setState(state => ({ sourceFilesInputs: { ...state.sourceFilesInputs, readSources: {
    [fileViewPointerKey(tab.id, surface.regionId)]: { workspaceId, path, source }
  } } }))
  await useAppStore.getState().attachPersistedFileDocument(workspaceId, path, { tabId: tab.id, surface })
  expect(wrongSource).toHaveBeenCalledWith(mount, 'file.read', source.query)
  expect(read).not.toHaveBeenCalled()
  expect(useAppStore.getState().documentIssues[key]?.kind).toBe('read-error')
})

function action(name: string) {
  const button = Array.from(dom.container.querySelectorAll('button')).find(button => button.textContent === name)
  if (!button) throw new Error('Missing action ' + name)
  return button
}

it('retries the visible restored file in place, keeping the Region after another missing result', async () => {
  const { read, wrongSource, write } = setup()
  read.mockResolvedValueOnce({ status: 'deleted' }).mockResolvedValueOnce({ status: 'deleted' })
  const view = <EditorPane tabId={tab.id} surface={surface} preview={<span>Original preview</span>} />
  await dom.render(view)
  await vi.waitFor(() => expect(dom.container.textContent).toContain('No file was found'))
  const art = dom.container.querySelector('img')
  expect(art?.getAttribute('src')).toBe(recallReturn)
  expect(art?.getAttribute('alt')).toBe('')
  const tabs = useAppStore.getState().tabs
  await dom.render(<EditorPane tabId={tab.id} surface={{ ...surface }} />)
  expect(read).toHaveBeenCalledTimes(1)
  await act(async () => action('Retry').click())
  expect(useAppStore.getState().tabs).toBe(tabs)
  expect(read).toHaveBeenCalledTimes(2)
  await act(async () => action('Retry').click())
  await vi.waitFor(() => expect(useAppStore.getState().documents[key]?.content).toBe(documentValue.content))
  expect(useAppStore.getState().tabs[tab.id]!.regions[surface.regionId]).toBe(surface)
  expect(read).toHaveBeenCalledTimes(3)
  expect(write).not.toHaveBeenCalled()
  expect(wrongSource).not.toHaveBeenCalled()
})

it('keeps ordinary file recovery free of artwork from other surfaces', async () => {
  await dom.render(<EditorUnavailableState fileName="index.ts" note={false} source="Local" missing onRetry={vi.fn()} />)
  expect(dom.container.querySelector('img')).toBeNull()
  expect(action('Retry').disabled).toBe(false)
  expect(action('Copy diagnostics').disabled).toBe(false)
})

it('copies only the displayed safe report, exposing manual selection on failure', async () => {
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockRejectedValueOnce(Error('private clipboard')).mockResolvedValue(undefined)
  const reveal = vi.fn()
  await dom.render(<EditorUnavailableState fileName="private.recall.md" note source="Local" missing={false}
    code="PRIVATE_KEY" onReveal={reveal} />)
  expect(copy).not.toHaveBeenCalled()
  await act(async () => action('Copy diagnostics').click())
  const report = dom.container.querySelector('pre')!
  expect(report.closest('details')!.open).toBe(true)
  expect(document.activeElement).toBe(report)
  expect(document.getSelection()?.toString()).toBe(report.textContent)
  expect(report.textContent).toContain('Read original file')
  expect(report.textContent).not.toMatch(/PRIVATE/i)
  expect(dom.container.textContent).toContain('manually')
  await act(async () => action('Copy diagnostics').click())
  expect(copy).toHaveBeenLastCalledWith(report.textContent)
  expect(dom.container.textContent).toContain('Diagnostics copied')
  expect(dom.container.textContent).not.toContain('manually')
  await act(async () => action(revealInFileManagerLabel()).click())
  expect(reveal).toHaveBeenCalledOnce()
})

it('does not reread a mounted original when the unrelated Files selection changes', async () => {
  const { read, wrongSource } = setup()
  useAppStore.setState({ documents: { [key]: documentValue }, editorRegionModes: { [surface.regionId]: 'preview' } })
  await dom.render(<EditorPane tabId={tab.id} surface={surface} preview={<span>Original preview</span>} />)
  await act(async () => useAppStore.setState(state => ({ sourceFilesInputs: { ...state.sourceFilesInputs, selections: {
    [workspaceId]: { ...selection, locator: { ...locator } }
  } } })))
  expect(read).not.toHaveBeenCalled()
  expect(wrongSource).not.toHaveBeenCalled()
  expect(useAppStore.getState().documents[key]).toBe(documentValue)
})

it('lets an explicit Note open recover by identity when it joins a missing restore', async () => {
  const { read } = setup()
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  read.mockImplementationOnce(async () => { await pending; return { status: 'deleted' } })
  const lookup = vi.spyOn(api.notebooks, 'readLibrary').mockRejectedValue(new Error('Checking the registered original'))
  const restoring = useAppStore.getState().attachPersistedFileDocument(workspaceId, path, { tabId: tab.id, surface })
  await vi.waitFor(() => expect(read).toHaveBeenCalledOnce())
  const opening = openNotebookPage(page)
  release()
  await restoring
  await expect(opening).rejects.toThrow('Checking the registered original')
  expect(lookup).toHaveBeenCalledOnce()
  expect(read).toHaveBeenCalledOnce()
  expect(useAppStore.getState().tabs[tab.id]!.regions[surface.regionId]).toBe(surface)
})
