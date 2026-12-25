// @vitest-environment happy-dom
import { conversationPagePortFixture } from './helpers/conversation-page-port-fixture'
import { createHash } from 'node:crypto'
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import type { SurveyDeriveRecord } from '../src/shared/survey-derive-history'
import { searchTaskText } from '../src/renderer/src/lib/survey-task-search'
import { SurveyDeriveReceipt, SurveyDeriveWorkspace, useSurveyDerive, type Workspace } from '../src/renderer/src/components/SurveyDeriveWorkspace'
import { api } from '../src/renderer/src/lib/api'
import * as replies from '../src/renderer/src/lib/focus-replies'
import { browserPrompt } from '../src/renderer/src/lib/survey-batch'
import type { SurveyDeriveSubmission } from '../src/renderer/src/lib/survey-derive'
import { surveyDeriveRecord, useSurveyDeriveRestore } from '../src/renderer/src/lib/survey-derive-record'
import { useSurveyDeriveConversation } from '../src/renderer/src/lib/survey-derive-delivery'
import type { BrowserWorkbenchSurface } from '../src/renderer/src/lib/workbench-tabs'
import { useAppStore, type AgentSteerQueueEntry } from '../src/renderer/src/store'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'

vi.hoisted(() => vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true))
const dom = composerDOM()
const { id, control } = composerSession()
const target = { hostId: control.hostId, sessionId: control.agentSessionId, presentationSessionId: id }
const operationId = 'review-1', runId = control.run.runId
const key = { kind: 'prompt' as const, agentSessionId: target.sessionId, expectedRun: control.run, submissionId: operationId }
const ref = { key, waitGeneration: 1 }
const question = 'Which? 🧩\n[2] "quoted"'
const locate = vi.fn()

function task(ask = question): SurveyDeriveSubmission {
  const sources = [1, 2].map(index => {
    const regionId = 'region-' + index, browserId = 'browser-' + index
    const page: BrowserWorkbenchSurface = { kind: 'browser', browserId, id: browserId, regionId, workspaceId: 'work',
      navigationId: 'document', profileId: 'profile', mode: 'normal', title: 'Same title', url: 'https://one.test/secret',
      loading: false, canGoBack: false, canGoForward: false, viewport: 'responsive', error: null, driving: false, appLinkPrompt: null }
    return { page: { page, regionId }, material: { index, title: page.title, url: page.url,
      ...(ask ? { excerpt: 'source ' + index + ' [1] } ]' } : {}) } }
  })
  const prompt = browserPrompt({ id: 'review', label: 'Review', base: 'new-agent', instruction: 'Read 🦊',
    inputConditions: { browser: true, citations: true, scope: ask ? 'excerpts' : 'references', minItems: 1 } },
    sources.map(item => item.material), ask)
  return { sources, target, prompt, delivery: { operationId, runId, reference: target }, label: 'Review',
    citations: true, agentName: 'Reader', question: ask }
}

function archived(text: string): AgentSteerQueueEntry {
  return { taskDelivery: true, archived: true, status: 'deferred', operationId, runId, text, directInputControl: control,
    directInputBinding: { expectedRun: control.run, admissionIntent: { kind: 'manual-actor' } },
    inputReceipt: { key, ref, persistence: 'confirmed', status: 'admitted', observation: 'closed', admission: null,
      control: { ref, state: 'dispatch-authorized', gateId: 'gate', at: 1 } } }
}

function Open({ record }: { record: SurveyDeriveRecord }) {
  const { submission, state, retry } = useSurveyDeriveRestore(record)
  const { canOpen } = useSurveyDeriveConversation(record.target)
  if (!submission) return <button data-retry data-can-open={canOpen} onClick={retry}>{state}</button>
  return <SurveyDeriveReceipt submission={submission} onPage={locate} remove={vi.fn()} />
}

async function read(record: SurveyDeriveRecord) {
  await dom.render(<Open record={record} />)
  await settle()
}

async function settle() {
  await vi.waitFor(async () => {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)) })
    expect(dom.container.textContent).not.toBe('loading')
  })
}

