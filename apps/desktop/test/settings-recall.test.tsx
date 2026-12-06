// @vitest-environment happy-dom
import { act } from 'react'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentMuxNotesStorage, AgentMuxNotebookStore, notesStorageInspection } from '@agentmux/core/notebook-store'
import { newNoteDocument, serializeNoteDocument } from '@agentmux/client-ui/note/note-document'
import { beforeEach, expect, it, vi } from 'vitest'
import { emptyNotebookState } from '@agentmux/core/notebook-catalog'
import { NOTES_WORKSPACE_ID } from '@agentmux/host/notes-library'
import { fixturePath } from '../scripts/lib/fixture-values.mjs'
import { SettingsPanel } from '../src/renderer/src/components/SettingsPanel'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { applyConfigEdit } from '../src/shared/config-edit'
import { composerConfig, composerDOM } from './helpers/composer-dom-fixture'

vi.mock('../src/renderer/src/components/settings/ToolkitScriptEditor', () => ({ default: () => <textarea /> }))

const dom = composerDOM()
const library = { libraryId: 'original', state: emptyNotebookState() }
const workspace = composerConfig.workspaces[0]!
const retired = { libraryId: library.libraryId, hostId: 'remote', workspaceId: 'old', workspacePath: fixturePath('old-folder') }
const unrelated = { ...retired, libraryId: 'other-library', workspacePath: fixturePath('other-folder') }
const storage = '[aria-label="Notes directory"]'
const toggle = '[data-settings-field="notes-confirm-moves"] input'
const roots = '[data-settings-field="notes-recovery-roots"]'
beforeEach(() => {
  useAppStore.setState({ config: { ...structuredClone(composerConfig), notes: { recoveryRoots: [retired, unrelated] },
    workspaces: [workspace, { ...workspace, id: NOTES_WORKSPACE_ID, name: 'Managed library', path: fixturePath('managed') }] },
    detectExecutors: async () => {}, checkHost: async () => {} })
  vi.spyOn(api.notebooks, 'readLibrary').mockResolvedValue(library)
})
async function type(selector: string, value: string) {
  const node = dom.container.querySelector<HTMLInputElement>(selector)!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(node, value)
    node.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it('settings search reaches the requested Recall controls and retains the same draft without running any action', async () => {
  const save = vi.spyOn(api.config, 'save'), inspect = vi.spyOn(api.notesStorage, 'inspect')
  const move = vi.spyOn(api.notesStorage, 'change'), close = vi.fn()
  await dom.render(<SettingsPanel onClose={close} />)
  for (const [query, field] of [['自动确认', 'notes-confirm-moves'], ['找回笔记', 'notes-recovery-roots'],
    ['字号', 'notes-font-size'], ['阅读宽度', 'notes-width'], ['搬迁', 'notes-storage'], ['Open Recall', 'notes-open']]) {
    await type('[aria-label="Search settings"]', query!)
    await dom.click(`[data-settings-search-result="notes:${field}"]`)
    const target = dom.container.querySelector(`[data-settings-field="${field}"]`)
    expect(target?.contains(document.activeElement), query).toBe(true)
    if (field === 'notes-confirm-moves') await dom.click(toggle)
    if (field === 'notes-storage') await type(storage, fixturePath('new-folder'))
  }
  expect(dom.container.querySelector<HTMLInputElement>(toggle)?.checked).toBe(true)
  expect(dom.container.querySelector<HTMLInputElement>(storage)?.value).toBe(fixturePath('new-folder'))
  expect(api.notebooks.readLibrary).toHaveBeenCalledOnce()
  expect(inspect).toHaveBeenCalledOnce()
  expect(save).not.toHaveBeenCalled()
  expect(move).not.toHaveBeenCalled()
  expect(close).not.toHaveBeenCalled()
})

it('saves only reading and recovery choices for the selected library and moves files only on explicit request', async () => {
  const initial = await api.notesStorage.inspect(), directory = fixturePath('destination')
  const move = vi.spyOn(api.notesStorage, 'change').mockResolvedValue({ ...initial, directory })
  const refresh = vi.spyOn(useAppStore.getState(), 'refreshNotesStorage').mockResolvedValue(undefined)
  const save = vi.spyOn(api.config, 'save').mockImplementation(async (next, expected) => applyConfigEdit(useAppStore.getState().config!, expected!, next))
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="notes" />)
  const folders = dom.container.querySelector(roots)!
  expect(folders.querySelectorAll('input')).toHaveLength(1)
  expect(folders.textContent).toContain(retired.workspacePath)
  expect(folders.textContent).not.toContain(unrelated.workspacePath)
  expect(folders.textContent).not.toContain('Managed library')
  await dom.click(roots + ' button')
  await dom.click(roots + ' input')
  await dom.click(toggle)
  await type('[aria-label="Notes body text size"]', '18')
  await type(storage, directory)
  await dom.click('[data-settings-pane="notes"] [data-settings-save-bar] button')
  expect(save).toHaveBeenCalledOnce()
  expect(save.mock.calls[0]?.[0].notes).toEqual({ fontSize: 18, contentWidth: 'standard', autoConfirmMoves: true,
    recoveryRoots: [unrelated, { libraryId: library.libraryId, workspaceId: workspace.id, workspacePath: workspace.path, hostId: workspace.hostId }] })
  expect(save.mock.calls[0]?.[1]?.notes?.recoveryRoots).toEqual([retired, unrelated])
  expect(move).not.toHaveBeenCalled()
  expect(dom.container.querySelector('.settings-recall__location')?.textContent).toContain(initial.directory)
  await dom.click('.settings-recall__storage-actions button')
  expect(move).toHaveBeenCalledExactlyOnceWith({ directory, expectedDirectory: initial.directory, operationId: expect.any(String) })
  expect(dom.container.querySelector('.settings-recall__location')?.textContent).toContain(directory)
  expect(refresh).toHaveBeenCalledOnce()
  expect(save).toHaveBeenCalledOnce()
})

