// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { applyNotebookChange, emptyNotebookState, type NotebookState } from '@agentmux/core/notebook-catalog'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { useLauncherState } from '../src/renderer/src/lib/launcher-state'
import { useNotebookLibrary } from '../src/renderer/src/lib/notebook-library'
import { saveSurveyToRecall, type SurveyRecallCapture as CaptureTarget } from '../src/renderer/src/lib/survey-recall-capture'
import * as navigation from '../src/renderer/src/lib/knowledge-surface-navigation'
import * as notebookPages from '../src/renderer/src/lib/recall-notebooks'
import { SurveyRecallCapture } from '../src/renderer/src/components/SurveyRecallCapture'
import { WorkbenchPresentationContext } from '../src/renderer/src/lib/workbench-presentation'
import { NOTES_WORKSPACE_ID } from '@agentmux/host/notes-library'
import { fixtureEpoch as _historyFixtureEpoch } from '../../../test/fixture-values.mjs'


const dom = composerDOM(), notes = { ...composerConfig.workspaces[0]!, id: NOTES_WORKSPACE_ID, name: 'Recall' }
const target: CaptureTarget = { draftId: 'original-survey-capture', source: { sourceId: 'original-page', url: 'https://source.test/finding', title: 'Original source', recordedAt: _historyFixtureEpoch(0, 0, 1) } }
let catalog: NotebookState
const body = new Map<string, { content: string; revision: string }>()
const cue = () => document.querySelector('.survey-recall-capture [data-icon-animation="feedback"]')
const icon = () => document.querySelector('.survey-recall-capture [data-semantic-icon="object.survey"]')
const closed = vi.fn()
async function view(value: CaptureTarget | null = target, active = true) {
  await dom.render(<WorkbenchPresentationContext.Provider value={{ active, retainedRegionId: null }}><SurveyRecallCapture target={value} onClose={closed} /></WorkbenchPresentationContext.Provider>)
}
async function save() { await act(async () => document.querySelector<HTMLButtonElement>('.survey-recall-capture .primary-button')!.click()) }
beforeEach(() => {
  closed.mockClear()
  body.clear(); catalog = emptyNotebookState(); useNotebookLibrary.setState({ state: catalog, issue: null }); useLauncherState.setState({ drafts: {}, persistenceIssue: null })
  useAppStore.setState({ config: { ...composerConfig, workspaces: [...composerConfig.workspaces, notes] }, mainSurface: 'survey', layouts: {}, recallNotebookId: null, recallNoteId: null })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, top: 0, left: 0, bottom: 16, right: 16, width: 16, height: 16, toJSON() {} })
  vi.spyOn(api.notebooks, 'read').mockImplementation(async () => structuredClone(catalog))
  vi.spyOn(api.notebooks, 'apply').mockImplementation(async input => { catalog = applyNotebookChange(catalog, input, { kind: 'user', id: 'original-capture-user' }, Date.now()); return structuredClone(catalog) })
  vi.spyOn(api.files, 'createPublic').mockImplementation(async input => { body.set(input.path, { content: input.content, revision: 'written-original' }); return { resource: input.expectedResource, result: { status: 'written', revision: 'written-original' } } })
  vi.spyOn(api.files, 'readPublic').mockImplementation(async input => ({ resource: { ...input.expectedResource, zoneId: input.zoneId, zonePath: notes.path, path: input.path }, result: body.has(input.path) ? { status: 'read', document: { path: input.path, ...body.get(input.path)! } } : { status: 'deleted' } }))
  vi.spyOn(api.files, 'read').mockImplementation(async (_id, path) => body.has(path) ? { status: 'read', document: { path, ...body.get(path)! } } : { status: 'deleted' })
  vi.spyOn(useAppStore.getState(), 'createWorkbenchZone').mockImplementation(async input => ({ zone: { zoneId: 'original-notes-zone', kind: 'temporary', workspaceId: input.workspaceId, hostId: notes.hostId, directoryPath: notes.path, name: 'Notes' }, save: { state: 'saved', durable: true }, issues: [] } as never))
})
it('mounted capture waits for original write and Notebook registration before one exploration feedback', async () => {
  let release!: () => void
  vi.mocked(api.files.createPublic).mockImplementationOnce(async input => { await new Promise<void>(resolve => { release = resolve }); body.set(input.path, { content: input.content, revision: 'written-original' }); return { resource: input.expectedResource, result: { status: 'written', revision: 'written-original' } } })
  const navigation = useAppStore.getState().surveyZoneSelection, originalControl = useAppStore.getState().sessions[0]!.control
  await view(); await save(); await vi.waitFor(() => expect(release).toBeTypeOf('function')); expect(cue()).toBeNull(); expect(icon()).toBeNull()
  await act(async () => { release() })
  await vi.waitFor(async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) }); expect(icon()).not.toBeNull() })
  expect(cue()).not.toBeNull(); expect(document.querySelectorAll('.survey-recall-capture [data-semantic-icon="object.survey"]')).toHaveLength(1)
  const receipt = useLauncherState.getState().drafts[target.draftId]!.noteCreation!
  expect(receipt.status).toBe('written'); expect(receipt.notebookRegistered).toBe(true); expect(catalog.pages[receipt.noteId]!.sources).toEqual([target.source])
  expect(api.files.createPublic).toHaveBeenCalledOnce(); expect(useAppStore.getState().surveyZoneSelection).toBe(navigation); expect(useAppStore.getState().sessions[0]!.control).toBe(originalControl)
  await act(async () => icon()!.dispatchEvent(new Event('animationend', { bubbles: true }))); expect(cue()).toBeNull()
  await view(null); await view(); expect(icon()).not.toBeNull(); expect(cue()).toBeNull()
})
it('written without confirmed registration stays still, and a later read of that saved intent does not replay it', async () => {
  const apply = vi.mocked(api.notebooks.apply), original = apply.getMockImplementation()!
  let fail = true
  apply.mockImplementation(async input => { if (input.change.kind === 'register' && fail) throw new Error('Original registration reply unconfirmed'); return original(input) })
  await view(); await save()
  const receipt = useLauncherState.getState().drafts[target.draftId]!.noteCreation!
  expect(receipt.status).toBe('written'); expect(receipt.notebookRegistered).not.toBe(true); expect(cue()).toBeNull(); expect(document.body.textContent).toContain('unconfirmed')
  fail = false
  await act(async () => { await saveSurveyToRecall(target, 'quick-notes', receipt.draft) })
  expect(useLauncherState.getState().drafts[target.draftId]!.noteCreation!.notebookRegistered).toBe(true)
  expect(icon()).not.toBeNull(); expect(cue()).toBeNull(); expect(api.files.createPublic).toHaveBeenCalledOnce()
})
it('loading old saved findings and receiving unknown writes never implies a new saved event', async () => {
  await saveSurveyToRecall(target, 'quick-notes', 'Previously saved finding'); await view(); expect(icon()).not.toBeNull(); expect(cue()).toBeNull()
  await view(null); const unknown = { ...target, draftId: 'unknown-capture' }
  vi.mocked(api.files.createPublic).mockResolvedValueOnce({ resource: null, result: { status: 'unknown', code: 'UNCONFIRMED', message: 'Original write unknown' } })
  await view(unknown); await save(); expect(cue()).toBeNull(); expect(icon()).toBeNull(); expect(useLauncherState.getState().drafts[unknown.draftId]!.noteCreation!.status).toBe('unknown')
})
it('a delayed saved finding stays on its captured intent instead of animating a different capture', async () => {
  let release!: () => void
  vi.mocked(api.files.createPublic).mockImplementationOnce(async input => { await new Promise<void>(resolve => { release = resolve }); body.set(input.path, { content: input.content, revision: 'written-original' }); return { resource: input.expectedResource, result: { status: 'written', revision: 'written-original' } } })
  await view(); await save(); await vi.waitFor(() => expect(release).toBeTypeOf('function'))
  const other = { ...target, draftId: 'different-capture' }; await view(other)
  await act(async () => { release() }); await vi.waitFor(() => expect(useLauncherState.getState().drafts[target.draftId]!.noteCreation!.notebookRegistered).toBe(true))
  expect(cue()).toBeNull(); expect(icon()).toBeNull(); expect(useLauncherState.getState().drafts[other.draftId]!.noteCreation).toBeUndefined()
})
it('a parked original capture can finish saving without queued feedback on return', async () => {
  await view(target, false); await save(); expect(useLauncherState.getState().drafts[target.draftId]!.noteCreation!.notebookRegistered).toBe(true)
  expect(icon()).not.toBeNull(); expect(cue()).toBeNull(); await view(); expect(cue()).toBeNull()
})

