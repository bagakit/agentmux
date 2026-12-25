// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { SurveyDeriveWorkspace, useSurveyDerive, type Workspace } from '../src/renderer/src/components/SurveyDeriveWorkspace'
import { api } from '../src/renderer/src/lib/api'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { surveyDeriveRecordKey, updateSurveyDeriveHistory, type SurveyDeriveRecord } from '../src/shared/survey-derive-history'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const first: SurveyDeriveRecord = { operationId: 'query-first', target: { hostId: 'local', sessionId: 'session-1', presentationSessionId: 'view-1' },
  createdAt: 10, agentName: 'Reader', label: 'Compare tabs', title: '海边调研 A', pageCount: 4, citations: true,
  promptHash: 'a'.repeat(64), materialStart: 3, materialLength: 8 }
const second = { ...first, createdAt: 12, operationId: 'query-second', title: '海边调研 B',
  target: { ...first.target, sessionId: 'session-2', presentationSessionId: 'view-2' } }
const field = (name: string) => '[aria-label="' + name + '"]'
const search = field('Search tasks'), rename = field('Rename task'), editor = field('Task name')
const input = (selector: string) => dom.container.querySelector<HTMLInputElement>(selector)!
const names = () => [...dom.container.querySelectorAll('.survey-task strong')].map(node => node.textContent)
async function type(selector: string, text: string) {
  const node = input(selector)
  await act(async () => {
    const proto = node.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(node, text)
    node.dispatchEvent(new Event(node.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }))
  })
}
let work: Workspace
function Survey({ profile }: { profile: string }) {
  work = useSurveyDerive(profile, profile, new Map(), profile, true)
  return <SurveyDeriveWorkspace work={work} visible onPage={vi.fn()} />
}
async function open(profile = 'work') {
  await dom.render(<Survey profile={profile} />)
  await act(async () => work.show('history'))
}
function index() {
  let records = [second, first]
  return vi.spyOn(api.ui, 'surveyDeriveHistory').mockImplementation(async (profile, change) => {
    if (profile !== 'work') return []
    if (change) records = updateSurveyDeriveHistory(records, change)
    return records
  })
}

it('combines multi-word Unicode phrase search and exact Agent filters without opening any input or retaining queries across Profiles', async () => {
  const history = index()
  const archive = vi.spyOn(api.ui, 'readWorkbenchInputArchive')
  const inspect = vi.spyOn(api.sessions, 'inspectInput')
  await open()
  await type(search, '  ＲＥＡＤＥＲ  ')
  expect(names()).toEqual([second.title, first.title])
  await type(search, '  ＣＯＭＰＡＲＥ   tabs  ')
  expect(names()).toEqual([second.title, first.title])
  const agents = field('Filter by Agent')
  const options = dom.container.querySelectorAll<HTMLOptionElement>(agents + ' option')
  expect(options).toHaveLength(3)
  await type(agents, options[2]!.value)
  expect(names()).toEqual([first.title])
  await type(search, 'QUERY-SECOND')
  expect(names()).toEqual([])
  expect(dom.container.textContent).toContain('No matching tasks')
  await dom.click('.survey-task-empty button')
  expect(names()).toEqual([second.title, first.title])
  expect(document.activeElement).toBe(input(search))
  await type(search, 'QUERY-FIRST')
  expect(names()).toEqual([first.title])
  await open('other')
  expect(input(search).value).toBe('')
  expect(dom.container.textContent).not.toContain('海边')
  await open()
  expect(input(search).value).toBe('QUERY-FIRST')
  expect(names()).toEqual([first.title])
  expect(history.mock.calls).toEqual([['work'], ['other']])
  expect(archive).not.toHaveBeenCalled()
  expect(inspect).not.toHaveBeenCalled()
})

