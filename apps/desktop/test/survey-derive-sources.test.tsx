// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { SurveyDeriveSources } from '../src/renderer/src/components/SurveyDeriveSources'
import { SurveyDeriveReceipt } from '../src/renderer/src/components/SurveyDeriveWorkspace'
import { api } from '../src/renderer/src/lib/api'
import type { SurveyDeriveSubmission } from '../src/renderer/src/lib/survey-derive'
import type { QueryRecipient } from '../src/renderer/src/lib/focus-query-rounds'
import { createWorkbenchTab, type BrowserWorkbenchSurface } from '../src/renderer/src/lib/workbench-tabs'
import { useAppStore, consumeInputReceipt, type AgentSteerQueueEntry } from '../src/renderer/src/store'
import { agentCardConversationFixture } from './helpers/agent-card-conversation-fixture'
import { composerDOM, composerSession } from './helpers/composer-dom-fixture'

vi.hoisted(() => vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true))
const dom = composerDOM()
const { id, control } = composerSession()
const target = { hostId: control.hostId, sessionId: control.agentSessionId, presentationSessionId: id }
const input = { operationId: 'reviewed', runId: control.run.runId }
const recipient: QueryRecipient = { input, receipt: 'Queued', agent: { hostId: target.hostId, sid: target.sessionId, contextId: id, name: 'A' } }
const citation = '.survey-derive-citation'
const sourceButton = '.survey-derive-source'
const source = { providerId: 'codex', nativeSessionId: 'original-session' }
const turn = 'original-turn'
const response = 'Compare [2][1]. Unknown [9]. `[1]` \\[1] [1](https://site.test)\n\n> quoted [2]\n\n~~~\n[2]\n~~~'

async function waitForReply(check: () => void) {
  const deadline = Date.now() + 6000
  for (;;) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 25)) })
    try { check(); return } catch (error) { if (Date.now() >= deadline) throw error }
  }
}

function prepare(): SurveyDeriveSubmission {
  const sources = [1, 2].map(index => {
    const browserId = 'browser-' + index, regionId = 'region-' + index
    const page: BrowserWorkbenchSurface = { kind: 'browser', browserId, id: browserId, regionId, workspaceId: 'work',
      navigationId: 'doc-' + index, profileId: 'profile', mode: 'normal', title: 'Same title', url: 'https://site.test/path',
      loading: false, canGoBack: false, canGoForward: false, viewport: 'responsive', error: null, driving: false, appLinkPrompt: null }
    return { page: { page, regionId }, label: index === 1 ? '#5 · site.test' : '#2 · site.test',
      material: { index, url: page.url, title: page.title, excerpt: 'excerpt ' + index } }
  })
  useAppStore.setState({ tabs: Object.fromEntries(sources.map(({ page: { page } }, i) => {
    const tab = createWorkbenchTab('tab-' + (i + 1), page)
    return [tab.id, tab]
  })) })
  return { sources, citations: true, target, delivery: { ...input, reference: target }, agentName: 'A',
    label: 'Compare', question: 'What changed?', prompt: 'Original request' }
}

// Use Core conversation → public transport → Main → preload → renderer.
// Only the Provider history and its submission inspection are controlled.
async function evidence() {
  const bridge = await agentCardConversationFixture(() => source)
  const client = bridge.clientFor(target.hostId)
  const history = vi.fn<typeof client['readSessionHistoryPage']>(async sid => ({
    agentSessionId: sid, source, nextCursor: null, changesCursor: 'original-card-source-cut', items: [
      { id: 'reviewed-answer', turnId: turn, kind: 'assistant-message', messagePhase: 'final',
        contentParts: [{ kind: 'text', contentEligibility: 'public', text: response }] },
      { id: 'decoy', turnId: 'another-turn', kind: 'assistant-message', messagePhase: 'final',
        contentParts: [{ kind: 'text', contentEligibility: 'public', text: 'Unrelated reply [2]' }] }
    ]
  }))
  client['readSessionHistoryPage'] = history
  const inspect = vi.spyOn(api.sessions, 'inspectSubmission').mockImplementation(async (_, key) => {
    if (key.kind !== 'prompt' || key.submissionId !== input.operationId || key.expectedRun.runId !== input.runId) return null
    const run = key.expectedRun, submissionId = key.submissionId
    return { agentSessionId: key.agentSessionId, run, admission: { operationId: submissionId, submissionId, startByte: 0, endByte: 9 },
      nativeResult: { state: 'completed', run, promptSubmissionId: submissionId,
        sourceId: JSON.stringify([source.providerId, source.nativeSessionId]), nativeSessionId: source.nativeSessionId,
        nativeTurnId: turn, observedAt: 1, recordId: 'end', correlation: { kind: 'native-ack', clientCorrelation: submissionId } } }
  })
  return { history, inspect }
}

