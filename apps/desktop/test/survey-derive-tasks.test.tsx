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
