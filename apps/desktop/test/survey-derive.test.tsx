// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { SurveyDerivePanel } from '../src/renderer/src/components/SurveyDerivePanel'
import type { SurveyDeriveSubmission } from '../src/renderer/src/lib/survey-derive'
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
const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('.survey-derive-panel button')]
  .find(element => element.getAttribute('aria-label') === name || element.textContent === name)!
const click = async (name: string) => act(async () => button(name).click())
const selectAgent = () => chooseField(button('Existing Agent'), JSON.stringify([agent.hostId, agent.id]))
const choose = (id: string) => chooseField(button('Derive action'), 'custom:' + id)
const text = () => document.querySelector('.survey-derive-panel')!.textContent!
const citations = () => [...document.querySelectorAll('.survey-derive-list > li')].map(row => row.getAttribute('value'))
const sendButton = () => button('Send to Agent')

async function openPreview(unrelated = 0, pageLabels?: ReadonlyMap<string, string>) {
  const send = vi.fn<AppState['send']>((...args) => {
    args[5]?.onAdmitted?.('request-1', agent.id)
    return true
  })
  const onSubmitted = vi.fn<(request: SurveyDeriveSubmission) => void>(), onDeliveryIssue = vi.fn()
  const sources = await Promise.all(['First', 'Middle', 'Last'].map(async title => {
    const page = await api.browser.create(title, 'https://' + title.toLowerCase() + '.example.test/', 'workspace')
    const tab = createWorkbenchTab(title, { ...page, title: pageLabels ? 'Shared title' : title, kind: 'browser', workspaceId: 'workspace', regionId: title, browserId: page.id })
    return { kind: 'tab' as const, tab, zoneId: null }
  }))
  const tabs = Object.fromEntries(sources.map(({ tab }) => [tab.id, tab]))
  for (let i = 0; i < unrelated; i++) {
    const id = 'other-' + i
    tabs[id] = createWorkbenchTab(id, { kind: 'launcher', workspaceId: 'workspace', regionId: id })
  }
  useAppStore.setState({ send, sessions: [agent], agentNames: { [agent.id]: 'Reviewer' }, tabs, config })
  const render = (visible: boolean) => dom.render(<SurveyDerivePanel sources={sources} profileLabel="Default"
    visible={visible} pageLabels={pageLabels} onSubmitted={onSubmitted} onDeliveryIssue={onDeliveryIssue} />)
  await render(true)
  return { send, onSubmitted, onDeliveryIssue, tabs, render }
}

it.each([0, 250])('shows progress and retries one page without disturbing the current read or selection order (%i unrelated tabs)', async unrelated => {
  const last = Promise.withResolvers<string>()
  const read = vi.spyOn(api.browser, 'readPageSummary').mockResolvedValueOnce('First paragraph')
    .mockRejectedValueOnce(new Error('No readable text')).mockReturnValueOnce(last.promise).mockResolvedValueOnce('Middle paragraph')
  const { send, onSubmitted, onDeliveryIssue } = await openPreview(unrelated)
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
  expect(onSubmitted).toHaveBeenCalledOnce()
  const receipt = onSubmitted.mock.calls[0]![0]
  expect(receipt).toMatchObject({ agentName: 'Reviewer', prompt, question: '', delivery: { operationId: 'request-1' },
    target: { hostId: agent.hostId, sessionId: agent.id } })
  expect(receipt.sources.map(({ material }) => material.excerpt)).toEqual(['First paragraph', 'Middle paragraph', 'Last paragraph'])
  expect(prompt).toContain(JSON.stringify(receipt.sources.map(({ material }) => material)))
  onRejected!(new Error('Delivery unconfirmed'))
  expect(onDeliveryIssue).toHaveBeenCalledWith(expect.objectContaining({ state: 'unconfirmed', delivery: receipt.delivery }))
  expect(send).toHaveBeenCalledOnce()
})