it('retries the library lookup in place while retaining reading edits and the original search folders', async () => {
  vi.mocked(api.notebooks.readLibrary).mockRejectedValueOnce(new Error('Host unavailable'))
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="notes" />)
  expect(dom.container.querySelector(roots)?.textContent).toContain('Host unavailable')
  await type('[aria-label="Notes body text size"]', '19')
  await dom.click(roots + ' button')
  expect(dom.container.querySelector(roots)?.textContent).toContain(retired.workspacePath)
  expect(dom.container.querySelector('.settings-reading-preview > div')?.getAttribute('style')).toContain('19px')
  expect(api.notebooks.readLibrary).toHaveBeenCalledTimes(2)
})

it('keeps a proposed destination typed while the saved folder is still loading', async () => {
  const initial = await api.notesStorage.inspect(), proposed = fixturePath('new-destination')
  let loaded!: (value: typeof initial) => void
  const pending = new Promise<typeof initial>(resolve => { loaded = resolve })
  vi.spyOn(api.notesStorage, 'inspect').mockReturnValueOnce(pending)
  const move = vi.spyOn(api.notesStorage, 'change')
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="notes" />)
  await type(storage, proposed)
  await act(async () => { loaded(initial); await pending })
  expect(dom.container.querySelector('.settings-recall__location')?.textContent).toContain(initial.directory)
  expect(dom.container.querySelector<HTMLInputElement>(storage)?.value).toBe(proposed)
  expect(move).not.toHaveBeenCalled()
})