it('stores only the reviewed task address and UTF-16 range for a confirmed normal Profile', async () => {
  const submitted = task()
  const record = await surveyDeriveRecord('profile', submitted, 10)
  const material = JSON.stringify({ question, pages: submitted.sources.map(item => item.material) })
  expect(record).toEqual({ target, operationId, runId, createdAt: 10, pageCount: 2, label: 'Review', citations: true, agentName: 'Reader',
    materialStart: submitted.prompt.indexOf(material), materialLength: material.length,
    promptHash: createHash('sha256').update(submitted.prompt).digest('hex') })
  for (const invalid of [{ profileId: null }, { profileId: 'other' }, { mode: 'private' as const },
    { capsuleId: 'capsule' }, { capsuleRemote: { hostId: 'remote', runtimeId: 'other' } }]) {
    const input = task()
    Object.assign(input.sources[1]!.page.page, invalid)
    expect(await surveyDeriveRecord('profile', input, 1)).toBeUndefined()
  }
  expect(await surveyDeriveRecord('profile', { ...submitted, delivery: undefined }, 1)).toBeUndefined()
  expect(await surveyDeriveRecord('profile', { ...submitted, target: { ...target, hostId: 'other' } }, 1)).toBeUndefined()
})

it('reads only the exact cold input and reveals a cited excerpt in place without opening a Browser', async () => {
  const submitted = task(), record = (await surveyDeriveRecord('profile', submitted, 1))!
  const archive = vi.spyOn(api.ui, 'readWorkbenchInputArchive').mockResolvedValue({
    entries: [{ ownerKey: id, entry: archived(submitted.prompt) }], nextCursor: null })
  const reply = vi.spyOn(replies, 'readQueryReply').mockResolvedValue({ state: 'reply', text: 'Reviewed [2].',
    location: { record: { hostId: target.hostId, agentSessionId: id, source: { kind: 'native', providerId: 'codex',
      nativeSessionId: 'saved', recordId: 'answer' } }, revision: 'reviewed' } })
  await read(record)
  expect(archive).toHaveBeenCalledExactlyOnceWith({ ownerKey: id, operationId, limit: 2 })
  expect(dom.container.textContent).toContain(question)
  expect(dom.container.querySelector('[data-delivery]')?.getAttribute('data-delivery')).toBe('accepted')
  expect(reply).toHaveBeenCalledWith(expect.objectContaining({ input: { operationId, runId } }), [], expect.anything())
  await dom.click('.survey-derive-citation')
  const materials = [...dom.container.querySelectorAll<HTMLDetailsElement>('.survey-derive-references details')]
  expect(materials.map(node => node.open)).toEqual([false, true])
  expect(materials[1]?.textContent).toContain('source 2')
  expect(locate).not.toHaveBeenCalled()
})

it('prefers the hot row, rejects an edited or duplicate operation and never falls through to an older admission', async () => {
  const submitted = task(''), record = (await surveyDeriveRecord('profile', submitted, 1))!
  const archive = vi.spyOn(api.ui, 'readWorkbenchInputArchive')
  const entry: AgentSteerQueueEntry = { text: submitted.prompt, status: 'queued', taskDelivery: true,
    operationId, runId, directInputControl: control }
  useAppStore.setState({ agentSteerQueues: { [id]: [entry] } })
  await read(record)
  expect(dom.container.textContent).toContain('Same title')
  expect(dom.container.querySelector('[data-delivery]')?.getAttribute('data-delivery')).toBe('queued')
  for (const entries of [[{ ...entry, text: entry.text.replace('Read', 'Edit') }], [entry, entry],
    [{ ...entry, runId: 'another' }], [{ ...entry, directInputControl: { ...control, hostId: 'another' } }]]) {
    await act(async () => useAppStore.setState({ agentSteerQueues: { [id]: entries } }))
    await read({ ...record })
    expect(dom.container.textContent).toBe('unavailable')
  }
  expect(archive).not.toHaveBeenCalled()
})

it('keeps retry and the original conversation available when evidence is ambiguous or incomplete', async () => {
  const submitted = task(), record = (await surveyDeriveRecord('profile', submitted, 1))!
  const entry = { ownerKey: id, entry: archived(submitted.prompt) }
  const archive = vi.spyOn(api.ui, 'readWorkbenchInputArchive').mockResolvedValueOnce({ entries: [entry, entry], nextCursor: null })
    .mockResolvedValue({ entries: [entry], nextCursor: null })
  vi.spyOn(replies, 'readQueryReply').mockResolvedValue({ state: 'unknown' })
  await read(record)
  expect(dom.container.querySelector('[data-can-open=true]')?.textContent).toBe('unavailable')
  await dom.click('[data-retry]')
  await settle()
  expect(dom.container.textContent).toContain(question)
  for (const change of [{ pageCount: 1 }, { materialStart: record.materialStart - 1 }, { runId: 'other' }]) {
    await read({ ...record, ...change })
    expect(dom.container.textContent).toBe('unavailable')
  }
  expect(archive).toHaveBeenCalledTimes(5)
})