it('follows only plain citations of the original public reply and rechecks the document on every click', async () => {
  const submission = prepare(), onPage = vi.fn(), { inspect } = await evidence()
  const reveal = vi.fn().mockResolvedValue({ kind: 'located' })
  const key = { kind: 'prompt' as const, agentSessionId: target.sessionId, expectedRun: control.run, submissionId: input.operationId }
  const ref = { key, waitGeneration: 1 }
  const entry: AgentSteerQueueEntry = { ...input, status: 'queued', taskDelivery: true, text: submission.prompt,
    directInputControl: control, directInputBinding: { expectedRun: control.run, admissionIntent: { kind: 'manual-actor' } } }
  useAppStore.setState({ revealConversationItem: reveal, agentSteerQueues: { [id]: [entry] } })
  await dom.render(<SurveyDeriveReceipt submission={submission} onPage={onPage} remove={vi.fn()} />)
  expect(inspect).not.toHaveBeenCalled()
  await act(async () => consumeInputReceipt(id, { key, ref, status: 'terminal-confirmed', persistence: 'confirmed',
    observation: 'closed', admission: null, control: { ref, state: 'dispatch-authorized', gateId: 'gate', at: 2 } }))
  await waitForReply(() => expect(dom.container.querySelector('.survey-derive-answer p')?.textContent).toBe(response))
  expect(dom.container.textContent).not.toContain('Unrelated reply')
  const buttons = [...dom.container.querySelectorAll<HTMLButtonElement>(citation)]
  expect(buttons.map(button => button.textContent)).toEqual(['[2]', '[1]'])
  expect(buttons[1]?.getAttribute('aria-label')).toBe('Show source [1] Same title · #5 · site.test')
  expect([...dom.container.querySelectorAll(sourceButton + ' small')].map(node => node.textContent)).toEqual(['→ #5 · site.test', '→ #2 · site.test'])
  await dom.click(citation)
  expect(onPage).toHaveBeenLastCalledWith({ regionId: 'region-2', browserId: 'browser-2' })
  await dom.click('.survey-derive-check button')
  expect(reveal).toHaveBeenCalledWith(expect.objectContaining({ agentSessionId: target.sessionId,
    source: expect.objectContaining({ recordId: 'reviewed-answer' }) }), target.hostId, expect.any(Function))
  const second = submission.sources[1]!.page.page
  await act(async () => useAppStore.setState({ tabs: { moved: createWorkbenchTab('moved', second) } }))
  await dom.click(citation)
  expect(onPage).toHaveBeenCalledTimes(2)
  await act(async () => useAppStore.setState({ tabs: { moved: createWorkbenchTab('moved', { ...second, navigationId: 'reloaded' }) } }))
  await dom.click(citation)
  expect(onPage).toHaveBeenCalledTimes(2)
  expect(dom.container.textContent).toContain('original page [2] changed')
  expect(dom.container.textContent).toContain('excerpt 2')
  expect(inspect).toHaveBeenCalledOnce()
  const archived = useAppStore.getState().agentSteerQueues[id]![0]!
  await act(async () => useAppStore.setState({ agentSteerQueues: { [id]: [{ ...archived, text: 'Changed prompt' }] } }))
  expect(dom.container.querySelector(citation)).toBeNull()
  expect(dom.container.textContent).not.toContain('Compare [2]')
})

it('keeps the numbered material independent when a reply is unconfirmed, then checks the same request on demand', async () => {
  const submission = prepare(), onPage = vi.fn(), { inspect } = await evidence()
  inspect.mockResolvedValueOnce(null)
  await dom.render(<SurveyDeriveSources submission={{ ...submission, citations: false }} recipient={recipient} onPage={onPage} />)
  await waitForReply(() => expect(dom.container.textContent).toContain('No verified reply yet'))
  expect(dom.container.textContent).not.toContain('Unrelated reply')
  expect(dom.container.textContent).not.toContain('Compare [2]')
  await dom.click(sourceButton)
  expect(onPage).toHaveBeenLastCalledWith({ regionId: 'region-1', browserId: 'browser-1' })
  await dom.click('.survey-derive-check button')
  await waitForReply(() => expect(dom.container.querySelector('.survey-derive-answer p')?.textContent).toBe(response))
  expect(dom.container.querySelector(citation)).toBeNull()
  expect(inspect).toHaveBeenCalledTimes(2)
})

it('rejects mismatched recipients and same-URL replacements without losing links or excerpts', async () => {
  const submission = prepare(), onPage = vi.fn()
  const read = vi.spyOn(api.conversation, 'readAgentConversation')
  for (const invalid of [{ ...recipient, receipt: 'Edited in queue' as const }, { ...recipient, input: { ...input, operationId: 'edited' } },
    { ...recipient, input: { ...input, runId: 'other-run' } }, { ...recipient, agent: { ...recipient.agent, sid: 'other' } }])
    await dom.render(<SurveyDeriveSources submission={submission} recipient={invalid} onPage={onPage} />)
  expect(read).not.toHaveBeenCalled()
  const first = submission.sources[0]!.page.page
  for (const patch of [{ profileId: 'other-profile' }, { browserId: 'another-browser' }, { objectLink: 'resource://changed' }, null]) {
    await act(async () => useAppStore.setState({ tabs: patch ? { tab: createWorkbenchTab('tab', { ...first, ...patch }) } : {} }))
    await dom.click(sourceButton)
    expect(onPage).not.toHaveBeenCalled()
    expect(dom.container.textContent).toContain('original page [1] changed')
  }
  expect(dom.container.querySelector('details')?.textContent).toContain(first.url)
  expect(dom.container.querySelector('details')?.textContent).toContain('excerpt 1')
})
