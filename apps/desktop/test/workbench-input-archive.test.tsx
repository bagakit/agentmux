// @vitest-environment happy-dom
import { parseAgentMuxMessageFrame, renderHumanMessage } from '@agentmux/core/agent-message-render'
import { fixtureEpoch } from '../../../test/fixture-values.mjs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import type { AgentMuxSearchHistoryHit, AgentMuxSearchPage, AgentSessionUserMessage } from '@agentmux/core'
import type { AgentProvider, AgentProviderPreparedNativeInput } from '../../../packages/core/src/agent-provider'
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server'
import { connectAgentMuxRpc } from '../../../packages/core/src/public-rpc-client'
import { objectCliEnvironment, runCompiledObjectCli } from '../../../packages/core/test/helpers/object-cli-rpc'
import { WorkbenchUserStateStore } from '../src/main/workbench-user-state'
import { AgentSessionComposer } from '../src/renderer/src/components/AgentSessionComposer'
import { GlobalSystemNotices } from '../src/renderer/src/components/GlobalSystemNotices'
import { FocusScanActions } from '../src/renderer/src/components/FocusScanActions'
import { focusScanAction } from './fixtures/focus-scan-actions'
import { SessionRecordDetails } from '../src/renderer/src/components/SessionRecordDetails'
import { api } from '../src/renderer/src/lib/api'
import { desktopUserDocument } from '../src/renderer/src/lib/desktop-user-state'
import * as localInputReading from '../src/renderer/src/lib/local-retained-inputs'
import { originalSourceInputOwnerKey } from '../src/renderer/src/lib/original-space-navigation'
import { useAppStore, type AgentSteerQueueEntry } from '../src/renderer/src/store'
import type { SpaceMountMemberTarget } from '../src/shared/space-mount'
import { composerConfig, composerDOM, composerSession } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const agent = composerSession()
const originalText = 'Exact original archived message\n\nPrior authored paragraph 中🙂'
const operationId = 'confirmed-original'

function archiveEntry(id = operationId, text = originalText, hostId = agent.hostId): AgentSteerQueueEntry {
  const run = agent.control.run, key = { kind: 'prompt' as const, agentSessionId: agent.id, expectedRun: run, submissionId: id }
  const ref = { key, waitGeneration: 1 }
  return { operationId: id, text, archived: true, status: 'deferred', runId: run.runId, enqueuedAt: 20,
    directInputControl: { ...agent.control, hostId }, directInputBinding: { expectedRun: run, admissionIntent: { kind: 'manual-actor' } },
    inputReceipt: { key, ref, status: 'terminal-confirmed', persistence: 'confirmed', observation: 'closed', admission: null,
      control: { ref, state: 'dispatch-authorized', gateId: 'original-gate', at: 21 } } }
}

function saved(entry = archiveEntry(), ownerKey = agent.id) { return { ownerKey, entry } }
function sourceTarget(runtimeId: string): SpaceMountMemberTarget {
  return { hostId: 'foreign-route', target: { runtimeId, agentSessionId: agent.id, regionId: 'foreign-region',
    expectedRun: agent.control.run, reference: { runtimeId, spaceId: 'foreign-space' } } }
}
const panel = () => dom.container.querySelector<HTMLElement>('.composer-mailbox')!
const archiveRow = (id = operationId) => panel().querySelector<HTMLElement>(`li[data-operation-id="${id}"]`)
const localRecords = () => [...document.querySelectorAll<HTMLDetailsElement>('.local-input-record')]
const historyCards = () => [...document.querySelectorAll<HTMLElement>('.focus-input-history__card')]
const historyButton = (name: string, scope: ParentNode = document) => [...scope.querySelectorAll<HTMLButtonElement>('button')].find(button =>
  (button.getAttribute('aria-label') ?? button.textContent?.trim()) === name) ?? null
const historyFilter = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('.focus-input-history button[aria-pressed]')].find(button =>
  (button.getAttribute('aria-label') ?? button.textContent ?? '').includes(label)) ?? null
const historyPage = (hits: AgentMuxSearchHistoryHit[], nextCursor: string | null, unavailable: AgentMuxSearchPage['coverage']['unavailable'] = []): AgentMuxSearchPage => ({
  mode: 'history', query: '', scope: {}, hits, nextCursor, budgetBytes: 1024 * 1024,
  coverage: { complete: !nextCursor && !unavailable.length, examined: hits.length, totalSources: 3,
    completedSources: 3 - Number(Boolean(nextCursor)) - unavailable.length, remainingSources: Number(Boolean(nextCursor)), unavailableCount: unavailable.length, unavailable }
})
function historyHit(message: AgentSessionUserMessage, hostId = agent.hostId, sourceHostId = hostId): AgentMuxSearchHistoryHit {
  const { source, agentSessionId } = message
  return { kind: 'history', reference: { hostId, sourceHostId, agentSessionId, source: source.kind },
    page: { hostId, sourceHostId, agentSessionId, source: source.kind, kind: 'user-message', order: 'newest-first', availability: 'available', items: [],
      scan: { examined: 1, complete: true }, revision: '0'.repeat(64), userMessages: [message], nextCursor: null, budgetBytes: 1024 * 1024,
      ...(source.kind === 'native' ? { nativeSource: { providerId: source.providerId, nativeSessionId: source.nativeSessionId } } : {}) } }
}

async function openMailbox() {
  for (const type of ['beforetoggle', 'toggle']) {
    const event = new Event(type); Object.defineProperty(event, 'newState', { value: 'open' })
    await act(async () => panel().dispatchEvent(event))
  }
}
async function click(button: Element | null) {
  expect(button?.tagName).toBe('BUTTON')
  await act(async () => (button as HTMLButtonElement).click())
}
async function disclose(details: HTMLDetailsElement) {
  await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle', { bubbles: true })) })
}