it('retains the verified materials even when the nested delivery names another Run or the Agent is missing', async () => {
  const submitted = task(), record = (await surveyDeriveRecord('profile', submitted, 1))!
  const entry = archived(submitted.prompt)
  entry.inputReceipt!.admission = { agentSessionId: id, run: { runId: 'other' } }
  vi.spyOn(api.ui, 'readWorkbenchInputArchive').mockResolvedValue({ entries: [{ ownerKey: id, entry }], nextCursor: null })
  const reply = vi.spyOn(replies, 'readQueryReply')
  await read(record)
  expect(dom.container.querySelector('[data-delivery]')?.getAttribute('data-delivery')).toBe('unconfirmed')
  expect(dom.container.textContent).toContain(question)
  await act(async () => useAppStore.setState({ sessions: [] }))
  expect(dom.container.textContent).toContain('original Agent is unavailable')
  expect(dom.container.textContent).toContain('source 2')
  expect(reply).not.toHaveBeenCalled()
})

it('recovers a cleaned archive only with the exact original Core admission', async () => {
  const submitted = task(), record = (await surveyDeriveRecord('profile', submitted, 1))!
  vi.spyOn(api.ui, 'readWorkbenchInputArchive').mockResolvedValue({ entries: [], nextCursor: null })
  const reply = vi.spyOn(replies, 'readQueryReply').mockResolvedValue({ state: 'unknown' })
  const receipt = archived(submitted.prompt).inputReceipt!
  receipt.admission = { agentSessionId: id, run: control.run, admission: {
    operationId: 'terminal', submissionId: operationId, inputKey: key, startByte: 0, endByte: 2, transport: 'pty',
    intent: { run: control.run, ownerInstanceId: 'owner', prompt: 'wire', execution: 'immediate',
      admissionIntent: { kind: 'session-conversation', expectedRun: control.run }, plan: { kind: 'single-phase', data: 'wire' },
      message: { userContent: submitted.prompt, authorHuman: true } }
  } }
  const inspect = vi.spyOn(api.sessions, 'inspectInput').mockResolvedValue(receipt)
  await read(record)
  expect(inspect).toHaveBeenCalledExactlyOnceWith(control, key)
  expect(dom.container.textContent).toContain(question)
  expect(reply).toHaveBeenCalledOnce()
  await read({ ...record, title: 'Presentation name' })
  expect(inspect).toHaveBeenCalledOnce()
  expect(reply).toHaveBeenCalledOnce()
  expect(dom.container.textContent).toContain(question)
  inspect.mockResolvedValue({ ...receipt, key: { ...key, submissionId: 'other' } })
  await dom.render(<div />)
  await read({ ...record })
  expect(inspect).toHaveBeenCalledTimes(2)
  expect(dom.container.textContent).toBe('unavailable')
  expect(reply).toHaveBeenCalledOnce()
})

it('discards a late archive result when a different original operation is opened', async () => {
  const submitted = task(), record = (await surveyDeriveRecord('profile', submitted, 1))!
  const late = Promise.withResolvers<Awaited<ReturnType<typeof api.ui.readWorkbenchInputArchive>>>()
  vi.spyOn(api.ui, 'readWorkbenchInputArchive').mockReturnValueOnce(late.promise).mockResolvedValue({ entries: [], nextCursor: null })
  vi.spyOn(api.sessions, 'inspectInput').mockResolvedValue(null)
  await dom.render(<Open record={record} />)
  await read({ ...record, operationId: 'other' })
  await act(async () => late.resolve({ entries: [{ ownerKey: id, entry: archived(submitted.prompt) }], nextCursor: null }))
  await settle()
  expect(dom.container.textContent).toBe('unavailable')
})