it('keeps composition and cancel local to the editor, and refocuses search after renaming out of its results', async () => {
  const history = index()
  await open()
  await type(search, '海边调研 b')
  await dom.click(rename)
  await type(editor, ' 移动应用 ')
  await dom.press('Enter', { isComposing: true }, input(editor))
  await dom.press('Escape', { isComposing: true }, input(editor))
  expect(history).toHaveBeenCalledOnce()
  expect(input(editor).value).toBe(' 移动应用 ')
  await dom.press('Escape', {}, input(editor))
  expect(document.activeElement).toBe(input(rename))
  expect(work.listing).toBe(true)
  await dom.click(rename)
  await type(editor, ' 移动应用 ')
  await dom.press('Enter', {}, input(editor))
  expect(history).toHaveBeenLastCalledWith('work', { kind: 'rename', expected: second, title: '移动应用' })
  expect(names()).toEqual([])
  expect(document.activeElement).toBe(input(search))
  expect(dom.container.textContent).toContain('no longer matches')
  await dom.press('Escape', {}, input(search))
  expect(names()).toEqual(['移动应用', first.title])
  expect(work.listing).toBe(true)
})

it('retains a failed name, retries only that edit, and resets to the original action without reordering', async () => {
  const history = index()
  await open()
  await dom.click(rename)
  await type(editor, 'Fieldwork')
  history.mockRejectedValueOnce(new Error('Storage offline'))
  await dom.click(field('Save task name'))
  expect(input(editor).value).toBe('Fieldwork')
  expect(names()[0]).toBe(second.title)
  expect(dom.container.querySelector('[role="alert"]')?.textContent).toContain('not saved')
  await dom.click(field('Save task name'))
  expect(names()).toEqual(['Fieldwork', first.title])
  await dom.click(rename)
  await type(editor, '  ')
  await dom.press('Enter', {}, input(editor))
  expect(names()).toEqual([second.label, first.title])
  expect(work.local[0]?.id).toBe(surveyDeriveRecordKey(second))
})

it('carries a renamed draft into the request without changing the prompt and leaves a private task in memory', async () => {
  const history = index()
  await open()
  const snapshot = await api.browser.create('page', 'https://private.example.test/', 'workspace')
  const page = { ...snapshot, kind: 'browser' as const, workspaceId: 'workspace', regionId: 'r', browserId: snapshot.id, mode: 'private' as const }
  const tab = createWorkbenchTab('page', page)
  await act(async () => work.start([{ kind: 'tab', tab, zoneId: null }]))
  const id = work.active!.id
  await act(async () => work.show('history'))
  await dom.click(rename)
  await type(editor, 'Invalid\u2028name')
  await dom.press('Enter', {}, input(editor))
  expect(dom.container.querySelector('[role="alert"]')?.textContent).toContain('one line')
  expect(work.local[0]?.title).toBeUndefined()
  await type(editor, 'Local draft')
  await dom.press('Enter', {}, input(editor))
  expect(names()[0]).toBe('Local draft')
  const submission = { target: first.target, label: 'Compare', citations: false, prompt: 'Original prompt', agentName: 'Reader',
    question: 'Original question', sources: [{ page: { page, regionId: page.regionId }, material: { index: 1, title: 'Page', url: page.url } }],
    delivery: { operationId: 'private-task', reference: first.target } }
  await act(async () => work.submitted(id, submission))
  expect(work.active?.submission?.prompt).toBe('Original prompt')
  expect(dom.container.querySelector('h3')?.textContent).toBe('Local draft')
  await act(async () => work.show('history'))
  await type(search, 'original question')
  expect(names()).toEqual(['Local draft'])
  await dom.click(rename)
  await type(editor, 'Local result')
  await dom.press('Enter', {}, input(editor))
  expect(names()).toEqual(['Local result'])
  expect(history).toHaveBeenCalledOnce()
})