it('the mounted Composer reads one archive page on Inputs and keeps the original detail through read failure', async () => {
  const read = vi.spyOn(api.ui, 'readWorkbenchInputArchive')
    .mockResolvedValueOnce({ entries: [saved()], nextCursor: 'earlier-window' })
    .mockRejectedValueOnce(new Error('Saved archive temporarily unavailable'))
    .mockResolvedValueOnce({ entries: [saved()], nextCursor: 'earlier-window' })
    .mockResolvedValueOnce({ entries: [saved(archiveEntry('earlier-input', 'An earlier original input'))], nextCursor: null })
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const submit = vi.spyOn(api.sessions, 'submitPrompt')
  const { inputReceipt: _receipt, ...savedUnknown } = archiveEntry('unknown-input', 'Original uncertain input')
  const unknown = { ...savedUnknown, inputIntakeStarted: true as const }
  await dom.render(<AgentSessionComposer sessionId={agent.id} />)
  expect(read).not.toHaveBeenCalled()
  await openMailbox()
  await dom.click('[role="tab"][id$="-agents-tab"]')
  expect(read).not.toHaveBeenCalled()
  await act(async () => useAppStore.setState({ agentSteerQueues: { [agent.id]: [unknown] } }))
  await dom.click('[role="tab"][id$="-user-tab"]')
  expect(read).toHaveBeenCalledExactlyOnceWith({ ownerKey: agent.id, limit: 30 })
  expect(archiveRow()).not.toBeNull()
  expect(archiveRow()!.querySelector<HTMLButtonElement>('[aria-label="恢复为待发"]')?.disabled).toBe(true)
  expect(archiveRow('unknown-input')!.querySelector<HTMLButtonElement>('[aria-label="恢复为待发"]')?.disabled).toBe(false)
  await click(archiveRow()!.querySelector('.composer-mailbox__row'))
  expect(archiveRow()!.querySelector('.log-turn__body')?.textContent).toContain('Prior authored paragraph 中🙂')
  await click(archiveRow()!.querySelector('[aria-label="Copy message"]'))
  expect(copy).toHaveBeenLastCalledWith(originalText)

  await click(panel().querySelector('.composer-mailbox__back button'))
  await click(panel().querySelector('[aria-label="Refresh inputs"]'))
  expect(panel().textContent).toContain('Saved archive temporarily unavailable')
  expect(archiveRow()).not.toBeNull()
  await click(panel().querySelector('[aria-label="Retry saved inputs"]'))
  await click(archiveRow()!.querySelector('.composer-mailbox__row'))
  expect(archiveRow()!.querySelector('.log-turn__body')?.textContent).toContain('Prior authored paragraph 中🙂')
  await click(panel().querySelector('.composer-mailbox__back button'))
  await click([...panel().querySelectorAll('button')].find(button => button.textContent === 'Load earlier saved inputs') ?? null)
  expect(read).toHaveBeenLastCalledWith({ ownerKey: agent.id, limit: 30, after: 'earlier-window' })
  expect(archiveRow('earlier-input')?.textContent).toContain('An earlier original input')
  expect(useAppStore.getState().agentSteerQueues[agent.id]).toEqual([unknown])
  expect(dom.draft()).toBe('Keep my draft')
  expect(submit).not.toHaveBeenCalled()
})

it('an original Source Composer sharing the local SID keeps its Runtime key and ignores a late local page', async () => {
  const runtimeId = 'exact-foreign-runtime'
  const ownerKey = originalSourceInputOwnerKey(runtimeId, agent.id)
  let resolveLocal!: (page: Awaited<ReturnType<typeof api.ui.readWorkbenchInputArchive>>) => void
  const read = vi.spyOn(api.ui, 'readWorkbenchInputArchive').mockImplementation(query => query.ownerKey === ownerKey
    ? Promise.resolve({ entries: [], nextCursor: null })
    : new Promise(resolve => { resolveLocal = resolve }))
  await dom.render(<AgentSessionComposer sessionId={agent.id} />)
  await openMailbox()
  await dom.click('[role="tab"][id$="-user-tab"]')
  await dom.render(<AgentSessionComposer sessionId={agent.id} ownerKey={ownerKey} readOnly source={{ target: sourceTarget(runtimeId) }} />)
  expect(read.mock.calls).toEqual([[{ ownerKey: agent.id, limit: 30 }], [{ ownerKey, limit: 30 }]])
  await act(async () => resolveLocal({ entries: [saved()], nextCursor: null }))
  expect(panel().textContent).not.toContain(originalText)
  expect(archiveRow()).toBeNull()
})

it('archive commit refresh is scoped to the open original owner', async () => {
  const read = vi.spyOn(api.ui, 'readWorkbenchInputArchive').mockResolvedValue({ entries: [saved()], nextCursor: null })
  let commit!: (owners: ReadonlySet<string> | null) => void
  const release = vi.fn()
  vi.spyOn(desktopUserDocument, 'subscribeInputQueueCommits').mockImplementation(listener => { commit = listener; return release })
  await dom.render(<AgentSessionComposer sessionId={agent.id} />)
  await openMailbox()
  await dom.click('[role="tab"][id$="-user-tab"]')
  expect(read).toHaveBeenCalledTimes(1)
  await act(async () => commit(new Set(['different-owner'])))
  expect(read).toHaveBeenCalledTimes(1)
  await act(async () => commit(new Set([agent.id])))
  expect(read).toHaveBeenCalledTimes(2)
  await dom.click('[role="tab"][id$="-agents-tab"]')
  expect(release).toHaveBeenCalledOnce()
  await act(async () => commit(new Set([agent.id])))
  expect(read).toHaveBeenCalledTimes(2)
})

it('GlobalSystemNotices keeps reporting a hot original delivery issue without reading cold inputs', async () => {
  const { archived: _archived, inputReceipt: _receipt, ...original } = archiveEntry('active-unknown', 'Unconfirmed original input')
  const read = vi.spyOn(api.ui, 'readWorkbenchInputArchive')
  useAppStore.setState({ agentSteerQueues: { [agent.id]: [{ ...original,
    inputIntakeStarted: true, promptCondition: { expectedRun: agent.control.run, afterSubmissionId: null } }] } })
  await dom.render(<GlobalSystemNotices />)
  const event = new Event('toggle'); Object.defineProperty(event, 'newState', { value: 'open' })
  await act(async () => dom.container.querySelector('.global-system-notices__details')!.dispatchEvent(event))
  await dom.click('[role="tab"][data-section="current"]')
  expect(dom.container.textContent).toContain('The original message delivery is still unconfirmed')
  expect(read).not.toHaveBeenCalled()
})

it('Focus opens the global cold archive for copying without an active Session', async () => {
  useAppStore.setState({ sessions: [] })
  const read = vi.spyOn(api.ui, 'readWorkbenchInputArchive').mockResolvedValue({ entries: [saved()], nextCursor: null })
  vi.spyOn(api.search, 'query').mockResolvedValue(historyPage([], null))
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue(undefined)
  const send = vi.spyOn(api.sessions, 'submitPrompt'), reopen = vi.spyOn(api.sessions, 'reopen')
  await dom.render(<FocusScanActions order="priority" onOrderChange={() => {}} />)
  expect(read).not.toHaveBeenCalled()
  await focusScanAction(dom.container, 'Input history')
  expect(read).toHaveBeenCalledExactlyOnceWith({ limit: 30 })
  const row = historyCards().find(item => item.textContent?.includes('Exact original archived message'))!
  expect(row).toBeDefined()
  expect(row.textContent).toContain('Terminal only · Agent unknown')
  await disclose(row.querySelector('details')!)
  expect(row.querySelector('pre')?.textContent).toBe(originalText)
  await click(historyButton('Copy original', row))
  expect(copy).toHaveBeenCalledExactlyOnceWith(originalText)
  expect(send).not.toHaveBeenCalled()
  expect(reopen).not.toHaveBeenCalled()
})