let workspace: Workspace
function Tasks({ scope }: { scope: string }) {
  workspace = useSurveyDerive(scope, scope, new Map(), scope, true)
  return <SurveyDeriveWorkspace work={workspace} visible onPage={locate} />
}
const search = () => dom.container.querySelector<HTMLInputElement>('[aria-label="Search tasks"]')!
const full = '[aria-label="Search full text"]'
const passage = () => dom.container.querySelector('.survey-task-hit')
const active = () => dom.container.querySelector('.survey-task-list')?.getAttribute('aria-busy')
async function list(scope = 'profile') {
  await dom.render(<Tasks scope={scope} />)
  await act(async () => workspace.show('history'))
}
async function typeSearch(text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search(), text)
    search().dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function resultsReady() {
  await vi.waitFor(async () => {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 12)) })
    expect(active()).toBe('false')
  }, { timeout: 3500 })
}

it('searches verified cold content explicitly, highlights the exact field and targets only the visible saved result', async () => {
  const original = task('Read ＬＡＫＥ　岸边 \n  笔记 📝')
  const record = (await surveyDeriveRecord('profile', original, 1))!
  const history = vi.spyOn(api.ui, 'surveyDeriveHistory').mockResolvedValue([
    { ...record, operationId: 'elsewhere', organization: 'archived' }, record])
  const archive = vi.spyOn(api.ui, 'readWorkbenchInputArchive').mockResolvedValue({
    entries: [{ ownerKey: id, entry: archived(original.prompt) }], nextCursor: null })
  const reply = vi.spyOn(replies, 'readQueryReply').mockResolvedValue({ state: 'reply', text: 'Reviewed the canyon.',
    location: { record: { hostId: target.hostId, agentSessionId: id, source: { kind: 'native', providerId: 'codex',
      nativeSessionId: 'saved', recordId: 'answer' } }, revision: 'reviewed' } })
  await list()
  await typeSearch('lake 岸边  笔记')
  expect(dom.container.querySelector('.survey-task')).toBeNull()
  expect(archive).not.toHaveBeenCalled()
  await dom.click(full)
  expect(active()).toBe('true')
  expect(dom.container.textContent).not.toContain('No matching tasks')
  await resultsReady()
  expect(archive).toHaveBeenCalledExactlyOnceWith({ ownerKey: id, operationId, limit: 2 })
  expect(passage()?.textContent).toContain('Request')
  expect(passage()?.querySelector('mark')?.textContent).toBe('LAKE 岸边 笔记')
  expect(reply).not.toHaveBeenCalled()
  await typeSearch('sec')
  await typeSearch('source 2')
  await resultsReady()
  expect(archive).toHaveBeenCalledTimes(2)
  expect(passage()?.textContent).toContain('Page 2')
  expect(reply).not.toHaveBeenCalled()
  await typeSearch('canyon')
  await resultsReady()
  expect(passage()?.textContent).toContain('Reply')
  expect(passage()?.querySelector('mark')?.textContent).toBe('canyon')
  expect(reply).toHaveBeenCalledWith(expect.objectContaining({ input: { operationId, runId } }), [], expect.anything(), expect.any(Map))
  await dom.press('a', { ctrlKey: true }, dom.container.querySelector<HTMLElement>('.survey-task')!)
  expect(dom.container.querySelectorAll('.survey-task-pick input:checked')).toHaveLength(1)
  await typeSearch('Read 🦊')
  await resultsReady()
  expect(dom.container.querySelector('.survey-task')).toBeNull()
  expect(dom.container.querySelectorAll('.survey-task-pick input:checked')).toHaveLength(0)
  expect(history).toHaveBeenCalledTimes(1)
})

it('distinguishes unverified replies and mismatched inputs, retries and invalidates a changed original', async () => {
  const original = task('Private Alps')
  const record = (await surveyDeriveRecord('profile', original, 1))!
  vi.spyOn(api.ui, 'surveyDeriveHistory').mockResolvedValue([record])
  const archive = vi.spyOn(api.ui, 'readWorkbenchInputArchive')
    .mockResolvedValueOnce({ entries: [{ ownerKey: id, entry: archived(original.prompt + '!') }], nextCursor: null })
    .mockResolvedValue({ entries: [{ ownerKey: id, entry: archived(original.prompt) }], nextCursor: null })
  const reply = vi.spyOn(replies, 'readQueryReply').mockResolvedValue({ state: 'unknown' })
  await list()
  await dom.click(full)
  await typeSearch('alps')
  await resultsReady()
  expect(dom.container.textContent).toContain('Unavailable requests')
  expect(passage()).toBeNull()
  expect(reply).not.toHaveBeenCalled()
  await dom.click('.survey-task-feedback button')
  await resultsReady()
  expect(passage()?.textContent).toContain('Private Alps')
  await act(async () => useAppStore.setState({ agentSteerQueues: { unrelated: [archived('other')] } }))
  expect(active()).toBe('false')
  await act(async () => useAppStore.setState({ agentSteerQueues: { [id]: [archived('edited')] } }))
  expect(passage()).toBeNull()
  await resultsReady()
  expect(dom.container.textContent).toContain('Unavailable requests')
  expect(archive).toHaveBeenCalledTimes(2)
  await act(async () => useAppStore.setState({ agentSteerQueues: {} }))
  await typeSearch('unknown answer')
  await resultsReady()
  expect(dom.container.textContent).toContain('Unverified replies')
  expect(dom.container.textContent).not.toContain('No matching tasks')
})