it('follows an externally moved library until the reader edits the destination, including clearing it', async () => {
  const initial = await api.notesStorage.inspect()
  const changed = { ...initial, directory: fixturePath('relocated') }
  const inspect = vi.spyOn(api.notesStorage, 'inspect').mockResolvedValueOnce(initial).mockResolvedValueOnce(changed).mockResolvedValueOnce(initial)
  vi.spyOn(useAppStore.getState(), 'refreshNotesStorage').mockResolvedValue(undefined)
  const move = vi.spyOn(api.notesStorage, 'change')
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="notes" />)
  const input = dom.container.querySelector<HTMLInputElement>(storage)!
  const action = dom.container.querySelector<HTMLButtonElement>('.settings-recall__storage-actions button')!
  expect(input.value).toBe(initial.directory)
  await dom.click('.settings-recall__storage-actions button:last-child')
  expect(input.value).toBe(changed.directory)
  expect(action.disabled).toBe(true)
  await type(storage, '')
  await dom.click('.settings-recall__storage-actions button:last-child')
  expect(input.value).toBe('')
  expect(action.disabled).toBe(true)
  await type(storage, changed.directory)
  expect(action.disabled).toBe(false)
  expect(inspect).toHaveBeenCalledTimes(3)
  expect(move).not.toHaveBeenCalled()
})

it('ignores a stale directory lookup after a successful move and keeps the new folder selected', async () => {
  const initial = await api.notesStorage.inspect(), directory = fixturePath('confirmed')
  let finish!: (value: typeof initial) => void
  const pending = new Promise<typeof initial>(resolve => { finish = resolve })
  const inspect = vi.spyOn(api.notesStorage, 'inspect').mockResolvedValueOnce(initial).mockReturnValueOnce(pending)
  vi.spyOn(useAppStore.getState(), 'refreshNotesStorage').mockResolvedValue(undefined)
  const move = vi.spyOn(api.notesStorage, 'change').mockResolvedValue({ ...initial, directory })
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="notes" />)
  await dom.click('.settings-recall__storage-actions button:last-child')
  expect(inspect).toHaveBeenCalledTimes(2)
  await type(storage, directory)
  await dom.click('.settings-recall__storage-actions button')
  await act(async () => { finish(initial); await pending })
  expect(dom.container.querySelector('.settings-recall__location')?.textContent).toContain(directory)
  expect(dom.container.querySelector<HTMLInputElement>(storage)?.value).toBe(directory)
  expect(move).toHaveBeenCalledOnce()
})

const submit = '.settings-recall__storage-actions button'
it('preserves spaces in the original and requested folder, even after a lost move receipt', async () => {
  const initial = { ...await api.notesStorage.inspect(), directory: fixturePath('original') + ' ' }
  const directory = fixturePath('destination') + ' '
  const change = vi.spyOn(api.notesStorage, 'change').mockRejectedValue(new Error('Lost reply'))
  let cleanup = true
  vi.spyOn(api.notesStorage, 'inspect').mockImplementation(async id => {
    const request = change.mock.calls[0]?.[0]
    if (!request) return initial
    return { ...initial, directory, operation: id || cleanup ? { ...request, kind: 'move', phase: 'committed', resourceChanges: [] } : null }
  })
  vi.spyOn(useAppStore.getState(), 'refreshNotesStorage').mockResolvedValue(undefined)
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="notes" />)
  expect(dom.container.querySelector<HTMLButtonElement>(submit)?.disabled).toBe(true)
  await type(storage, directory)
  await dom.click(submit)
  expect(change).toHaveBeenCalledExactlyOnceWith({ operationId: expect.any(String), expectedDirectory: initial.directory, directory })
  const field = dom.container.querySelector<HTMLInputElement>(storage)!
  await dom.click(submit + ':last-child')
  expect(field.disabled).toBe(true)
  cleanup = false
  await dom.click(submit + ':last-child')
  expect(field.disabled).toBe(false)
  expect(field.value).toBe(directory)
  expect(change).toHaveBeenCalledOnce()
})