it('Focus enumerates original messages, combines proven copies and keeps loaded input through a failed continuation', async () => {
  const original = archiveEntry()
  const inputRef = original.inputReceipt!.key
  const first = 'A case with two identical submissions'
  const capturedId = 'prompt:' + operationId
  const captured: AgentSessionUserMessage = {
    id: 'captured:' + capturedId, rawId: capturedId, agentSessionId: agent.id,
    source: { kind: 'captured', submissionId: capturedId, channel: 'message-tool' },
    author: { kind: 'human' }, publicContent: 'confirmed', content: originalText, contentParts: [{ kind: 'text', text: originalText }],
    inputRef, inputSubmission: { status: 'admitted', observation: 'closed' }, recordedAt: 25,
    sourceRecord: { record: { hostId: agent.hostId, agentSessionId: agent.id, source: { kind: 'captured', recordId: capturedId } }, revision: '1'.repeat(64) }
  }
  const native = (recordId: string, text: string, recordedAt: number, different = false): AgentSessionUserMessage => {
    const agentSessionId = different ? 'old-session' : agent.id
    const source = { kind: 'native', providerId: 'codex', nativeSessionId: different ? 'retired-native' : 'native', recordId } as const
    return { id: 'native:' + recordId, rawId: recordId, agentSessionId, source, author: { kind: 'unknown' }, publicContent: 'unknown',
      content: text, contentParts: [{ kind: 'text', text }], recordedAt,
      sourceRecord: { record: { hostId: different ? 'other-source' : agent.hostId, agentSessionId, source }, revision: '2'.repeat(64) } }
  }
  const adoptedOriginal = native('native-adopted', originalText, 26)
  const turnId = 'retained-native-turn'
  const adopted = { ...adoptedOriginal, turnId, conversation: { adoptedInput: { key: inputRef }, nativeInput: {
    turnId, source: { providerId: 'codex', nativeSessionId: 'native' }, clientCorrelation: 'amux-input-v1.retained', semanticItemId: 'retained-native-input',
  } } }
  const issue = { source: 'native', hostId: 'offline-route', code: 'SOURCE_UNAVAILABLE', message: 'Original transcript unavailable', recovery: 'Retry original source' }
  const search = vi.spyOn(api.search, 'query').mockResolvedValueOnce(historyPage([historyHit(captured), historyHit(adopted),
    historyHit(native('old-one', first, 12, true), 'other-route', 'other-source')], 'previous-page'))
    .mockRejectedValueOnce(new Error('History connection unavailable'))
    .mockResolvedValueOnce(historyPage([historyHit(native('old-two', first, 10, true), 'other-route', 'other-source')], null, [issue]))
  const archive = vi.spyOn(api.ui, 'readWorkbenchInputArchive').mockResolvedValue({ entries: [saved(original)], nextCursor: null })
  const submit = vi.spyOn(api.sessions, 'submitPrompt')
  useAppStore.setState({ sessions: [], agentComposerDrafts: {}, agentSteerQueues: {} })
  await dom.render(<FocusScanActions order="priority" onOrderChange={() => {}} />)
  expect(search).not.toHaveBeenCalled()
  await focusScanAction(dom.container, 'Input history')
  await vi.waitFor(() => expect(historyCards()).toHaveLength(2))
  expect(search.mock.calls[0]![0]).toMatchObject({ mode: 'history', kind: 'user-message', query: '', limit: 30 })
  expect(archive).toHaveBeenCalledExactlyOnceWith({ limit: 30 })
  expect(historyCards().filter(row => row.textContent?.includes('Exact original archived message'))).toHaveLength(1)
  expect(historyCards().find(row => row.textContent?.includes('Exact original archived message'))?.textContent).toContain('Agent accepted')
  expect(historyCards().find(row => row.textContent?.includes(first))?.textContent).toContain('delivery unknown')
  await click(historyFilter('Confirmed'))
  expect(historyCards()).toHaveLength(1)
  await click(historyFilter('All inputs'))
  expect(search).toHaveBeenCalledTimes(1)
  await click(historyButton('Load more history'))
  expect(document.querySelector('.focus-input-history')?.textContent).toContain('History connection unavailable')
  expect(historyCards()).toHaveLength(2)
  await click(historyButton('Retry history'))
  expect(search.mock.calls.slice(1).map(([input]) => input.cursor)).toEqual(['previous-page', 'previous-page'])
  expect(historyCards().filter(row => row.textContent?.includes(first))).toHaveLength(2)
  expect(document.querySelector('.focus-input-history')?.textContent).toMatch(/unavailable/iu)
  expect(submit).not.toHaveBeenCalled()
})

it('Focus keeps the original identity of records with cross-Session claims', async () => {
  const key = archiveEntry().inputReceipt!.key
  const peer = 'original-peer'
  const originalSource = { kind: 'native', providerId: 'codex', nativeSessionId: 'original-native', recordId: 'peer-input' } as const
  const remote: AgentSessionUserMessage = { id: 'peer-input', rawId: 'peer-input', agentSessionId: peer, source: originalSource,
    author: { kind: 'unknown' }, content: 'Unrelated native input', contentParts: [{ kind: 'text', text: 'Unrelated native input' }],
    turnId: 'peer-turn', conversation: { adoptedInput: { key }, nativeInput: { source: originalSource, turnId: 'peer-turn',
      clientCorrelation: 'amux-input-v1.qualified', semanticItemId: 'peer-semantic-item' } },
    sourceRecord: { record: { hostId: agent.hostId, agentSessionId: peer, source: originalSource }, revision: '1'.repeat(64) } }
  const capture: AgentSessionUserMessage = { id: 'own-input', rawId: 'own-input', agentSessionId: agent.id,
    source: { kind: 'captured', submissionId: 'own-input' }, author: { kind: 'human' }, publicContent: 'confirmed', inputRef: key,
    content: 'Original local input', contentParts: [{ kind: 'text', text: 'Original local input' }],
    conversation: { sameEvent: remote.sourceRecord!.record }, sourceRecord: { record: { hostId: agent.hostId, agentSessionId: agent.id,
      source: { kind: 'captured', recordId: 'own-input' } }, revision: '2'.repeat(64) } }
  vi.spyOn(api.search, 'query').mockResolvedValue(historyPage([historyHit(capture), historyHit(remote)], null))
  vi.spyOn(api.ui, 'readWorkbenchInputArchive').mockResolvedValue({ entries: [], nextCursor: null })
  useAppStore.setState({ agentComposerDrafts: {}, agentSteerQueues: {} })
  await dom.render(<FocusScanActions order="priority" onOrderChange={() => {}} />)
  await focusScanAction(dom.container, 'Input history')
  expect(historyCards()).toHaveLength(2)
  expect(historyCards().map(item => item.textContent)).toEqual([expect.stringContaining('Original local input'), expect.stringContaining('Unrelated native input')])
  expect(historyCards().some(item => item.textContent?.includes('Agent accepted'))).toBe(false)
})

it('Focus excludes confirmed agent aliases when their exact evidence arrives on a later page', async () => {
  const source = { kind: 'native', providerId: 'codex', nativeSessionId: 'original-native', recordId: 'native-agent-alias' } as const
  const alias: AgentSessionUserMessage = { id: source.recordId, rawId: source.recordId, agentSessionId: agent.id, source,
    author: { kind: 'unknown' }, content: 'Agent-authored input', contentParts: [{ kind: 'text', text: 'Agent-authored input' }],
    sourceRecord: { record: { hostId: agent.hostId, agentSessionId: agent.id, source }, revision: '1'.repeat(64) } }
  const capture: AgentSessionUserMessage = { id: 'agent-input', rawId: 'agent-input', agentSessionId: agent.id, source: { kind: 'captured', submissionId: 'agent-input' },
    author: { kind: 'agent', agentSessionId: 'original-sender' }, content: alias.content, contentParts: alias.contentParts,
    conversation: { sameEvent: alias.sourceRecord!.record }, sourceRecord: { record: { hostId: agent.hostId, agentSessionId: agent.id,
      source: { kind: 'captured', recordId: 'agent-input' } }, revision: '2'.repeat(64) } }
  const otherSource = { ...source, recordId: 'independent-same-body' }
  const unknown = { ...alias, id: otherSource.recordId, rawId: otherSource.recordId, source: otherSource,
    sourceRecord: { record: { ...alias.sourceRecord!.record, source: otherSource }, revision: '3'.repeat(64) } }
  vi.spyOn(api.search, 'query').mockResolvedValueOnce(historyPage([historyHit(alias), historyHit(unknown)], 'captured-author'))
    .mockResolvedValueOnce(historyPage([historyHit(capture)], null))
  vi.spyOn(api.ui, 'readWorkbenchInputArchive').mockResolvedValue({ entries: [], nextCursor: null })
  useAppStore.setState({ agentComposerDrafts: {}, agentSteerQueues: {} })
  await dom.render(<FocusScanActions order="priority" onOrderChange={() => {}} />)
  await focusScanAction(dom.container, 'Input history')
  expect(historyCards()).toHaveLength(2)
  await click(historyButton('Load more history'))
  expect(historyCards()).toHaveLength(1)
  await disclose(historyCards()[0]!.querySelector('details')!)
  await disclose(historyCards()[0]!.querySelector('.focus-input-history__diagnostics')!)
  expect(historyCards()[0]?.textContent).toContain('independent-same-body')
})