it('never admits a stale search or opens a provisional single result across Profiles', async () => {
  const original = task('Orchid')
  const record = (await surveyDeriveRecord('profile', original, 1))!
  vi.spyOn(api.ui, 'surveyDeriveHistory').mockImplementation(async profile => profile === 'profile'
    ? [{ ...record, operationId: 'other', title: 'Orchid' }, record] : [])
  const page = Promise.withResolvers<Awaited<ReturnType<typeof api.ui.readWorkbenchInputArchive>>>()
  const read = vi.spyOn(api.ui, 'readWorkbenchInputArchive').mockReturnValue(page.promise)
  await list()
  await typeSearch('orchid')
  await dom.click(full)
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1))
  expect(active()).toBe('true')
  await dom.press('Enter', {}, search())
  expect(search()).toBeTruthy()
  await list('different')
  await act(async () => page.resolve({ entries: [{ ownerKey: id, entry: archived(original.prompt) }], nextCursor: null }))
  expect(search().value).toBe('')
  expect(dom.container.textContent).not.toContain('Orchid')
  expect(dom.container.querySelector(full)?.getAttribute('aria-pressed')).toBe('false')
})

it('bounds original reads and stops advancing a large archived result set immediately after cancellation', async () => {
  const record = (await surveyDeriveRecord('profile', task(), 1))!
  const tasks = Array.from({ length: 200 }, (_, i) => ({ id: String(i), submission: undefined,
    record: { ...record, operationId: 'archived-' + i, organization: 'archived' as const } }))
  const page = Promise.withResolvers<Awaited<ReturnType<typeof api.ui.readWorkbenchInputArchive>>>()
  const read = vi.spyOn(api.ui, 'readWorkbenchInputArchive').mockReturnValue(page.promise)
  const controller = new AbortController()
  const result = searchTaskText(tasks, 'anything', controller.signal)
  expect(read).toHaveBeenCalledTimes(3)
  controller.abort()
  page.resolve({ entries: [], nextCursor: null })
  await expect(result).rejects.toMatchObject({ name: 'AbortError' })
  expect(read).toHaveBeenCalledTimes(3)
})

it('holds composition until committed and removes a stale reply when the original Agent disappears', async () => {
  const original = task('River')
  const record = (await surveyDeriveRecord('profile', original, 1))!
  vi.spyOn(api.ui, 'surveyDeriveHistory').mockResolvedValue([record])
  const archive = vi.spyOn(api.ui, 'readWorkbenchInputArchive').mockResolvedValue({
    entries: [{ ownerKey: id, entry: archived(original.prompt) }], nextCursor: null })
  const reply = vi.spyOn(replies, 'readQueryReply').mockResolvedValue({ state: 'reply', text: '杭州。',
    location: { record: { hostId: target.hostId, agentSessionId: id, source: { kind: 'native', providerId: 'codex',
      nativeSessionId: 'saved', recordId: 'answer' } }, revision: 'reviewed' } })
  await list()
  await dom.click(full)
  await act(async () => { search().dispatchEvent(new Event('compositionstart', { bubbles: true })) })
  await typeSearch('hangzhou')
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 320)) })
  expect(archive).not.toHaveBeenCalled()
  await typeSearch('杭州')
  await act(async () => { search().dispatchEvent(new Event('compositionend', { bubbles: true })) })
  await resultsReady()
  expect(passage()?.textContent).toContain('杭州')
  await act(async () => useAppStore.setState({ sessions: [] }))
  expect(passage()).toBeNull()
  await resultsReady()
  expect(reply).toHaveBeenCalledTimes(1)
  expect(dom.container.textContent).toContain('Unverified replies')
  await typeSearch('river')
  await resultsReady()
  expect(passage()?.textContent).toContain('River')
})