async function clickAction(text: string) {
  const button = [...document.querySelectorAll<HTMLButtonElement>('.survey-recall-capture button')].find(item => item.textContent === text)
  expect(button, text).toBeDefined()
  expect(button!.disabled, text).toBe(false)
  await act(async () => button!.click())
}

it('identifies the saved note separately from a newer draft and continues that draft without creating a duplicate', async () => {
  await saveSurveyToRecall(target, 'quick-notes', 'First observation\nOriginal details')
  const { noteCreation } = useLauncherState.getState().drafts[target.draftId]!
  useLauncherState.getState().setDraft(target.draftId, 'note', 'Newer wording')
  await view()
  expect(document.querySelector('.survey-recall-capture .confirmation-dialog__title')?.textContent).toBe('First observation')
  expect(document.querySelector('.survey-recall-capture [role="status"]')?.textContent).toContain(catalog.notebooks['quick-notes']!.name)
  expect(document.querySelector('.survey-recall-capture details')?.textContent).toContain(target.source.url)
  expect(document.querySelector<HTMLTextAreaElement>('[aria-label="Recall finding"]')?.value).toBe('Newer wording')
  await clickAction('Continue draft')
  expect(useLauncherState.getState().drafts[target.draftId]).toMatchObject({ note: 'Newer wording' })
  expect(useLauncherState.getState().drafts[target.draftId]?.noteCreation).toBeUndefined()
  expect(catalog.pages[noteCreation!.noteId]?.sources).toEqual([target.source])
  expect(api.files.createPublic).toHaveBeenCalledOnce()
})

