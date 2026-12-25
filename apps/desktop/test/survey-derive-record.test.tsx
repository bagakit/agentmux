// @vitest-environment happy-dom
import { createHash } from 'node:crypto'
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import type { SurveyDeriveRecord } from '../src/shared/survey-derive-history'
import { SurveyDeriveReceipt } from '../src/renderer/src/components/SurveyDeriveWorkspace'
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