it('exposes partial matches, stops without losing them and never inspects late misses', async () => {
  const original = task('Alpine')
  const record = (await surveyDeriveRecord('profile', original, 1))!
  vi.spyOn(api.ui, 'surveyDeriveHistory').mockResolvedValue([{ ...record, operationId: 'pending' }, record])
  const page = Promise.withResolvers<Awaited<ReturnType<typeof api.ui.readWorkbenchInputArchive>>>()
  vi.spyOn(api.ui, 'readWorkbenchInputArchive').mockImplementation(async query => query.operationId === 'pending'
    ? page.promise : { entries: [{ ownerKey: id, entry: archived(original.prompt) }], nextCursor: null })
  const inspect = vi.spyOn(api.sessions, 'inspectInput')
  await list()
  await typeSearch('alpine')
  expect(active()).toBe('false')
  expect(dom.container.querySelector('.survey-task-expand')?.textContent).toContain('Search full text')
  await dom.click('.survey-task-empty .survey-task-expand')
  expect(document.activeElement).toBe(search())
  await vi.waitFor(async () => {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(passage()?.textContent).toContain('Alpine')
  })
  expect(active()).toBe('true')
  await dom.click('.survey-task-feedback button')
  await resultsReady()
  expect(dom.container.textContent).toContain('1 unchecked')
  await act(async () => page.resolve({ entries: [], nextCursor: null }))
  expect(inspect).not.toHaveBeenCalled()
  expect(passage()?.textContent).toContain('Alpine')
})

it('finds a verified cold reply past the recent window and reopens its exact record from the match', async () => {
  const original = task('Original request')
  const saved = (await surveyDeriveRecord('profile', original, 1))!
  vi.spyOn(api.ui, 'surveyDeriveHistory').mockResolvedValue([saved])
  vi.spyOn(api.ui, 'readWorkbenchInputArchive').mockResolvedValue({
    entries: [{ ownerKey: id, entry: archived(original.prompt) }], nextCursor: null })
  const source = { providerId: 'codex', nativeSessionId: 'review-thread' }
  const { agentSessionId, run } = control
  const reader = await conversationPagePortFixture(control, source, async (_, input = {}) => {
    const earlier = !!input.cursor
    return { source, agentSessionId, nextCursor: earlier ? null : 'review-archive',
      items: Array.from({ length: earlier ? 1 : 48 }, (_, i) => ({
        id: earlier ? 'original-answer' : 'unrelated-' + i, kind: 'assistant-message' as const, messagePhase: 'final' as const,
        turnId: earlier ? 'review-turn' : 'turn-' + i,
        contentParts: [{ kind: 'text' as const, contentEligibility: 'public' as const,
          text: earlier ? 'x'.repeat(270 * 1024) + ' Lake Baikal [2]' : 'Other task' }]
      })) }
  })
  try {
    vi.spyOn(api.sessions, 'inspectSubmission').mockResolvedValue({ agentSessionId, run,
      admission: { operationId, submissionId: operationId, startByte: 0, endByte: 1 },
      nativeResult: { state: 'completed', run, promptSubmissionId: operationId, nativeTurnId: 'review-turn',
        nativeSessionId: source.nativeSessionId, sourceId: JSON.stringify([source.providerId, source.nativeSessionId]),
        recordId: 'turn-end', observedAt: 1, correlation: { kind: 'native-ack', clientCorrelation: operationId } } })
    await list()
    await dom.click(full)
    await typeSearch('baikal')
    await resultsReady()
    expect(passage()?.querySelector('mark')?.textContent).toBe('Baikal')
    expect(passage()!.textContent!.length).toBeLessThan(110)
    expect(api.conversation.releaseConversationView).toHaveBeenCalledTimes(2)
    await dom.click('.survey-task')
    await vi.waitFor(async () => {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 15)) })
      expect(dom.container.querySelector('.survey-derive-answer')?.textContent?.endsWith('[2]')).toBe(true)
    })
    expect(dom.container.querySelector('.survey-derive-answer mark')?.textContent).toBe('Baikal')
    expect(dom.container.querySelector('.survey-derive-citation')?.textContent).toBe('[2]')
    expect(vi.mocked(api.conversation.readAgentConversation).mock.calls.some(([input]) =>
      input.record?.source.kind === 'native' && input.record.source.recordId === 'original-answer')).toBe(true)
    expect(api.conversation.releaseConversationView).toHaveBeenCalledTimes(3)
    expect(reader.controls.every(control => !control.mock.calls.length)).toBe(true)
  } finally { await reader.close() }
}, 15000)