it.each(['move', 'convert'] as const)('offers only the pending %s with the original request fields', async kind => {
  const initial = await api.notesStorage.inspect()
  const request = { operationId: 'pending', expectedDirectory: initial.directory, directory: kind === 'move' ? fixturePath('new') : initial.directory }
  vi.spyOn(api.notesStorage, 'inspect').mockResolvedValue({ ...initial, operation: { ...request, kind, phase: 'prepared', resourceChanges: [] },
    conversionIssues: [{ noteId: null, resource: null, code: 'TEST', message: 'Try again' }] })
  const change = vi.spyOn(api.notesStorage, 'change').mockRejectedValue(new Error('Still pending'))
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="notes" />)
  const actions = [...dom.container.querySelectorAll<HTMLButtonElement>('[data-settings-field="notes-storage"] button')].filter(button => button.textContent?.startsWith('Retry'))
  expect(actions.map(button => button.textContent)).toEqual([kind === 'move' ? 'Retry original move' : 'Retry original Note conversion'])
  await act(async () => actions[0]!.click())
  expect(change).toHaveBeenCalledExactlyOnceWith(request)
})

it.each([false, true])('checks the original committed move and retries only pending cleanup (pending=%s)', async pending => {
  const root = await mkdtemp(join(tmpdir(), 'settings-recall-'))
  try {
    const original = join(root, 'original'), directory = join(root, 'destination '), locator = join(root, 'state', 'location.json')
    await mkdir(original)
    const noteId = 'original-note', path = 'original.recall.md'
    const resource = { hostId: 'local', workspaceId: NOTES_WORKSPACE_ID, workspacePath: original, path }
    const content = serializeNoteDocument(newNoteDocument('Original note', noteId, 'first-block'))
    await writeFile(join(original, path), content)
    await new AgentMuxNotebookStore(join(original, 'notebooks.root.json')).apply({
      expectedRevision: 0, operationId: 'register-note', change: { kind: 'register', noteId, title: 'Original', resource }
    }, { kind: 'user', id: 'reader' })
    const owner = new AgentMuxNotesStorage(locator, original, {
      async beforeSourceCleanup() { if (pending) throw new Error('Cleanup interrupted') }
    })
    const reopened = new AgentMuxNotesStorage(locator, original)
    const inspect = vi.spyOn(api.notesStorage, 'inspect').mockImplementation(async id => notesStorageInspection(await reopened.inspect(id)))
    const change = vi.spyOn(api.notesStorage, 'change')
      .mockImplementation(async input => notesStorageInspection(await reopened.change(input)))
      .mockImplementationOnce(async input => { await owner.change(input); throw new Error('Lost move reply') })
    const ready = async () => vi.waitFor(async () => {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 15)) })
      expect(dom.container.querySelector<HTMLButtonElement>(submit + ':last-child')?.disabled).toBe(false)
    }, { interval: 1, timeout: 5000 })
    await dom.render(<SettingsPanel onClose={() => {}} initialSection="notes" />)
    const input = dom.container.querySelector<HTMLInputElement>(storage)!
    await act(async () => { await inspect.mock.results[0]!.value })
    expect(input.value).toBe(original)
    await type(storage, directory)
    await dom.click(submit)
    await ready()
    expect(change).toHaveBeenCalledOnce()
    const request = change.mock.calls[0]![0]
    expect(inspect).toHaveBeenCalledWith(request.operationId)
    expect((await reopened.inspect(request.operationId)).operation?.phase).toBe('committed')
    expect(input.disabled).toBe(pending)
    if (pending) {
      expect(dom.container.querySelector(submit)?.textContent).toBe('Retry original move')
      expect((await reopened.inspect()).operation?.operationId).toBe(request.operationId)
      await dom.click(submit)
      await ready()
      expect(change).toHaveBeenNthCalledWith(2, request)
    }
    expect((await reopened.inspect()).operation).toBeNull()
    expect(input.disabled).toBe(false)
    expect(input.value).toBe(directory)
    expect(dom.container.querySelector(submit)?.textContent).toBe('Move notes')
    expect(dom.container.querySelector('[data-settings-field="notes-storage"] [role="alert"]')).toBeNull()
    expect(await readFile(join(directory, path), 'utf8')).toBe(content)
    expect(change).toHaveBeenCalledTimes(pending ? 2 : 1)
  } finally { await rm(root, { recursive: true, force: true }) }
})