it('keeps a name on its original row while the archive resolves and the view changes before a failed save', async () => {
  const history = index()
  const archive = Promise.withResolvers<Awaited<ReturnType<typeof api.ui.readWorkbenchInputArchive>>>()
  vi.spyOn(api.ui, 'readWorkbenchInputArchive').mockReturnValue(archive.promise)
  await open()
  await dom.click('.survey-task')
  await dom.click(rename)
  const original = input(editor)
  await type(editor, 'Keep through refresh')
  await act(async () => archive.resolve({ entries: [], nextCursor: null }))
  expect(input(editor)).toBe(original)
  expect(input(editor).value).toBe('Keep through refresh')
  const write = Promise.withResolvers<SurveyDeriveRecord[]>()
  history.mockReturnValueOnce(write.promise)
  await dom.click(field('Save task name'))
  await open('other')
  expect(input(editor)).toBeNull()
  await act(async () => write.reject(new Error('Unavailable')))
  expect(dom.container.textContent).not.toContain('Keep through refresh')
  await open()
  expect(input(editor).value).toBe('Keep through refresh')
  expect(dom.container.querySelector('[role="alert"]')?.textContent).toContain('not saved')
  await dom.click(field('Save task name'))
  expect(names()).toEqual(['Keep through refresh', first.title])
  expect(history.mock.calls[1]).toEqual(history.mock.calls.at(-1))
})

const checks = '.survey-task-entry input[type="checkbox"]'
const selectAll = field('Select all matching saved tasks')
const active = '.survey-task-views button:first-child'
const archived = '.survey-task-views button:last-child'
const checked = () => [...dom.container.querySelectorAll(checks + ':checked')].map(box =>
  box.closest('article')?.querySelector('strong')?.textContent)
async function bulk(text: string) {
  const button = [...dom.container.querySelectorAll<HTMLButtonElement>('.survey-task-bulk button')].find(node => node.textContent === text)
  expect(button, text).toBeDefined()
  await act(async () => button!.click())
}

it('sorts pinned tasks first, keeps archived results separate, restores to recent and sends one change per batch', async () => {
  const history = index()
  const archive = vi.spyOn(api.ui, 'readWorkbenchInputArchive')
  const inspect = vi.spyOn(api.sessions, 'inspectInput')
  await open()
  await dom.click('.survey-task-entry:last-child input')
  expect(input(selectAll).indeterminate).toBe(true)
  await bulk('Pin')
  expect(names()).toEqual([first.title, second.title])
  expect(checked()).toEqual([])
  expect(input(checks).closest('article')?.textContent).toContain('Pinned')
  await dom.click(checks)
  await dom.click(selectAll)
  expect(checked()).toEqual([first.title, second.title])
  await bulk('Archive')
  expect(names()).toEqual([])
  expect(input(archived).textContent).toBe('Archived 2')
  await dom.click(archived)
  expect(names()).toEqual([second.title, first.title])
  await type(search, 'query-first')
  await dom.click(checks)
  expect(input(selectAll).checked).toBe(true)
  await bulk('Restore')
  expect(history.mock.calls.at(-1)?.[1]).toMatchObject({ kind: 'manage', action: 'restore', expected: [{ operationId: first.operationId }] })
  expect(names()).toEqual([])
  await dom.click(active)
  expect(names()).toEqual([first.title])
  expect(input(checks).closest('article')?.textContent).not.toContain('Pinned')
  expect(history).toHaveBeenCalledTimes(4)
  expect(archive).not.toHaveBeenCalled()
  expect(inspect).not.toHaveBeenCalled()
})

it('clears selection on filter changes and cancels removal before submitting the exact visible records', async () => {
  const history = index()
  await open()
  await dom.click(checks)
  await dom.click(selectAll)
  await type(search, 'query-first')
  expect(checked()).toEqual([])
  await dom.click(checks)
  await bulk('Remove…')
  expect(dom.container.textContent).toContain('Original messages stay')
  await bulk('Cancel')
  expect(checked()).toEqual([first.title])
  await dom.press('Escape', {}, input(checks))
  expect(work.listing).toBe(true)
  expect(checked()).toEqual([])
  expect(history).toHaveBeenCalledOnce()
  await dom.click(checks)
  await bulk('Remove…')
  await bulk('Remove 1 task')
  expect(history).toHaveBeenLastCalledWith('work', { kind: 'manage', action: 'remove', expected: [first] })
  await type(search, '')
  expect(names()).toEqual([second.title])
})