it('Focus keeps retained provenance when the exact historical input has no location or attachments', async () => {
  const moteSource = { spaceId: 'original-mote', zoneId: 'original-zone', tabId: 'original-tab', regionId: 'original-region' }
  const sourceEntry = archiveEntry()
  const key = sourceEntry.inputReceipt!.key
  const entry = { ...sourceEntry, moteSource, inputImages: [{ start: 0, end: 4, bodyRevision: '1'.repeat(64),
    upload: { hostId: agent.hostId, agentSessionId: agent.id, expectedRun: key.expectedRun, operationId: 'original-upload',
      name: 'original-attachment.png', mimeType: 'image/png', byteLength: 4, revision: '2'.repeat(64) } }] }
  const input: AgentSessionUserMessage = { id: 'retained-input', rawId: 'retained-input', agentSessionId: agent.id,
    source: { kind: 'captured', submissionId: 'retained-input' }, author: { kind: 'human' }, publicContent: 'confirmed', inputRef: key,
    content: entry.text, contentParts: [{ kind: 'text', text: entry.text }],
    sourceRecord: { record: { hostId: agent.hostId, agentSessionId: agent.id, source: { kind: 'captured', recordId: 'retained-input' } }, revision: '1'.repeat(64) } }
  const search = vi.spyOn(api.search, 'query').mockResolvedValueOnce(historyPage([], null)).mockResolvedValueOnce(historyPage([historyHit(input)], null))
  vi.spyOn(api.ui, 'readWorkbenchInputArchive').mockResolvedValue({ entries: [], nextCursor: null })
  useAppStore.setState({ agentComposerDrafts: {}, agentSteerQueues: { [agent.id]: [entry] } })
  await dom.render(<FocusScanActions order="priority" onOrderChange={() => {}} />)
  await focusScanAction(dom.container, 'Input history')
  await vi.waitFor(() => expect(historyCards()).toHaveLength(1))
  expect(historyCards()[0]?.querySelector('.focus-input-history__mote')?.textContent).toContain('original-mote')
  await click(historyButton('Refresh'))
  expect(search).toHaveBeenCalledTimes(2)
  expect(historyCards()).toHaveLength(1)
  expect(historyCards()[0]?.querySelector('.focus-input-history__mote')?.textContent).toContain('original-mote')
  expect(historyCards()[0]?.textContent).toContain('original-attachment.png')
  expect(historyButton('Block matching messages', historyCards()[0])).toBeNull()
})

it('Focus retains previously read messages until a refreshed search is complete', async () => {
  const captured = (id: string, content: string, status: 'waiting' | 'admitted') => historyHit({
    id: 'captured:' + id, rawId: id, agentSessionId: agent.id,
    source: { kind: 'captured', submissionId: id, channel: 'message-tool' },
    author: { kind: 'human' }, content, contentParts: [{ kind: 'text', text: content }], publicContent: 'confirmed',
    inputSubmission: { status, observation: 'closed' }, recordedAt: id === 'same-input' ? 20 : 10,
  })
  const initial = captured('same-input', 'Previously waiting', 'waiting')
  const updated = captured('same-input', 'Admission checked', 'admitted')
  const earlier = captured('earlier-input', 'An earlier readable input', 'admitted')
  const gap = { source: 'native', hostId: 'offline-route', code: 'SOURCE_UNAVAILABLE', message: 'Could not read source', recovery: 'Refresh' }
  const search = vi.spyOn(api.search, 'query')
    .mockResolvedValueOnce(historyPage([initial, earlier], null))
    .mockRejectedValueOnce(new Error('Could not refresh history'))
    .mockResolvedValueOnce(historyPage([updated], null, [gap]))
    .mockResolvedValueOnce(historyPage([updated], 'refreshed-tail'))
    .mockResolvedValueOnce(historyPage([], null))
  vi.spyOn(api.ui, 'readWorkbenchInputArchive').mockResolvedValue({ entries: [], nextCursor: null })
  useAppStore.setState({ agentComposerDrafts: {}, agentSteerQueues: {} })
  await dom.render(<FocusScanActions order="priority" onOrderChange={() => {}} />)
  await focusScanAction(dom.container, 'Input history')
  expect(historyCards()).toHaveLength(2)
  await click(historyButton('Refresh'))
  expect(historyCards().every(card => card.textContent?.includes('Previously read'))).toBe(true)
  expect(document.querySelector('.focus-input-history')?.textContent).toContain('Could not refresh history')
  await click(historyButton('Retry history'))
  expect(historyCards().map(card => card.textContent)).toEqual([
    expect.stringContaining('Admission checked'), expect.stringContaining('An earlier readable input'),
  ])
  expect(historyCards()[0]?.textContent).toContain('Agent accepted')
  expect(historyCards()[0]?.textContent).not.toContain('Previously read')
  expect(historyCards()[1]?.textContent).toContain('Previously read')
  expect(document.querySelector('.focus-input-history')?.textContent).toContain('Includes previously read records')
  await click(historyButton('Refresh'))
  expect(historyCards()).toHaveLength(2)
  await click(historyButton('Load more history'))
  expect(search.mock.calls[4]?.[0].cursor).toBe('refreshed-tail')
  expect(historyCards()).toHaveLength(1)
  expect(document.querySelector('.focus-input-history')?.textContent).not.toContain('Includes previously read records')
})