it.each(['history', 'current'])('keeps the exact failed request when the %s directory check is unavailable', async unavailable => {
  const initial = await api.notesStorage.inspect(), directory = fixturePath('destination') + ' '
  const change = vi.spyOn(api.notesStorage, 'change').mockRejectedValueOnce(new Error('Lost reply')).mockResolvedValue({ ...initial, directory })
  vi.spyOn(api.notesStorage, 'inspect').mockImplementation(async id => {
    const request = change.mock.calls[0]?.[0]
    if (!request) return initial
    if (id ? unavailable === 'history' : unavailable === 'current') throw new Error('Directory lookup unavailable')
    return { ...initial, directory, operation: { ...request, kind: 'move', phase: 'committed', resourceChanges: [] } }
  })
  vi.spyOn(useAppStore.getState(), 'refreshNotesStorage').mockResolvedValue(undefined)
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="notes" />)
  await type(storage, directory)
  await dom.click(submit)
  const input = dom.container.querySelector<HTMLInputElement>(storage)!
  expect(input.disabled).toBe(true)
  expect(input.value).toBe(directory)
  expect(dom.container.querySelector('[data-settings-field="notes-storage"] [role="alert"]')?.textContent).toContain('Directory lookup unavailable')
  await dom.click(submit)
  expect(change).toHaveBeenNthCalledWith(2, change.mock.calls[0]![0])
  expect(input.disabled).toBe(false)
})

it('releases a confirmed conversion after a lost reply without submitting the proposed move', async () => {
  const initial = await api.notesStorage.inspect()
  const proposed = fixturePath('future-move')
  const change = vi.spyOn(api.notesStorage, 'change').mockRejectedValue(new Error('Lost conversion reply'))
  vi.spyOn(api.notesStorage, 'inspect').mockImplementation(async id => {
    const request = change.mock.calls[0]?.[0]
    if (!request) return { ...initial, conversionIssues: [{ noteId: null, resource: null, code: 'TEST', message: 'Conversion pending' }] }
    return { ...initial, operation: id ? { ...request, kind: 'convert', phase: 'committed', resourceChanges: [] } : null }
  })
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="notes" />)
  await type(storage, proposed)
  const section = dom.container.querySelector('[data-settings-field="notes-storage"]')!
  const retry = [...section.querySelectorAll('button')].find(node => node.textContent === 'Retry original Note conversion')!
  await act(async () => retry.click())
  expect(change).toHaveBeenCalledExactlyOnceWith({ operationId: expect.any(String), directory: initial.directory, expectedDirectory: initial.directory })
  expect(section.textContent).not.toContain('Retry original')
  expect(section.querySelector<HTMLInputElement>(storage)?.value).toBe(proposed)
  expect(section.querySelector<HTMLInputElement>(storage)?.disabled).toBe(false)
})

it('leaves a rejected destination editable when both inspections confirm no recorded request', async () => {
  const initial = await api.notesStorage.inspect()
  vi.spyOn(api.notesStorage, 'inspect').mockResolvedValue(initial)
  const change = vi.spyOn(api.notesStorage, 'change').mockRejectedValue(new Error('Choose an absolute directory'))
  await dom.render(<SettingsPanel onClose={() => {}} initialSection="notes" />)
  await type(storage, 'original input ')
  await dom.click(submit)
  const input = dom.container.querySelector<HTMLInputElement>(storage)!
  expect(input.disabled).toBe(false)
  expect(input.value).toBe('original input ')
  expect(dom.container.querySelector('[data-settings-field="notes-storage"] [role="alert"]')?.textContent).toContain('Choose an absolute directory')
  await type(storage, fixturePath('corrected'))
  expect(change).toHaveBeenCalledOnce()
})