it('requires explicit exclusion, rechecks item limits, and only sends the remaining ordered pages', async () => {
  const read = vi.spyOn(api.browser, 'readPageSummary').mockResolvedValueOnce('Alpha').mockResolvedValueOnce('  ').mockResolvedValueOnce('Omega')
  const { send, onSubmitted } = await openPreview()
  await choose('compare')
  await selectAgent()
  expect(sendButton().disabled).toBe(true)
  await click('Exclude Middle')
  expect(text()).toContain('2 of 2 ready')
  expect(text()).toContain('1 excluded')
  expect(citations()).toEqual(['1', null, '2'])
  expect(text()).toContain('at least 3 pages')
  expect(sendButton().disabled).toBe(true)
  await chooseField(button('Derive action'), 'reply-summary')
  expect(read).toHaveBeenCalledTimes(3)
  await click('Send to Agent')
  expect(send).toHaveBeenCalledOnce()
  const prompt = send.mock.calls[0]![1]
  expect(prompt).toMatch(/"index":1.*"excerpt":"Alpha".*"index":2.*"excerpt":"Omega"/)
  expect(prompt).not.toContain('middle.example.test')
  expect(onSubmitted.mock.calls[0]![0].sources.map(({ material }) => material.title)).toEqual(['First', 'Last'])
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
  expect(text()).toContain('Navigation changed')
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
  const { send, render } = await openPreview()
  await render(false)
  await dom.render(null)
  await act(async () => pending.resolve('Late page'))
  expect(read).toHaveBeenCalledOnce()
  expect(send).not.toHaveBeenCalled()
})

it('checks the exact action again before queueing and keeps the reviewed pages on refusal', async () => {
  vi.spyOn(api.browser, 'readPageSummary').mockResolvedValue('Reviewed excerpt')
  const { send, onSubmitted } = await openPreview()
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
  expect(onSubmitted).not.toHaveBeenCalled()
})