it('Focus blocks the same submitted phrase across pages and persists an explicit restore', async () => {
  const root = await mkdtemp(join(tmpdir(), 'amux-history-rules-'))
  const owner = new WorkbenchUserStateStore(join(root, 'preferences'))
  const phrase = '继续'
  const targetMote = { spaceId: 'original-mote', zoneId: 'original-zone', tabId: 'original-tab', regionId: 'original-region' }
  const instant = fixtureEpoch(2, 36_745)
  const entry = (id: string, content: string, extra: Partial<AgentSessionUserMessage> = {}, route = agent.hostId) => {
    const hit = historyHit({
      id, rawId: id, agentSessionId: agent.id, source: { kind: 'captured', submissionId: id },
      author: { kind: 'human' }, content, contentParts: [{ kind: 'text', text: content }], recordedAt: instant,
      ...extra,
    }, route)
    return { ...hit, reference: { ...hit.reference, providerId: 'codex' } }
  }
  const first = entry('original-phrase', phrase, { moteSource: targetMote })
  const resource = entry('resource', phrase, { contentParts: [
    { kind: 'text', text: phrase }, { kind: 'resource', resourceType: 'file', reference: 'original-resource' },
  ] })
  const waiting = entry('waiting', phrase, { inputSubmission: { status: 'waiting', observation: 'owned' } })
  const matching = entry('separate-submission', '  ' + phrase + '\n', {}, 'elsewhere')
  const close = entry('same-prefix', '继续核对原对象', {}, 'elsewhere')
  const search = vi.spyOn(api.search, 'query')
    .mockResolvedValueOnce(historyPage([first, resource, waiting, close], 'more-inputs'))
    .mockResolvedValueOnce(historyPage([matching], null))
    .mockResolvedValue(historyPage([first, resource, waiting, close, matching], null))
  vi.spyOn(api.ui, 'readWorkbenchInputArchive').mockResolvedValue({ entries: [], nextCursor: null })
  const submit = vi.spyOn(api.sessions, 'submitPrompt')
  const reopen = vi.spyOn(api.sessions, 'reopen')
  const read = vi.spyOn(api.ui, 'readWorkbenchState').mockImplementation(() => owner.read())
  const write = vi.spyOn(api.ui, 'writeWorkbenchState').mockImplementation(value => owner.write(value))
  vi.spyOn(api.config, 'get').mockResolvedValue(composerConfig)
  const snapshot = await api.sessions.snapshot()
  vi.spyOn(api.sessions, 'snapshot').mockResolvedValue({ ...snapshot, sessions: [agent] })
  let dispose: (() => void) | undefined
  const currentRule = async () => JSON.parse((await owner.read())!).state.inputHistoryBlockedPhrases
  try {
    await owner.write(JSON.stringify({ version: 1, state: {} }))
    dispose = await useAppStore.getState().initialize()
    write.mockImplementation(() => Promise.reject(new Error('Preference temporarily unavailable')))
    await act(async () => useAppStore.setState({
      agentNames: { [agent.id]: 'Execution owner' }, agentComposerDrafts: { 'unbound-draft': phrase },
    }))
    await dom.render(<FocusScanActions order="priority" onOrderChange={() => {}} />)
    await focusScanAction(dom.container, 'Input history')
    const findOriginal = () => historyCards().find(card => card.querySelector('[title="original-mote"]'))
    const original = findOriginal()!
    expect(original.querySelector('.focus-input-history__agent strong')?.textContent).toBe('Execution owner')
    expect(original.querySelector('.focus-input-history__agent strong + span')?.textContent).toBe('Codex')
    expect(original.querySelector('.focus-input-history__mote [dir=auto]')?.textContent).toBe('Mote original-mote')
    expect(original.querySelector('time')?.dateTime).toBe(new Date(instant).toISOString())
    expect(historyCards().find(card => card.textContent?.includes('继续核对原对象'))?.textContent).not.toContain('Execution owner')
    expect(historyCards().find(card => card.textContent?.includes('Draft'))?.textContent).toContain('Time unknown')
    await click(historyButton('Block matching messages', original))
    await vi.waitFor(() => expect(document.querySelector('.focus-input-history__issues')?.textContent).toContain('Saving is unconfirmed'))
    expect(findOriginal()).toBeUndefined()
    expect(document.activeElement).toBe(document.querySelector('.focus-input-history__manage'))
    expect(historyCards()).toHaveLength(4)
    expect(historyCards().find(card => card.textContent?.includes('Waiting for Agent'))).toBeDefined()
    await click(historyButton('Load more history'))
    expect(historyCards()).toHaveLength(4)
    expect(document.querySelector('.focus-input-history__scope')?.textContent).toContain('2 hidden')
    write.mockImplementation(value => owner.write(value))
    await click(historyButton('Retry saving blocked phrases'))
    await act(async () => vi.waitFor(async () => expect(await currentRule()).toEqual({ [phrase]: true })))
    await dom.render(null)
    await dom.render(<FocusScanActions order="priority" onOrderChange={() => {}} />)
    await focusScanAction(dom.container, 'Input history')
    expect(document.querySelector('.focus-input-history__scope')?.textContent).toContain('2 hidden')
    await click(document.querySelector('.focus-input-history__manage'))
    await click(historyButton(`Unblock ${phrase}`))
    await act(async () => vi.waitFor(async () => expect(await currentRule()).toEqual({})))
    expect(historyCards()).toHaveLength(6)
    expect(findOriginal()).toBeDefined()
    expect(read).toHaveBeenCalled()
    expect(search).toHaveBeenCalledTimes(3)
    expect(submit).not.toHaveBeenCalled()
    expect(reopen).not.toHaveBeenCalled()
  } finally {
    dispose?.()
    await rm(root, { recursive: true })
  }
})

it('Focus searches loaded bodies without parsing them again on each keystroke', async () => {
  const describe = vi.spyOn(localInputReading, 'localInputPresentation')
  const search = vi.spyOn(api.search, 'query').mockResolvedValue(historyPage([], null))
  const local = vi.spyOn(api.ui, 'readWorkbenchInputArchive').mockResolvedValue({ entries: [], nextCursor: null })
  useAppStore.setState({ agentSteerQueues: {}, agentComposerDrafts: Object.fromEntries(
    Array.from({ length: 64 }, (_, index) => ['draft-' + index, 'A retained body with stable wording ' + index]),
  ) })
  await dom.render(<FocusScanActions order="priority" onOrderChange={() => {}} />)
  await focusScanAction(dom.container, 'Input history')
  const input = document.querySelector<HTMLInputElement>('[aria-label="Search input history"]')!
  async function type(value: string) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  describe.mockClear()
  await type('absent')
  expect(historyCards()).toHaveLength(0)
  expect(describe).toHaveBeenCalledTimes(64)
  await type('absent word')
  await type('absent words')
  expect(describe).toHaveBeenCalledTimes(64)
  expect(search).toHaveBeenCalledOnce()
  expect(local).toHaveBeenCalledOnce()
})

it('the deleted original Session reads its saved input only when disclosed and checks the frozen Host', async () => {
  const read = vi.spyOn(api.ui, 'readWorkbenchInputArchive').mockResolvedValue({ entries: [saved(), saved(archiveEntry('wrong-host-row', 'Foreign archived message', 'another-host'))], nextCursor: null })
  const runtimeId = 'foreign-same-host-alias'
  const foreign = { ...archiveEntry('source-row', 'Original Source with the same Host alias'), originalMember: sourceTarget(runtimeId) }
  useAppStore.setState({ agentSteerQueues: { [originalSourceInputOwnerKey(runtimeId, agent.id)]: [foreign] } })
  await dom.render(<SessionRecordDetails target={agent.control} deleted />)
  await dom.click('.session-record-details-trigger')
  expect(read).not.toHaveBeenCalled()
  const summary = [...document.querySelectorAll('summary')].find(item => item.textContent === 'Saved local inputs')!
  expect(summary).toBeDefined()
  await disclose(summary.parentElement as HTMLDetailsElement)
  expect(read).toHaveBeenCalledExactlyOnceWith({ ownerKey: agent.id, limit: 30 })
 expect(localRecords().map(record => record.querySelector('summary span')?.textContent)).toEqual(['Exact original archived message Prior authored paragraph 中🙂'])
})

