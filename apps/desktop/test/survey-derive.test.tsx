// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { SurveyBatchDialog } from '../src/renderer/src/components/SurveyBatchDialog'
import { api } from '../src/renderer/src/lib/api'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'
import { useAppStore, type AppState } from '../src/renderer/src/store'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'
import { chooseField } from './helpers/selection-field'

const dom = composerDOM()
const agent = composerSession('survey-reader')
const compare = { id: 'compare', label: 'Compare all', base: 'new-agent' as const, instruction: 'Compare the page excerpts.',
  inputConditions: { scope: 'excerpts' as const, browser: true, minItems: 3 } }
const links = { ...compare, id: 'links', label: 'Review links', instruction: 'Review the links.',
  inputConditions: { scope: 'references' as const, browser: true, minItems: 1 } }
const config = { ...composerConfig, agentDerivedActions: { actions: [compare, links] } }
const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('.survey-batch-dialog button')]
  .find(element => element.getAttribute('aria-label') === name || element.textContent === name)!
const click = async (name: string) => act(async () => button(name).click())
const selectAgent = () => chooseField(button('Existing Agent'), JSON.stringify([agent.hostId, agent.id]))
const choose = (id: string) => chooseField(button('Derive action'), 'custom:' + id)
const text = () => document.querySelector('.survey-batch-dialog')!.textContent!
const citations = () => [...document.querySelectorAll('.survey-batch-list > li')].map(row => row.getAttribute('value'))
const sendButton = () => button('Send to Agent')

async function openPreview(unrelated = 0) {
  const send = vi.fn<AppState['send']>(() => true), dismiss = vi.fn(), notice = vi.fn(), report = vi.fn()
  const sources = await Promise.all(['First', 'Middle', 'Last'].map(async title => {
    const page = await api.browser.create(title, 'https://' + title.toLowerCase() + '.example.test/', 'workspace')
    const tab = createWorkbenchTab(title, { ...page, title, kind: 'browser', workspaceId: 'workspace', regionId: title, browserId: page.id })
    return { kind: 'tab' as const, tab, zoneId: null }
  }))
  const tabs = Object.fromEntries(sources.map(({ tab }) => [tab.id, tab]))
  for (let i = 0; i < unrelated; i++) {
    const id = 'other-' + i
    tabs[id] = createWorkbenchTab(id, { kind: 'launcher', workspaceId: 'workspace', regionId: id })
  }
  useAppStore.setState({ send, sessions: [agent], agentNames: { [agent.id]: 'Reviewer' }, tabs, config })
  await dom.render(<SurveyBatchDialog batch={{ kind: 'derive', sources }} visible catalog={null}
    dismiss={dismiss} notice={notice} report={report} complete={vi.fn()} close={vi.fn()} review={vi.fn()} />)
  return { send, dismiss, notice, report, tabs }
}

it.each([0, 250])('shows progress and retries one page without disturbing the current read or selection order (%i unrelated tabs)', async unrelated => {
  const last = Promise.withResolvers<string>()
  const read = vi.spyOn(api.browser, 'readPageSummary').mockResolvedValueOnce('First paragraph')
    .mockRejectedValueOnce(new Error('No readable text')).mockReturnValueOnce(last.promise).mockResolvedValueOnce('Middle paragraph')
  const { send, notice, report, dismiss } = await openPreview(unrelated)
  expect(text()).toContain('1 of 3 ready · 1 failed')
  expect(text()).toContain('First paragraph')
  expect(text()).toContain('No readable text')
  expect(text()).toContain('LastReading…')
  await selectAgent()
  expect(sendButton().disabled).toBe(true)
  await click('Retry Middle')
  expect(text()).toContain('MiddleWaiting')
  expect(text()).toContain('First paragraph')
  expect(read).toHaveBeenCalledTimes(3)
  await act(async () => last.resolve('Last paragraph'))
  expect(read.mock.calls.map(([id]) => id)).toEqual(['First', 'Middle', 'Last', 'Middle'])
  expect(text()).toContain('3 of 3 ready')
  expect(sendButton().disabled).toBe(false)
  await act(async () => { sendButton().click(); sendButton().click() })
  expect(send).toHaveBeenCalledOnce()
  const [id, prompt, onRejected] = send.mock.calls[0]!
  expect(id).toBe(agent.id)
  expect(prompt).toMatch(/First paragraph[\s\S]+Middle paragraph[\s\S]+Last paragraph/)
  expect(notice).toHaveBeenCalledWith(expect.stringContaining('queued for Reviewer · local / survey-reader · 3 pages'))
  expect(dismiss).toHaveBeenCalledOnce()
  onRejected!(new Error('Delivery unconfirmed'))
  expect(report).toHaveBeenCalledWith(expect.stringContaining('Reviewer · local / survey-reader'))
  expect(send).toHaveBeenCalledOnce()
})