it('checks the same uncertain write despite a failed catalog read and never creates another note', async () => {
  vi.mocked(api.files.createPublic).mockImplementationOnce(async input => {
    body.set(input.path, { content: input.content, revision: 'written-original' })
    return { resource: null, result: { status: 'unknown', code: 'UNCONFIRMED', message: 'Previous write unconfirmed' } }
  })
  const original = await saveSurveyToRecall(target, 'quick-notes', 'Saved despite lost reply')
  useNotebookLibrary.setState({ state: null })
  vi.mocked(api.notebooks.read).mockRejectedValueOnce(new Error('Catalog unavailable'))
  await view()
  expect(document.body.textContent).toContain('Previous write unconfirmed')
  expect(icon()).toBeNull()
  await clickAction('Check this save')
  expect(api.files.read).toHaveBeenCalledExactlyOnceWith(notes.id, original.path)
  expect(api.files.createPublic).toHaveBeenCalledOnce()
  expect(useLauncherState.getState().drafts[target.draftId]?.noteCreation).toMatchObject({
    intentId: original.intentId, noteId: original.noteId, status: 'written', notebookRegistered: true
  })
  expect(icon()).not.toBeNull()
})

it('retries the destination catalog in place on a first visit without losing the finding', async () => {
  useNotebookLibrary.setState({ state: null })
  vi.mocked(api.notebooks.read).mockRejectedValueOnce(new Error('Catalog unavailable'))
  await view()
  expect(document.body.textContent).toContain('Catalog unavailable')
  await clickAction('Retry notebooks')
  expect(document.querySelector<HTMLSelectElement>('[aria-label="Recall destination notebook"]')?.value).toBe('quick-notes')
  expect(useLauncherState.getState().drafts[target.draftId]?.note).toBe(target.source.title)
  expect(api.files.createPublic).not.toHaveBeenCalled()
})

it('waits for the destination window and opens only the original note on retry, without another save', async () => {
  const receipt = await saveSurveyToRecall(target, 'quick-notes', 'Original saved title')
  await view()
  let resolve!: (focused: boolean) => void
  const pending = new Promise<boolean>(done => { resolve = done })
  vi.spyOn(navigation, 'presentKnowledgeSurface').mockReturnValueOnce(pending).mockResolvedValue(true)
  const open = vi.spyOn(notebookPages, 'openNotebookPage').mockResolvedValueOnce(false).mockResolvedValue(true)
  await clickAction('Open in Recall')
  expect(open).not.toHaveBeenCalled()
  expect(useAppStore.getState().recallNoteId).toBeNull()
  await act(async () => { resolve(false); await pending })
  expect(document.body.textContent).toContain('Could not bring Recall forward')
  expect(closed).not.toHaveBeenCalled()
  await clickAction('Open in Recall')
  expect(document.body.textContent).toContain('The saved note did not open')
  expect(closed).not.toHaveBeenCalled()
  await clickAction('Open in Recall')
  expect(open).toHaveBeenCalledTimes(2)
  expect(open).toHaveBeenLastCalledWith(catalog.pages[receipt.noteId])
  expect(useAppStore.getState().recallNoteId).toBe(receipt.noteId)
  expect(closed).toHaveBeenCalledOnce()
  expect(api.files.createPublic).toHaveBeenCalledOnce()
})

it('does not navigate away from a newer Recall selection while waiting for detached focus', async () => {
  await saveSurveyToRecall(target, 'quick-notes', 'Original title')
  await view()
  let resolve!: (focused: boolean) => void
  const pending = new Promise<boolean>(done => { resolve = done })
  vi.spyOn(navigation, 'presentKnowledgeSurface').mockReturnValueOnce(pending)
  const open = vi.spyOn(notebookPages, 'openNotebookPage').mockResolvedValue(true)
  await clickAction('Open in Recall')
  await act(async () => { useAppStore.setState({ recallNoteId: 'newer-selection' }); resolve(true); await pending })
  expect(useAppStore.getState().recallNoteId).toBe('newer-selection')
  expect(open).not.toHaveBeenCalled()
  expect(closed).not.toHaveBeenCalled()
})

it('leaves a newer Survey capture alone when the previous page fails to open', async () => {
  await saveSurveyToRecall(target, 'quick-notes', 'Original title')
  await view()
  let reject!: (error: Error) => void
  const pending = new Promise<boolean>((_resolve, fail) => { reject = fail })
  vi.spyOn(notebookPages, 'openNotebookPage').mockReturnValueOnce(pending)
  await clickAction('Open in Recall')
  await view({ ...target, draftId: 'second-finding' })
  await act(async () => { reject(new Error('First note unavailable')); await pending.catch(() => {}) })
  expect(document.body.textContent).not.toContain('First note unavailable')
  expect(document.body.textContent).toContain('Save finding')
  expect(closed).not.toHaveBeenCalled()
  expect(api.files.createPublic).toHaveBeenCalledOnce()
})