it('retains the original selection through an unconfirmed batch and retries only in the original environment', async () => {
  const history = index()
  await open()
  await dom.click(checks)
  await dom.click(selectAll)
  await bulk('Remove…')
  const write = Promise.withResolvers<SurveyDeriveRecord[]>()
  history.mockReturnValueOnce(write.promise)
  await bulk('Remove 2 tasks')
  expect(input(checks).disabled).toBe(true)
  await open('other')
  await act(async () => write.reject(new Error('History unavailable')))
  expect(dom.container.textContent).not.toContain('unconfirmed')
  expect(checked()).toEqual([])
  await open()
  expect(checked()).toEqual([second.title, first.title])
  expect(dom.container.querySelector('[role="alert"]')?.textContent).toContain('unconfirmed')
  await bulk('Remove 2 tasks')
  expect(history.mock.calls[1]).toEqual(history.mock.calls.at(-1))
  expect(names()).toEqual([])
  expect(checked()).toEqual([])
})

it('keeps pending names and unsent drafts out of a bulk write and never reselects a different record', async () => {
  const history = index()
  await open()
  await act(async () => work.start([]))
  await act(async () => work.show('history'))
  await dom.click('.survey-task-entry:nth-child(2) ' + rename)
  await type(editor, 'Keep my unsaved name')
  expect(dom.container.querySelectorAll(checks)).toHaveLength(1)
  await dom.click(checks)
  expect(input(selectAll).checked).toBe(true)
  await bulk('Archive')
  expect(history).toHaveBeenLastCalledWith('work', { kind: 'manage', action: 'archive', expected: [first] })
  expect(names()).toEqual(['Continue draft', second.title])
  expect(input(editor).value).toBe('Keep my unsaved name')
  await dom.press('Escape', {}, input(editor))
  await dom.click(checks)
  history.mockResolvedValueOnce([{ ...second, title: 'Renamed elsewhere' }])
  await bulk('Remove…')
  await bulk('Remove 1 task')
  expect(names()).toEqual(['Continue draft', 'Renamed elsewhere'])
  expect(checked()).toEqual([])
  expect(dom.container.querySelector('[role="alert"]')?.textContent).toContain('Tasks changed')
  expect(dom.container.querySelector('.survey-task-bulk')).toBeNull()
})

it('offers single-task actions next to the result and links the named archive receipt to the correct list', async () => {
  index()
  await open()
  const links = '.survey-task-entry:last-child .survey-task-links'
  await dom.click(links + ' button:not(.survey-task-toggle)')
  expect(names()).toEqual([first.title, second.title])
  await dom.click('.survey-task-links button:last-of-type')
  expect(names()).toEqual([second.title])
  expect(input('.survey-task-done').textContent).toContain(first.title)
  await dom.click('.survey-task-done button')
  expect(names()).toEqual([first.title])
  expect(input(links).textContent).toContain('Restore')
  await dom.click(links + ' button:last-of-type')
  await dom.click('.survey-task-done button')
  expect(names()).toEqual([second.title, first.title])
  await dom.click('.survey-task')
  await dom.click('.survey-derive-receipt .survey-task-links button')
  expect(input('.survey-derive-receipt .survey-task-links').textContent).toContain('Unpin')
  expect(work.active?.record?.operationId).toBe(second.operationId)
})