it.each(['complete', 'gap', 'cancel', 'coalesced'] as const)('shares the older traversal across original tasks and handles %s', async mode => {
  const controller = new AbortController()
  const names = ['first', 'second', 'conflict']
  const tasks = names.map(operationId => {
    const submission = task('Read the pages')
    return { id: operationId, record: undefined, submission: { ...submission, delivery: { operationId, runId, reference: target } } }
  })
  useAppStore.setState({ agentSteerQueues: { [id]: tasks.map(({ id: operationId, submission }) => {
    const entry = archived(submission.prompt)
    const input = entry.inputReceipt!
    const updated = { ...ref, key: { ...key, submissionId: operationId } }
    return { ...entry, operationId, inputReceipt: { ...input, key: updated.key, ref: updated, control: { ...input.control, ref: updated } } }
  }) } })
  const source = { providerId: 'codex', nativeSessionId: 'same-native-thread' }
  const { agentSessionId, run } = control
  const reader = await conversationPagePortFixture(control, source, async (_, input = {}) => {
    const cursor = input.cursor
    if (cursor === 'second' && mode === 'gap') throw new Error('Archive unavailable')
    const turns = cursor === 'second' ? ['second', 'conflict', 'conflict'] : [cursor ?? 'other']
    return { source, agentSessionId, nextCursor: cursor === 'second' ? null : cursor ? 'second' : 'first',
      items: turns.map((turnId, i) => ({ id: turnId + '-' + i, kind: 'assistant-message', messagePhase: 'final', turnId,
        contentParts: [{ kind: 'text', contentEligibility: 'public', text: 'Answer for ' + turnId }] })) }
  })
  try {
    const inspect = vi.spyOn(api.sessions, 'inspectSubmission').mockImplementation(async (_, input) => {
      if (input.kind !== 'prompt') return null
      const { submissionId } = input
      return { agentSessionId, run, admission: { operationId: submissionId, submissionId, startByte: 0, endByte: 1 },
        nativeResult: { state: 'completed', run, promptSubmissionId: submissionId, nativeTurnId: mode === 'coalesced' ? 'first' : submissionId,
          nativeSessionId: source.nativeSessionId, sourceId: JSON.stringify([source.providerId, source.nativeSessionId]),
          recordId: 'end-' + submissionId, observedAt: 1, correlation: { kind: 'native-ack', clientCorrelation: submissionId } } }
    })
    const seen: string[] = []
    const search = searchTaskText(tasks, 'answer for', controller.signal, results => {
      seen.push([...results.hits.keys()].join(','))
      if (mode === 'cancel' && results.hits.has('first')) controller.abort()
    })
    if (mode === 'cancel') {
      await expect(search).rejects.toMatchObject({ name: 'AbortError' })
      expect(seen).toEqual(['first'])
    } else if (mode === 'coalesced') {
      const results = await search
      expect(results.checked).toBe(3)
      expect(results.hits.size).toBe(0)
      expect(results.missingReplies).toBe(3)
    } else {
      const results = await search
      expect(results.checked).toBe(3)
      expect(results.hits.get('first')?.after).toBe(' first')
      expect(results.hits.get('second')?.after).toBe(mode === 'gap' ? undefined : ' second')
      expect(results.hits.has('conflict')).toBe(false)
      expect(results.missingReplies).toBe(mode === 'gap' ? 2 : 1)
    }
    expect(vi.mocked(api.conversation.readAgentConversation).mock.calls.some(([input]) =>
      input.nativeSource?.nativeSessionId === source.nativeSessionId)).toBe(true)
    expect(inspect).toHaveBeenCalledTimes(3)
    expect(api.conversation.releaseConversationView).toHaveBeenCalledTimes(2)
    expect(reader.nativeRead.mock.calls.filter(([, request]) => request?.cursor === 'first')).toHaveLength(1)
    expect(reader.nativeRead.mock.calls.filter(([, request]) => request?.cursor === 'second')).toHaveLength(mode === 'cancel' || mode === 'coalesced' ? 0 : 1)
  } finally { await reader.close() }
})