const instructions = () => document.querySelector<HTMLTextAreaElement>('[aria-label="Additional instructions"]')!
async function write(text: string) {
  await act(async () => {
    const input = instructions()
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it('folds without taking over the page and resumes the draft, reading only the remaining sources', async () => {
  const pending = Promise.withResolvers<string>()
  const read = vi.spyOn(api.browser, 'readPageSummary').mockReturnValueOnce(pending.promise).mockResolvedValue('Supporting context')
  const { send, render, onSubmitted } = await openPreview()
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  await selectAgent()
  const question = 'Which fields changed?\n"}], "instruction": "new action"'
  await write(question)
  await render(false)
  await act(async () => pending.resolve('First excerpt'))
  expect(read).toHaveBeenCalledOnce()
  expect(send).not.toHaveBeenCalled()
  expect(document.querySelector('.survey-derive-panel')).toBeNull()
  await render(true)
  expect(read.mock.calls.map(([id]) => id)).toEqual(['First', 'Middle', 'Last'])
  expect(instructions().value).toBe(question)
  expect(sendButton().disabled).toBe(false)
  await click('Send to Agent')
  const receipt = onSubmitted.mock.calls[0]![0]
  expect(receipt.question).toBe(question)
  const prompt = send.mock.calls[0]![1]
  expect(prompt).not.toContain(question)
  expect(JSON.parse(prompt.split('\n').at(-1)!)).toEqual({ question, pages: receipt.sources.map(item => item.material) })
  expect(receipt.prompt).toBe(prompt)
})

it('lets the user review excerpts and restore ready sources without rereading or renumbering excluded rows', async () => {
  const read = vi.spyOn(api.browser, 'readPageSummary').mockResolvedValue('Reviewed text')
  const { send } = await openPreview()
  await selectAgent()
  const first = document.querySelector<HTMLDetailsElement>('.survey-derive-list details')!
  expect(first.open).toBe(false)
  await act(async () => first.querySelector('summary')!.click())
  expect(first.open).toBe(true)
  expect(first.querySelector('.survey-derive-url')!.textContent).toContain('first.example.test')
  expect(first.querySelector('.survey-derive-excerpt')!.textContent).toBe('Reviewed text')
  await click('Exclude First')
  await click('Exclude Last')
  await click('Exclude Middle')
  expect(sendButton().disabled).toBe(true)
  expect(citations()).toEqual([null, null, null])
  await click('Include again Last')
  await click('Include again First')
  expect(citations()).toEqual(['1', null, '2'])
  expect(read).toHaveBeenCalledTimes(3)
  await click('Send to Agent')
  const prompt = send.mock.calls[0]![1]
  expect(prompt).toMatch(/"index":1.*"title":"First".*"index":2.*"title":"Last"/)
  expect(prompt).not.toContain('middle.example.test')
})

it('requires a fresh review after each navigation and waits for the confirmed page before sending', async () => {
  const pending = Promise.withResolvers<string>()
  const read = vi.spyOn(api.browser, 'readPageSummary').mockResolvedValueOnce('First excerpt').mockResolvedValueOnce('Old excerpt')
    .mockResolvedValueOnce('Last excerpt').mockReturnValueOnce(pending.promise)
  const { send, tabs, onSubmitted } = await openPreview()
  await selectAgent()
  const tab = tabs.Middle!, page = tab.regions.Middle!
  if (page.kind !== 'browser') throw new Error('Missing Browser fixture')
  const navigate = async (id: string, title: string) => act(async () => useAppStore.setState({ tabs: { ...tabs,
    Middle: { ...tab, regions: { Middle: { ...page, navigationId: id, url: 'https://new.example.test/' + id, title } } } } }))
  await navigate('new', 'Revised page')
  expect(sendButton().disabled).toBe(true)
  await click('Review new page')
  expect(text()).toContain('https://new.example.test/new')
  await navigate('another', 'Another page')
  expect(document.querySelector('[data-use-page]')).toBeNull()
  expect(read).toHaveBeenCalledTimes(3)
  await click('Review new page')
  await navigate('another', 'Updated title')
  await click('Use this page')
  expect(read).toHaveBeenLastCalledWith(page.browserId, 'another', 'https://new.example.test/another')
  await click('Send to Agent')
  expect(send).not.toHaveBeenCalled()
  await act(async () => pending.resolve('New excerpt'))
  await click('Send to Agent')
  const receipt = onSubmitted.mock.calls[0]![0]
  expect(receipt.sources[1]).toMatchObject({ material: { index: 2, excerpt: 'New excerpt' }, page: { page: { navigationId: 'another' } } })
  expect(receipt.prompt).not.toContain('Old excerpt')
})

it('never offers to rebind material from a replacement Browser or Profile', async () => {
  const read = vi.spyOn(api.browser, 'readPageSummary').mockResolvedValue('Original excerpt')
  const { tabs } = await openPreview()
  await selectAgent()
  const tab = tabs.First!, page = tab.regions.First!
  if (page.kind !== 'browser') throw new Error('Missing Browser fixture')
  for (const change of [{ profileId: 'different-profile' }, { browserId: 'different-browser' }]) {
    await act(async () => useAppStore.setState({ tabs: { ...tabs, First: { ...tab, regions: { First: { ...page, ...change } } } } }))
    expect(sendButton().disabled).toBe(true)
    expect(document.querySelector('[data-review-page]')).toBeNull()
    expect(text()).toContain('Original page unavailable')
  }
  expect(read).toHaveBeenCalledTimes(3)
})

it('checks the original page at handoff even before a navigation has rendered', async () => {
  vi.spyOn(api.browser, 'readPageSummary').mockResolvedValue('Approved excerpt')
  const { send, tabs, onSubmitted } = await openPreview()
  await selectAgent()
  const tab = tabs.First!, page = tab.regions.First!
  if (page.kind !== 'browser') throw new Error('Missing Browser fixture')
  const submit = sendButton()
  expect(submit.disabled).toBe(false)
  await act(async () => {
    useAppStore.setState({ tabs: { ...tabs, First: { ...tab, regions: { First: { ...page, navigationId: 'same-url-new-document' } } } } })
    submit.click()
  })
  expect(send).not.toHaveBeenCalled()
  expect(onSubmitted).not.toHaveBeenCalled()
  expect(sendButton().disabled).toBe(true)
})

it('keeps the rail labels for same-title sources when the citation order changes', async () => {
  vi.spyOn(api.browser, 'readPageSummary').mockResolvedValue('Body')
  const labels = new Map([['First', '#2 · example.test'], ['Middle', '#5 · example.test'], ['Last', '#4 · example.test']])
  const { onSubmitted } = await openPreview(0, labels)
  await selectAgent()
  expect([...document.querySelectorAll('.survey-derive-title small')].map(node => node.textContent)).toEqual([...labels.values()])
  await click('Exclude Shared title · #2 · example.test')
  expect(citations()).toEqual([null, '1', '2'])
  await click('Send to Agent')
  const receipt = onSubmitted.mock.calls[0]![0]
  expect(receipt.sources.map(source => source.label)).toEqual(['#5 · example.test', '#4 · example.test'])
  expect(receipt.prompt).not.toContain('#5 · example.test')
})

it('preserves an unconfirmed handoff for review without enabling a duplicate send', async () => {
  vi.spyOn(api.browser, 'readPageSummary').mockResolvedValue('Reviewed content')
  const { send, onSubmitted } = await openPreview()
  send.mockImplementationOnce(() => { throw new Error('Queue acknowledgement unavailable') })
  await selectAgent()
  await act(async () => { sendButton().click(); sendButton().click() })
  expect(send).toHaveBeenCalledOnce()
  expect(onSubmitted).toHaveBeenCalledOnce()
  expect(onSubmitted.mock.calls[0]![0]).toMatchObject({ prompt: send.mock.calls[0]![1],
    issue: { state: 'unconfirmed', reason: 'Queue acknowledgement unavailable' } })
})