it('clears a stale removal confirmation in a single step after a selected receipt changes', async () => {
  const history = index()
  await open()
  await dom.click(checks)
  await dom.click(selectAll)
  await bulk('Remove…')
  await dom.click('.survey-task')
  await dom.click(rename)
  await type(editor, 'Updated receipt')
  await dom.press('Enter', {}, input(editor))
  await dom.click(field('Choose Derive task'))
  expect(dom.container.querySelector('[role="alert"]')?.textContent).toContain('Tasks changed')
  await dom.click('.survey-task-feedback button')
  expect(dom.container.querySelector('[role="alert"]')).toBeNull()
  expect(checked()).toEqual([])
  expect(names()).toEqual(['Updated receipt', first.title])
  expect(history.mock.calls.map(([, change]) => change?.kind)).toEqual([undefined, 'rename'])
})

const markers = () => [...dom.container.querySelectorAll('.survey-task .survey-task-identity')].map(node => node.textContent)

it('keeps namesake markers with the original task across filtering, pinning, archival and cold remount without fetching inputs', async () => {
  const left = { ...first, title: 'Study A', operationId: 'one-0123' }
  const right = { ...left, title: 'ＳＴＵＤＹ   a', operationId: 'two-0123' }
  let records: SurveyDeriveRecord[] = [right, left]
  vi.spyOn(api.ui, 'surveyDeriveHistory').mockImplementation(async (_, change) => {
    if (change) records = updateSurveyDeriveHistory(records, change)
    return records
  })
  const archive = vi.spyOn(api.ui, 'readWorkbenchInputArchive')
  const inspect = vi.spyOn(api.sessions, 'inspectInput')
  await open()
  const initial = markers()
  expect(initial).toHaveLength(2)
  expect(new Set(initial).size).toBe(2)
  await type(search, initial[1]!)
  expect(names()).toEqual([left.title])
  expect(markers()).toEqual([initial[1]])
  await type(search, '')
  await dom.click('.survey-task-entry:last-child input[type="checkbox"]')
  await bulk('Pin')
  expect(markers()).toEqual([...initial].reverse())
  await dom.click(checks)
  await bulk('Archive')
  expect(markers()).toEqual([initial[0]])
  await dom.render(null)
  records.reverse()
  await open()
  expect(markers()).toEqual([initial[0]])
  await dom.click(archived)
  expect(markers()).toEqual([initial[1]])
  expect(archive).not.toHaveBeenCalled()
  expect(inspect).not.toHaveBeenCalled()
  await dom.click('.survey-task')
  expect(work.active?.record?.operationId).toBe(left.operationId)
  expect(input('.survey-derive-receipt .survey-task-identity').textContent).toBe(initial[1])
})

it('distinguishes identical operations on different targets and drops both markers when a rename removes the ambiguity', async () => {
  const other = { ...first, target: second.target }
  let records = [first, other]
  vi.spyOn(api.ui, 'surveyDeriveHistory').mockImplementation(async (_, change) => {
    if (change) records = updateSurveyDeriveHistory(records, change)
    return records
  })
  await open()
  expect(new Set(markers()).size).toBe(2)
  await dom.click(rename)
  await type(editor, 'Another title')
  await dom.press('Enter', {}, input(editor))
  expect(names()).toEqual(['Another title', first.title])
  expect(markers()).toEqual([])
})

it('disambiguates a draft and an unconfirmed window task without adding a history entry', async () => {
  const history = vi.spyOn(api.ui, 'surveyDeriveHistory').mockResolvedValue([{ ...first, title: 'Continue draft' }])
  await open()
  await act(async () => work.start([]))
  const id = work.active!.id
  await act(async () => work.show('history'))
  expect(markers()).toEqual(['Draft 1', 'irst'])
  await act(async () => work.submitted(id, { target: first.target, agentName: 'Reader', label: 'Continue draft',
    question: 'Check those pages', prompt: 'Original prompt', citations: false, sources: [] }))
  await act(async () => work.show('history'))
  expect(markers()).toEqual(['Local 1', 'irst'])
  expect(history).toHaveBeenCalledOnce()
})