it('requires explicit exclusion, rechecks item limits, and only sends the remaining ordered pages', async () => {
  const read = vi.spyOn(api.browser, 'readPageSummary').mockResolvedValueOnce('Alpha').mockResolvedValueOnce('  ').mockResolvedValueOnce('Omega')
  const { send, notice } = await openPreview()
  await choose('compare')
  await selectAgent()
  expect(sendButton().disabled).toBe(true)
  await click('Exclude Middle')
  expect(text()).toContain('2 of 2 ready · 1 excluded')
  expect(citations()).toEqual(['1', null, '2'])
  expect(text()).toContain('at least 3 pages')
  expect(sendButton().disabled).toBe(true)
  await chooseField(button('Derive action'), 'reply-summary')
  await selectAgent()
  expect(read).toHaveBeenCalledTimes(3)
  await click('Send to Agent')
  expect(send).toHaveBeenCalledOnce()
  const prompt = send.mock.calls[0]![1]
  expect(prompt).toMatch(/"index":1.*"excerpt":"Alpha".*"index":2.*"excerpt":"Omega"/)
  expect(prompt).not.toContain('middle.example.test')
  expect(notice).toHaveBeenCalledWith(expect.stringContaining('2 pages'))
})

it('keeps the Agent when including a failed page again and verifies its original navigation at send', async () => {
  const read = vi.spyOn(api.browser, 'readPageSummary').mockRejectedValueOnce(new Error('Unavailable')).mockResolvedValue('Original')
  const { send, tabs } = await openPreview()
  await selectAgent()
  await click('Exclude First')
  expect(sendButton().disabled).toBe(false)
  expect(citations()).toEqual([null, '1', '2'])
  await click('Include again First')
  expect(citations()).toEqual(['1', '2', '3'])
  expect(read.mock.calls.map(([id]) => id)).toEqual(['First', 'Middle', 'Last', 'First'])
  const tab = tabs.First!, page = tab.regions.First!
  if (page.kind !== 'browser') throw new Error('Missing Browser fixture')
  await act(async () => useAppStore.setState({ tabs: { ...tabs,
    First: { ...tab, regions: { First: { ...page, navigationId: 'new-document' } } } } }))
  await click('Send to Agent')
  expect(send).not.toHaveBeenCalled()
  expect(text()).toContain('First changed')
  expect(sendButton().disabled).toBe(true)
  await click('Exclude First')
  await click('Send to Agent')
  expect(send).toHaveBeenCalledOnce()
  expect(send.mock.calls[0]![1]).not.toContain('first.example.test')
})

it('discards a late excerpt after switching to links, and never targets a replacement Agent', async () => {
  const pending = Promise.withResolvers<string>()
  const read = vi.spyOn(api.browser, 'readPageSummary').mockReturnValueOnce(pending.promise)
  const { send } = await openPreview()
  expect(text()).toContain('0 of 3 ready')
  await choose('links')
  await selectAgent()
  await act(async () => pending.resolve('Excluded body'))
  expect(read).toHaveBeenCalledOnce()
  expect(text()).not.toContain('Excluded body')
  expect(text()).toContain('3 of 3 ready')
  await act(async () => useAppStore.setState({ sessions: [{ ...agent, control: { ...agent.control, agentSessionId: 'replacement' } }] }))
  await click('Send to Agent')
  expect(send).not.toHaveBeenCalled()
  expect(text()).toContain('Agent unavailable')
  await act(async () => useAppStore.setState({ sessions: [agent] }))
  await click('Send to Agent')
  expect(send).toHaveBeenCalledOnce()
  expect(send.mock.calls[0]![1]).not.toContain('Excluded body')
})

it('does not start the next read or deliver after dismissing a pending preview', async () => {
  const pending = Promise.withResolvers<string>()
  const read = vi.spyOn(api.browser, 'readPageSummary').mockReturnValueOnce(pending.promise)
  const { send, dismiss } = await openPreview()
  await click('Cancel')
  expect(dismiss).toHaveBeenCalledOnce()
  await dom.render(null)
  await act(async () => pending.resolve('Late page'))
  expect(read).toHaveBeenCalledOnce()
  expect(send).not.toHaveBeenCalled()
})

it('checks the exact action again before queueing and keeps the reviewed pages on refusal', async () => {
  vi.spyOn(api.browser, 'readPageSummary').mockResolvedValue('Reviewed excerpt')
  const { send, notice, dismiss } = await openPreview()
  await choose('compare')
  await selectAgent()
  await act(async () => useAppStore.setState({ config: { ...config, agentDerivedActions: { actions: [
    { ...compare, instruction: 'Different instructions.' }
  ] } } }))
  await click('Send to Agent')
  expect(send).not.toHaveBeenCalled()
  expect(text()).toContain('This action changed')
  await act(async () => useAppStore.setState({ config }))
  send.mockReturnValueOnce(false)
  await click('Send to Agent')
  expect(send).toHaveBeenCalledOnce()
  expect(text()).toContain('could not be queued')
  expect(text()).toContain('Reviewed excerpt')
  expect(notice).not.toHaveBeenCalled()
  expect(dismiss).not.toHaveBeenCalled()
})