it('returns the original admission to the mounted Composer and a concurrent pending Send when its event archives the selection', async () => {
  const original = archiveEntry(), { archived, inputReceipt, ...pending } = original
  useAppStore.setState({ agentSteerQueues: { [agent.id]: [{ ...pending, awaitingExplicitSend: true, origin: 'manual', execution: 'immediate' }] } })
  const submit = vi.spyOn(api.sessions, 'submitPrompt'), inspect = vi.spyOn(api.sessions, 'inspectInput')
  const send = vi.spyOn(useAppStore.getState(), 'sendQueuedAgentSteer')
  await dom.render(<AgentSessionComposer sessionId={agent.id} />)
  const card = document.querySelector(`.composer-pending__card[data-operation-id="${operationId}"]`)
  const action = [...card?.querySelectorAll('button') ?? []].find(button =>
    button.title === '立即发送这条待发消息' || button.getAttribute('aria-label') === '立即发送这条待发消息')
  expect(action).toBeDefined()
  await act(async () => {
    action!.click()
    expect(send).toHaveBeenCalledExactlyOnceWith(agent.id, operationId)
    const requests = [send.mock.results[0]!.value, useAppStore.getState().sendQueuedAgentSteer(agent.id, operationId)]
    useAppStore.getState().applyEvent({ type: 'core', hostId: agent.hostId, event: { type: 'agent-input', receipt: inputReceipt! } })
    expect(useAppStore.getState().agentSteerQueues[agent.id]?.[0]?.archived).toBe(true)
    await expect(Promise.all(requests)).resolves.toEqual(['submitted', 'submitted'])
  })
  await expect(useAppStore.getState().sendQueuedAgentSteer(agent.id, operationId)).resolves.toBe('submitted')
  expect(document.querySelector('.composer-feedback')).toBeNull()
  expect(submit).not.toHaveBeenCalled()
  expect(inspect).not.toHaveBeenCalled()
})

it.each(['admitted', 'still waiting', 'different input', 'accepted event before eviction', 'reader unavailable'] as const)(
  'reads the frozen Core key when the pending row leaves memory before Send returns (%s)', async outcome => {
    const original = archiveEntry(), accepted = original.inputReceipt!
    const waiting = { ...accepted, status: 'waiting' as const, observation: 'owned' as const,
      control: { ref: accepted.ref, state: 'enabled' as const, at: 19 } }
    const { archived, inputReceipt, ...pending } = original
    useAppStore.setState({ agentSteerQueues: { [agent.id]: [{ ...pending, freshComposerIntent: true,
      origin: 'manual', execution: 'immediate', promptCondition: null }] } })
    const inspect = vi.spyOn(api.sessions, 'inspectInput').mockResolvedValue(outcome === 'admitted' ? accepted
      : outcome === 'still waiting' ? waiting : archiveEntry('another-input').inputReceipt!)
    if (outcome === 'reader unavailable' || outcome === 'accepted event before eviction') inspect.mockRejectedValue(new Error('Fixture reader offline'))
    const submit = vi.spyOn(api.sessions, 'submitPrompt').mockImplementation(async () => {
      // Hydration may replace the hot queue whether or not this window observed acceptance.
      if (outcome === 'accepted event before eviction') useAppStore.getState().applyEvent({
        type: 'core', hostId: agent.hostId, event: { type: 'agent-input', receipt: accepted } })
      useAppStore.setState({ agentSteerQueues: {}, sessions: [{ ...agent, control: { ...agent.control, run: { runId: 'later-run' } } }] })
      return waiting
    })
    const rejoin = vi.spyOn(api.sessions, 'rejoinInputWaiting')
    await expect(useAppStore.getState().sendQueuedAgentSteer(agent.id, operationId)).resolves.toBe(
      outcome === 'admitted' || outcome === 'accepted event before eviction' ? 'submitted' : 'unconfirmed')
    if (outcome === 'accepted event before eviction') expect(inspect).not.toHaveBeenCalled()
    else expect(inspect).toHaveBeenCalledExactlyOnceWith(agent.control, accepted.key)
    expect(submit).toHaveBeenCalledTimes(1)
    expect(rejoin).not.toHaveBeenCalled()
  })

it('retries only the selected unapplied message from the actual Composer and archives its Core successor', async () => {
  const { archived, inputReceipt, ...entry } = archiveEntry()
  const original = { ...inputReceipt!, status: 'not-applied' as const }
  const ref = { key: original.key, waitGeneration: 2 }
  const retry = { previousKey: original.key, previousWaitGeneration: 1, previousGateId: original.control.gateId!, attemptId: 'second-attempt' }
  const successor = { ...inputReceipt!, ref, control: { ...original.control, ref, gateId: 'second-gate', retry,
    deliveryKey: { ...original.key, attemptId: retry.attemptId } } }
  const submit = vi.spyOn(api.sessions, 'submitPrompt')
  const rejoin = vi.spyOn(api.sessions, 'rejoinInputWaiting').mockResolvedValue(successor)
  const send = vi.spyOn(useAppStore.getState(), 'sendQueuedAgentSteer')
  const known = { ...entry, inputReceipt: original, inputIntakeStarted: true as const, origin: 'manual' as const, execution: 'immediate' as const }
  useAppStore.setState({ sessions: [agent], agentSteerQueues: { [agent.id]: [known] } })
  await dom.render(<AgentSessionComposer sessionId={agent.id} />)
  await act(async () => { await useAppStore.getState().flushAgentSteerQueue(agent.id) })
  expect(rejoin).not.toHaveBeenCalled()
  const button = document.querySelector<HTMLButtonElement>('.composer-pending__send')
  expect(button?.getAttribute('aria-label')).toBe('重试原消息')
  await act(async () => {
    button!.click()
    await expect(send.mock.results[0]!.value).resolves.toBe('submitted')
    useAppStore.getState().applyEvent({ type: 'core', hostId: agent.hostId, event: { type: 'agent-input', receipt: original } })
  })
  expect(rejoin).toHaveBeenCalledExactlyOnceWith(agent.control, original.ref)
  expect(submit).not.toHaveBeenCalled()
  expect(useAppStore.getState().agentSteerQueues[agent.id]).toEqual([{ ...known, inputReceipt: successor, archived: true }])
})

it.each(['native adopted', 'still unknown', 'empty read', 'another input', 'continuation now offered', 'confirmed'] as const)(
  'checks the original dispatch from the Composer and public pending action without writing (%s)', async outcome => {
    const { archived, inputReceipt, ...entry } = archiveEntry()
    const original = { ...inputReceipt!, status: 'unknown' as const }
    const foreignKey = { ...original.key, submissionId: 'another-submission' }
    const foreignRef = { key: foreignKey, waitGeneration: 1 }
    const foreign = { ...original, key: foreignKey, ref: foreignRef, status: 'waiting' as const, observation: 'rejoin-needed' as const,
      control: { state: 'enabled' as const, at: 21, ref: foreignRef } }
    const observations = { 'empty read': null, 'another input': foreign, confirmed: inputReceipt!,
      'native adopted': { ...original, nativeAdoption: { state: 'observed' as const, recordId: 'native-message' } },
      'still unknown': { ...original, nativeAdoption: { state: 'unconfirmed' as const } }, 'continuation now offered': { ...original, continuation: 'continue-handoff' as const } }
    const observed = observations[outcome]
    const inspect = vi.spyOn(api.sessions, 'inspectInput').mockResolvedValue(observed)
    const submit = vi.spyOn(api.sessions, 'submitPrompt'), rejoin = vi.spyOn(api.sessions, 'rejoinInputWaiting')
    const send = vi.spyOn(useAppStore.getState(), 'sendQueuedAgentSteer')
    const known = { ...entry, inputReceipt: original, inputIntakeStarted: true as const, origin: 'manual' as const, execution: 'immediate' as const }
    useAppStore.setState({ sessions: [{ ...agent, control: { ...agent.control, run: { runId: 'later-run' } } }],
      agentSteerQueues: { [agent.id]: [known] } })
    await dom.render(<AgentSessionComposer sessionId={agent.id} />)
    const button = document.querySelector<HTMLButtonElement>('.composer-pending__send')
    expect(button?.getAttribute('aria-label')).toBe('核对原投递')
    const disposition = outcome === 'confirmed' ? 'submitted' : 'unconfirmed'
    await act(async () => {
      button!.click()
      const result = send.mock.results[0]!.value
      if (outcome === 'another input') await expect(result).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
      else await expect(result).resolves.toBe(disposition)
    })
    expect(inspect).toHaveBeenCalledExactlyOnceWith(agent.control, original.key, true)
    if (outcome === 'native adopted' || outcome === 'still unknown' || outcome === 'empty read') {
      const details = document.querySelector('.composer-pending__details')
      expect(details?.textContent).toContain(outcome === 'native adopted' ? '已在原对话找到这条输入' :
        outcome === 'still unknown' ? '本次未找到能确认这条原输入的记录' : '本次未能读取原投递的原生证据')
      expect(details?.textContent).toContain('原传输回执仍待核实')
    }
    await act(async () => {
      useAppStore.setState({ agentSteerQueues: { [agent.id]: [known] } })
      const result = useAppStore.getState().executeControl({ schemaVersion: 5, requestId: 'inspect-original', operation: 'message.pending.send',
        agentSessionId: agent.id, pendingId: entry.operationId })
      if (outcome === 'another input') await expect(result).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
      else await expect(result).resolves.toMatchObject({ disposition, pendingId: entry.operationId })
    })
    expect(inspect).toHaveBeenCalledTimes(2)
    expect(inspect).toHaveBeenLastCalledWith(agent.control, original.key, true)
    expect(submit).not.toHaveBeenCalled()
    expect(rejoin).not.toHaveBeenCalled()
  })

it('keeps another wait from rejoining when a selected input actually permits continuation', async () => {
  const { archived, inputReceipt, ...entry } = archiveEntry()
  const ref = inputReceipt!.ref
  const saved = { ...inputReceipt!, status: 'waiting' as const, observation: 'owned' as const,
    control: { state: 'enabled' as const, at: 21, ref } }
  const wrongRef = { ...ref, key: { ...ref.key, submissionId: 'other' } }
  const inspect = vi.spyOn(api.sessions, 'inspectInput').mockResolvedValue({ ...saved, ref: wrongRef,
    control: { ...saved.control, ref: wrongRef }, observation: 'rejoin-needed' })
  const rejoin = vi.spyOn(api.sessions, 'rejoinInputWaiting').mockResolvedValue(saved)
  const submit = vi.spyOn(api.sessions, 'submitPrompt')
  useAppStore.setState({ agentSteerQueues: { [agent.id]: [{ ...entry, inputReceipt: saved, inputIntakeStarted: true }] } })
  const send = () => useAppStore.getState().sendQueuedAgentSteer(agent.id, entry.operationId)
  await expect(send()).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  expect(rejoin).not.toHaveBeenCalled()
  inspect.mockResolvedValue({ ...saved, observation: 'rejoin-needed' })
  await expect(send()).resolves.toBe('unconfirmed')
  expect(rejoin).toHaveBeenCalledExactlyOnceWith(agent.control, ref, 'wake-only')
  expect(submit).not.toHaveBeenCalled()
})

it('a manual archive plus another Run receipt cannot confirm a pending Send', async () => {
  const original = archiveEntry(), { archived, inputReceipt, ...pending } = original
  useAppStore.setState({ agentSteerQueues: { [agent.id]: [pending] } })
  const submit = vi.spyOn(api.sessions, 'submitPrompt')
  const request = useAppStore.getState().sendQueuedAgentSteer(agent.id, operationId)
  useAppStore.setState({ agentSteerQueues: { [agent.id]: [{ ...pending, archived: true }] } })
  const foreignKey = { ...inputReceipt!.key, expectedRun: { runId: 'another-run' } }
  useAppStore.getState().applyEvent({ type: 'core', hostId: agent.hostId,
    event: { type: 'agent-input', receipt: { ...inputReceipt!, key: foreignKey } } })
  await expect(request).rejects.toMatchObject({ code: 'CONTROL_REQUEST_CONFLICT' })
  expect(submit).not.toHaveBeenCalled()
})

it.each(['native', 'terminal'] as const)('settles a compiled CLI Send through the original Core and SQLite archive after hot eviction (%s)', async carrier => {
  const { rpcOwnerFixture } = await import('../../../packages/core/test/helpers/public-rpc-owner')
  const { RuntimeController } = await import('../src/main/runtime-controller')
  const source = { providerId: 'codex', nativeSessionId: 'original-archive-thread' }
  const core = await rpcOwnerFixture([agent.id])
  const nativeSend = vi.fn<AgentProviderPreparedNativeInput['send']>(async () => ({ outcome: 'admitted' as const, turnId: 'archive-turn' }))
  if (carrier === 'native') {
    const session = (await core.store.readMetadata(agent.id))!
    const actor = { protocolId: 'archive-test', actorId: 'archive-actor', lifecycleOperationId: 'archive-launch',
      token: 'a'.repeat(64), launch: { command: 'codex', args: [] } }
    await core.store.compareAndSwap(session, { ...session, nativeActor: actor, nativeHandle: {
      kind: 'provider', providerId: source.providerId, sessionId: source.nativeSessionId } })
    await core.inner.registry.load('local')
    core.inner.kernel.status = vi.fn(async (id: string) => ({ ...core.run(id), pid: 1234 }))
    const provider = Reflect.get(core.client, 'providers').get(source.providerId) as Required<Pick<AgentProvider, 'prepareNativeInput'>>
    vi.spyOn(provider, 'prepareNativeInput').mockImplementation(async (_context, selected) => ({
      plan: { kind: 'native-rpc', operation: 'start-or-steer', protocolId: actor.protocolId, actorId: actor.actorId,
        sourceId: JSON.stringify([selected.providerId, selected.nativeSessionId]), threadId: selected.nativeSessionId },
      assertCurrent: async () => {}, dispose: () => {}, send: nativeSend
    }))
  }
  const userState = new WorkbenchUserStateStore(join(core.root, 'desktop-settings'))
  const runtime = Object.assign(Object.create(RuntimeController.prototype), {
    hosts: new Map([[agent.hostId, { client: core.client, activeOperations: 0, operationRevision: 0 }]]),
    hostOperations: new Map(), hostReconfigurationReservations: new Set()
  }) as InstanceType<typeof RuntimeController>
  const server = new AgentMuxControlServer({ socketPath: join(core.root, 'desktop.sock'), execute: request => useAppStore.getState().executeControl(request) })
  const { archived, inputReceipt, ...pending } = archiveEntry()
  if (carrier === 'native') pending.directInputBinding = { expectedRun: agent.control.run, admissionIntent: { kind: 'session-conversation' } }
  useAppStore.setState({ agentSteerQueues: { [agent.id]: [{ ...pending, freshComposerIntent: true,
    origin: 'manual', execution: 'immediate', promptCondition: null }] } })
  const submit = vi.spyOn(api.sessions, 'submitPrompt').mockImplementation(async (route, text, id, binding, choice, human, note) => {
    const first = await runtime.submitPrompt(route, text, id, binding, undefined, choice, human, note)
    if (!first || !('key' in first)) throw Error('Expected a typed Core input receipt')
    await vi.waitFor(async () => expect((await runtime.inspectInput(route, first.key))?.status).toBe(carrier === 'native' ? 'admitted' : 'terminal-confirmed'))
    const confirmed = await runtime.inspectInput(route, first.key)
    await userState.write(JSON.stringify({ version: 1, state: { agentSteerQueues: { [agent.id]: [
      { ...pending, archived: true, inputIntakeStarted: true, inputReceipt: confirmed }
    ] } } }))
    useAppStore.setState({ agentSteerQueues: {} })
    return first
  })
  const lookup = vi.spyOn(api.sessions, 'inspectInput').mockImplementation((route, key) => runtime.inspectInput(route, key))
  vi.spyOn(api.ui, 'readWorkbenchInputArchive').mockImplementation(query => userState.readInputArchive(query))
  const send = () => runCompiledObjectCli(['--endpoint', `unix:${server.path}`, 'message', 'pending', 'send',
    '--session', agent.id, '--pending-id', operationId], objectCliEnvironment(core.root))
  try {
    await server.start()
    const first = await send()
    expect(first.stderr).toBe('')
    expect(JSON.parse(first.stdout).result).toMatchObject({ pendingId: operationId, disposition: 'submitted' })
    const second = await send()
    expect(second.stderr).toBe('')
    expect(JSON.parse(second.stdout).result).toMatchObject({ pendingId: operationId, disposition: 'submitted',
      message: { text: originalText, delivery: 'confirmed', archived: true } })
    expect(submit).toHaveBeenCalledOnce()
    expect(lookup).toHaveBeenCalledExactlyOnceWith(agent.control, inputReceipt!.key)
    const writes = vi.mocked(core.inner.kernel.input as (id: string, input: { data: string }) => unknown).mock.calls
    if (carrier === 'native') {
      expect(nativeSend).toHaveBeenCalledOnce()
      const [text, plan] = nativeSend.mock.calls[0]!
      const frame = parseAgentMuxMessageFrame(text)
      if (frame?.kind !== 'content' || !frame.declaredHumanMessageId) throw new Error('Expected one human message frame')
      expect(text).toBe(renderHumanMessage(frame.declaredHumanMessageId, originalText))
      expect(plan.threadId).toBe(source.nativeSessionId)
      const correlation = JSON.parse(Buffer.from(plan.clientCorrelation!.split('.')[1]!, 'base64url').toString('utf8'))
      expect(correlation.key).toEqual(inputReceipt!.key)
      expect(writes).toHaveLength(0)
    } else expect(writes.map(([, request]) => request.data).join('').split(originalText)).toHaveLength(2)
  } finally {
    await server.stop()
    await core.close()
  }
})

it('compiled CLI and public RPC retain confirmed cold archives and exact operation semantics', async () => {
  const root = await mkdtemp(join(tmpdir(), 'am-archive-'))
  const server = new AgentMuxControlServer({ socketPath: join(root, 'control.sock'), execute: request => useAppStore.getState().executeControl(request) })
  const read = vi.spyOn(api.ui, 'readWorkbenchInputArchive').mockImplementation(async query => {
    if (query.operationId !== undefined) return { entries: [saved()], nextCursor: null }
    if (query.after === 'archive-next') return { entries: [saved(archiveEntry('second-cold', 'Another retained original input'))], nextCursor: null }
    return { entries: [saved(), saved(archiveEntry('foreign-archive', 'Wrong Host', 'wrong-host'))], nextCursor: 'archive-next' }
  })
  const submit = vi.spyOn(api.sessions, 'submitPrompt'), stop = vi.spyOn(api.sessions, 'stopInputWaiting')
  await server.start()
  const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  try {
    const result = await runCompiledObjectCli(['--endpoint', `unix:${server.path}`, 'message', 'pending', 'ls', '--session', agent.id], objectCliEnvironment(root))
    expect(result.stderr).toBe(''); expect(result.code).toBe(0)
    expect(JSON.parse(result.stdout).result.messages).toMatchObject([
      { pendingId: operationId, delivery: 'confirmed', archived: true, editable: false, text: originalText },
      { pendingId: 'second-cold', delivery: 'confirmed', archived: true }
    ])
    expect(read.mock.calls.map(([params]) => params)).toEqual([{ ownerKey: agent.id, limit: 100 }, { ownerKey: agent.id, limit: 100, after: 'archive-next' }])
    const target = { agentSessionId: agent.id, pendingId: operationId, expectedText: originalText }
    const send = await runCompiledObjectCli(['--endpoint', `unix:${server.path}`, 'message', 'pending', 'send',
      '--session', agent.id, '--pending-id', operationId], objectCliEnvironment(root))
    expect(send.stderr).toBe('')
    expect(send.code).toBe(0)
    expect(JSON.parse(send.stdout).result).toMatchObject({ disposition: 'submitted', message: { pendingId: operationId, delivery: 'confirmed', archived: true } })
    await expect(client.call('message.pending.archive', target)).resolves.toMatchObject({ changed: false, message: { pendingId: operationId, delivery: 'confirmed', text: originalText } })
    await expect(client.call('message.pending.restore', target)).rejects.toThrow('Core confirmed this original input')
    expect(read).toHaveBeenLastCalledWith({ ownerKey: agent.id, operationId, limit: 2 })
    const { archived, inputReceipt, ...retained } = archiveEntry('dispatch-without-ack')
    const nativeAdoption = { state: 'observed' as const, recordId: 'saved-native-record' }
    const inspect = vi.spyOn(api.sessions, 'inspectInput').mockResolvedValue({ ...inputReceipt!, status: 'unknown', nativeAdoption })
    useAppStore.setState({ agentSteerQueues: { [agent.id]: [{ ...retained, inputIntakeStarted: true,
      inputReceipt: { ...inputReceipt!, status: 'unknown' } }] } })
    const checked = await runCompiledObjectCli(['--endpoint', `unix:${server.path}`, 'message', 'pending', 'send',
      '--session', agent.id, '--pending-id', retained.operationId], objectCliEnvironment(root))
    expect(checked.code).toBe(0)
    expect(JSON.parse(checked.stdout).result).toMatchObject({ disposition: 'unconfirmed', message: { pendingId: retained.operationId, delivery: 'unconfirmed', inputWait: { nativeAdoption, status: 'unknown' } } })
    expect(inspect).toHaveBeenCalledExactlyOnceWith(agent.control, inputReceipt!.key, true)
    expect(submit).not.toHaveBeenCalled()
    expect(stop).not.toHaveBeenCalled()
  } finally {
    await client.dispose()
    await server.stop()
    await rm(root, { recursive: true })
  }
})
