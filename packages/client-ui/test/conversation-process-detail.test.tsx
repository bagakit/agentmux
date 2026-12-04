// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import * as jsonc from 'jsonc-parser'
import { holdSourceOpening, settledConversationOpening } from '../../core/test/helpers/settled-conversation-opening.js'
import { nativeHistoryFixture, jsonl } from '../../core/test/fixtures/native-history-session'
import { DatabaseSync } from 'node:sqlite'
import { consumeConversationWindowPage, type ConversationWindowSnapshot } from '@agentmux/core/conversation'
import { conversationMessageSourceKey } from '../src/lib/conversation-message-location.js'
import { projectConversationWindow } from '../src/lib/conversation-records'
import { readConversationProcessDetail, type ConversationProcessDetailReader, type ConversationProcessDetailTarget } from '../src/lib/read-conversation-process-detail'
import type { ConversationGroupTargets, OpenConversationGroup } from '../src/lib/read-conversation-group'
import type { ConversationPresentationController } from '../src/lib/use-conversation-record-layout.js'
import { ConversationView } from '../src/components/ConversationView'
import { NativeProcessObservation } from '../src/components/NativeProcessObservation'
import { ConversationToolPayload } from '../src/components/ConversationToolPayload'
import { ConversationRetainedDetails } from '../src/components/ConversationRetainedDetails'
import { ClientUiProvider, type ClientUiPlatform } from '../src/platform'
import { useConversationView } from '../src/lib/use-conversation-view'

const copy = vi.fn(async (_text: string, _failed?: (error: unknown) => void) => true)
const platform: ClientUiPlatform = { copyText: copy, overlayContainer: () => document.body, bindComposerFocus: () => () => {}, renderMessageAvatar: () => null, renderProjectIcon: () => null, renderProjectLabel: () => null, renderIcon: () => null }
const closes: Array<() => Promise<unknown>> = []
afterEach(async () => { for (const close of closes.splice(0).reverse()) await close(); vi.restoreAllMocks(); vi.unstubAllGlobals(); copy.mockClear() })
function surface() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host)
  closes.push(async () => { await act(async () => root.unmount()); host.remove() })
  return { host, render: async (node: ReactNode) => act(async () => root.render(<ClientUiProvider platform={platform}>{node}</ClientUiProvider>)) }
}
async function fixture() {
  const f = await nativeHistoryFixture('claude', jsonl([{ type: 'assistant', uuid: 'native-tool', sessionId: 'native-main', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'native-call', name: 'inspect-native', input: { exact: 'native body' } }] } }]))
  closes.push(f.close)
  await f.store.applyTimelineMutation({ type: 'append', agentSessionId: f.session.agentSessionId, item: { id: 'captured-tool', agentSessionId: f.session.agentSessionId,
    kind: 'tool_call', source: 'native-hook', status: 'failed', title: 'Captured tool', toolName: 'inspect-captured', toolInput: '{"exact":"captured body"}', toolOutput: '  complete output\n', createdAt: 1000, updatedAt: 1001 } })
  const ref = { hostId: 'local', agentSessionId: f.session.agentSessionId }
  const initial = consumeConversationWindowPage(await settledConversationOpening(input => f.client.readAgentConversation(input), { ...ref, processDetails: 'deferred' }))
  if (initial.kind !== 'complete') throw Error('Small summary should complete')
  return { ...f, ref, snapshot: initial.snapshot }
}
function view(snapshot: ConversationWindowSnapshot, read: ConversationProcessDetailReader, active = true) {
  const projection = projectConversationWindow(snapshot)
  return <ConversationView sessionId={snapshot.agentSessionId} executionHostId={snapshot.hostId} active={active} records={projection.records} originalRecords={projection.originalRecords}
    page={projection.historyPage ?? null} timeline={projection.captured} coverage={snapshot.coverage} readProcessDetail={read} renderProcess={props => <NativeProcessObservation {...props} />} />
}
async function eventually(assertion: () => void) {
  let failure: unknown
  for (let i = 0; i < 100; i++) { await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) }); try { assertion(); return } catch (error) { failure = error } }
  throw failure
}
async function click(host: HTMLElement, selector: string) { const button = host.querySelector<HTMLButtonElement>(selector); expect(button).not.toBeNull(); await act(async () => button!.click()) }
it('releases an offline reader without an observed client or retained view', async () => {
  const { host, render } = surface()
  function OfflineReader() { useConversationView(null, undefined, true); return <p>Original reader offline</p> }
  await render(<OfflineReader />)
  expect(host.textContent).toContain('Original reader offline')
  await render(null)
  expect(host.textContent).toBe('')
})
it('real shared reader requests deferred process bodies and expands both original native and captured source owners', async () => {
  const f = await fixture(), { host, render } = surface(), calls = vi.spyOn(f.client, 'readAgentConversation')
  function Consumer() {
    const owner = useConversationView(f.client, f.ref, true)
    return owner.snapshot ? view(owner.snapshot, owner.readProcessDetail) : <p>Opening {owner.error?.message}</p>
  }
  await render(<Consumer />)
  await eventually(() => expect(host.querySelector('[data-deferred-process-id="captured-tool"]'), host.textContent).not.toBeNull())
  expect(calls.mock.calls[0]?.[0].processDetails).toBe('deferred')
  expect(calls.mock.calls.filter(([input]) => input.anchor)).toHaveLength(0)
  expect(host.textContent).not.toContain('captured body')
  await click(host, '[data-deferred-process-id="captured-tool"] > button')
  await eventually(() => expect(host.textContent).toContain('captured body'))
  const pre = host.querySelector('[data-deferred-process-id="captured-tool"] pre')!, text = pre.firstChild
  await click(host, '[data-deferred-process-id="captured-tool"] [aria-label="Format JSON"]')
  await click(host, '[data-deferred-process-id="captured-tool"] [aria-label="Copy tool input"]')
  expect(copy.mock.calls[0]?.[0]).toBe('{"exact":"captured body"}')
  await click(host, '[data-deferred-process-id="captured-tool"] > button')
  await click(host, '[data-deferred-process-id="captured-tool"] > button')
  expect(host.querySelector('[data-deferred-process-id="captured-tool"] pre')).toBe(pre)
  expect(pre.firstChild).toBe(text) // Format changed text once; disclosure kept its node.
  expect(host.querySelector('[data-deferred-process-id="captured-tool"] [aria-label="Format JSON"]')?.getAttribute('aria-pressed')).toBe('true')
  expect(calls.mock.calls.filter(([input]) => input.anchor?.record.source.recordId === 'captured-tool')).toHaveLength(1)
  await click(host, '[data-deferred-process-id="native-tool"] > button')
  await eventually(() => expect(host.querySelector('[data-native-record-id="native-tool"]')).not.toBeNull())
  // The opened step shows its only tool part directly; no nested trace row to click.
  expect(host.querySelector('[data-native-record-id="native-tool"] .conversation-tool-trace__payload--direct')).not.toBeNull()
  expect(host.textContent).toContain('native body')
  expect(calls.mock.calls.filter(([input]) => input.anchor?.record.source.recordId === 'native-tool')).toHaveLength(1)
  for (const control of f.controls) expect(control).not.toHaveBeenCalled()
})
it('opens a bounded captured gap in the original-version popover without moving the parent read', async () => {
  const f = await fixture(), { host, render } = surface()
  await f.store.applyTimelineMutation({ type: 'append', agentSessionId: f.ref.agentSessionId, item: {
    id: 'budget-step', agentSessionId: f.ref.agentSessionId, kind: 'tool_call', source: 'native-hook', status: 'complete',
    title: 'Original budget step', toolInput: 'exact original budget payload\n' + 'x'.repeat(96 * 1024), createdAt: 2000, updatedAt: 2000
  } })
  const db = new DatabaseSync(f.storePath)
  try { expect(db.prepare('DELETE FROM captured_process_headers WHERE record_id=?').run('budget-step').changes).toBe(1) }
  finally { db.close() }
  const frame = consumeConversationWindowPage(await settledConversationOpening(input => f.client.readAgentConversation(input),
    { ...f.ref, processDetails: 'deferred', maxBytes: 64 * 1024 }))
  if (frame.kind !== 'complete') throw Error('Expected a complete wire frame with an explicit source gap')
  const gap = frame.snapshot.coverage.flatMap(source => source.gaps).find(item => item.record?.source.recordId === 'budget-step')!
  expect(gap).toMatchObject({ code: 'AGENT_SESSION_HISTORY_BUDGET', continuation: expect.any(String) })
  const readOriginal = f.client.readAgentConversation.bind(f.client)
  let requests = 0
  const calls = vi.spyOn(f.client, 'readAgentConversation').mockImplementation((input, options) => {
    if (input.cursor === gap.continuation && ++requests === 1) return Promise.reject(new Error('原文暂时无法读取'))
    return readOriginal(input, options)
  })
  const held = holdSourceOpening()
  const originalRelease = f.client.releaseConversationView.bind(f.client)
  const release = vi.spyOn(f.client, 'releaseConversationView').mockImplementationOnce(async input => {
    const result = await originalRelease(input)
    await held.promise
    return result
  })
  await render(view(frame.snapshot, (target, signal) => readConversationProcessDetail(f.client, target, signal)))
  const healthy = host.querySelector('[data-deferred-process-id="captured-tool"]')
  expect(healthy).not.toBeNull()
  expect(host.textContent).not.toContain(gap.continuation)
  expect(requests).toBe(0)
  await act(async () => { host.querySelector<HTMLDetailsElement>('[data-conversation-coverage]')!.open = true })
  await click(host, '[data-conversation-gap="AGENT_SESSION_HISTORY_BUDGET"] button')
  await eventually(() => expect(host.querySelector('[role="dialog"]')?.textContent).toContain('原文暂时无法读取'))
  await click(host, '[role="dialog"] .conversation-detail-popover__content button')
  try {
    await eventually(() => expect(host.querySelector('[role="dialog"]')?.textContent).toContain('exact original budget payload'))
    expect(release).toHaveBeenCalledOnce()
  } finally { held.resolve() }
  expect(calls.mock.calls.filter(([input]) => input.cursor === gap.continuation).map(([input]) => input.anchor)).toEqual([undefined, undefined])
  expect(release.mock.calls.map(([input]) => input.view)).not.toContain(frame.snapshot.window.view)
  expect(host.querySelector('[data-deferred-process-id="captured-tool"]')).toBe(healthy)
  await click(host, '[role="dialog"] button[aria-label="关闭原文"]')
  expect(host.querySelector('[role="dialog"]')).toBeNull()
  expect(document.activeElement).toBe(host.querySelector('[data-conversation-gap="AGENT_SESSION_HISTORY_BUDGET"] button'))
})
it('locates an exact deferred step from its folded group with a visible reading anchor', async () => {
  const f = await fixture(), { host, render } = surface(), projection = projectConversationWindow(f.snapshot)
  const read = vi.fn((anchor: ConversationProcessDetailTarget, signal: AbortSignal) => readConversationProcessDetail(f.client, anchor, signal))
  const tail = [{ key: 'reading-tail', content: <span data-test-reading-tail /> }]
  const draw = (locatedMessageKey?: string) => render(<ConversationView sessionId={f.ref.agentSessionId} executionHostId={f.ref.hostId}
    records={projection.records} originalRecords={projection.originalRecords} page={projection.historyPage ?? null} timeline={projection.captured}
    insertions={tail} readProcessDetail={read} {...(locatedMessageKey ? { locatedMessageKey } : {})} />)
  await draw()
  const group = host.querySelector('[data-test-reading-tail]')!.closest<HTMLElement>('[data-conversation-process-key]')!
  expect(group).not.toBeNull()
  expect(group.querySelector('.native-process-observation__issue')?.textContent).toContain('1 条已加载记录标记为失败')
  expect(group.querySelectorAll('.native-process-observation__step')).toHaveLength(0)
  expect(read).not.toHaveBeenCalled()
  const target = projection.records.find(record => record.rawId === 'captured-tool')!
  await draw(conversationMessageSourceKey(target.agentSessionId, target.source)!)
  await eventually(() => expect(group.textContent).toContain('captured body'))
  expect(group.querySelector('[data-deferred-process-id="captured-tool"] > button')?.getAttribute('aria-expanded')).toBe('true')
  expect(read.mock.calls.map(([anchor]) => anchor.record)).toEqual([target.deferred!.records[0]!.reference])
  expect(read.mock.calls[0]![0]).toMatchObject({ revision: target.deferred!.records[0]!.revision })
  const original = group.querySelector('[data-deferred-process-id="captured-tool"] pre')!
  await click(host, '.wf-head')
  expect(original.isConnected).toBe(true)
  await click(host, '.wf-head')
  expect(group.querySelector('[data-deferred-process-id="captured-tool"] pre')).toBe(original)
  expect(read).toHaveBeenCalledTimes(1)
})
it.each([false, true])('opens a process-only outline and pages the original group (close during the next page: %s)', async closeDuringRead => {
  const count = 31, sid = 'outline-session'
  const f = await nativeHistoryFixture('claude', '', { agentSessionId: sid }); closes.push(f.close)
  for (let i = 0; i < count; i++) await f.store.applyTimelineMutation({ type: 'append', agentSessionId: sid, item: {
    id: 'original-step-' + i, agentSessionId: sid, kind: 'tool_call', status: i === 0 ? 'failed' : 'complete',
    source: 'native-hook', title: 'Step ' + i, toolOutput: 'original output ' + i, createdAt: i + 1, updatedAt: i + 1
  } })
  const readOriginal = f.client.readAgentConversation.bind(f.client)
  const { host, render } = surface(), read = vi.spyOn(f.client, 'readAgentConversation'), release = vi.spyOn(f.client, 'releaseConversationView')
  const ref = { hostId: 'local', agentSessionId: sid }
  const presentation = { controller: { current: null as ConversationPresentationController | null }, pending: false, onRelease() {} }
  let following = true
  const geometry = { viewport: () => host, following: () => following, pinToBottom() {}, pauseFollowing: vi.fn(() => { following = false }) }
  let accepted!: ReturnType<typeof projectConversationWindow>
  function Owner() {
    const owner = useConversationView(f.client, ref, true, { processDetails: 'outline', limit: 100 })
    if (!owner.snapshot) return <p>{owner.error?.message}</p>
    const projection = accepted = projectConversationWindow(owner.snapshot)
    return <ConversationView readingGeometry={geometry} presentation={presentation} sessionId={sid} executionHostId="local" records={projection.records} originalRecords={projection.originalRecords}
      page={projection.historyPage ?? null} timeline={projection.captured} outline={owner.snapshot.outline} openProcessGroup={owner.openProcessGroup}
      readProcessDetail={owner.readProcessDetail} />
  }
  const headers = () => host.querySelectorAll('[data-deferred-process-id]')
  const groups = () => read.mock.calls.filter(([input]) => input.processDetails === 'deferred' && input.cursor)
  await render(<Owner />)
  await eventually(() => expect(host.querySelector('[data-conversation-process-group] .log-fold__steps')?.textContent).toContain(String(count)))
  expect(host.querySelectorAll('[data-conversation-process-group]')).toHaveLength(1)
  expect(host.querySelector('.native-process-observation__issue')?.textContent).toContain('1 个步骤标记为失败')
  expect(headers()).toHaveLength(0); expect(groups()).toHaveLength(0)
  expect(host.textContent).not.toContain('original output')
  const rect = (top: number, height: number) => ({ top, bottom: top + height, left: 0, right: 390, x: 0, y: top, width: 390, height, toJSON() {} })
  vi.spyOn(host, 'getBoundingClientRect').mockReturnValue(rect(0, 720))
  vi.spyOn(host.querySelector<HTMLButtonElement>('[data-conversation-process-group] .wf-head')!, 'getBoundingClientRect').mockReturnValue(rect(80, 44))
  await click(host, '[data-conversation-process-group] .wf-head')
  expect(geometry.pauseFollowing).toHaveBeenCalledTimes(1)
  await eventually(() => expect(headers()).toHaveLength(24))
  expect(groups()).toHaveLength(1)
  expect(read.mock.calls.filter(([input]) => input.anchor)).toHaveLength(0)
  following = true
  vi.spyOn(host.querySelector<HTMLButtonElement>('[data-deferred-process-id="original-step-30"] > button')!, 'getBoundingClientRect').mockReturnValue(rect(135, 44))
  await click(host, '[data-deferred-process-id="original-step-30"] > button')
  expect(geometry.pauseFollowing).toHaveBeenCalledTimes(2)
  await eventually(() => expect(host.textContent).toContain('original output 30'))
  const exact = host.querySelector('[data-deferred-process-id="original-step-30"] pre')!
  expect(exact).not.toBeNull()
  const selected = window.getSelection()!, range = document.createRange()
  range.selectNodeContents(exact); selected.removeAllRanges(); selected.addRange(range)
  try {
    expect(presentation.controller.current!.canPresent({ ...accepted, records: [...accepted.records] })).toBe(true)
    expect(presentation.controller.current!.canPresent({ records: [], originalRecords: [], outline: [] })).toBe(false)
    expect(selected.toString()).toContain('original output 30')
  } finally { selected.removeAllRanges() }
  const older = [...host.querySelectorAll('button')].find(button => button.textContent === '读取更早步骤')!
  if (closeDuringRead) {
    const issued = holdSourceOpening(), resume = holdSourceOpening()
    const nextPage = read.mock.results.length
    read.mockImplementationOnce(async (input, options) => {
      const page = await readOriginal(input, options)
      issued.resolve()
      await resume.promise
      return page
    })
    await act(async () => older.click())
    try {
      await issued.promise
      await render(null)
    } finally { resume.resolve() }
    const child = await read.mock.results[nextPage]!.value
    const receipts = await Promise.all(release.mock.results.map(result => result.value))
    expect(receipts.filter(r => r.viewId === child.window.id).map(r => r.released)).toEqual([true])
    return
  }
  await act(async () => older.click())
  await eventually(() => expect(headers()).toHaveLength(count))
  expect(Array.from(headers(), row => row.getAttribute('data-deferred-process-id'))).toEqual(Array.from({ length: count }, (_, i) => 'original-step-' + i))
  expect(host.querySelector('[data-deferred-process-id="original-step-30"] pre')).toBe(exact)
  expect(groups()).toHaveLength(2)
  expect(read.mock.calls.filter(([input]) => input.anchor).map(([input]) => input.anchor!.record.source.recordId)).toEqual(['original-step-30'])
  await click(host, '[data-conversation-process-group] .wf-head')
  await click(host, '[data-conversation-process-group] .wf-head')
  expect(host.querySelector('[data-deferred-process-id="original-step-30"] pre')).toBe(exact)
  const last = read.mock.calls.findIndex(([input]) => input === groups().at(-1)![0])
  const child = await read.mock.results[last]!.value
  await render(null)
  expect(release.mock.calls.some(([input]) => input.view === child.window.view || input.view === child.window.replay)).toBe(true)
})

it('retains the original peer and its selected text at the recorded step position when earlier group pages arrive', async () => {
  const sid = 'outline-peer-session', f = await nativeHistoryFixture('claude', '', { agentSessionId: sid })
  closes.push(f.close)
  for (let index = 0; index < 28; index++) {
    const time = 2 * index
    await f.store.applyTimelineMutation({ type: 'append', agentSessionId: sid, item: {
      id: 'step-' + index, agentSessionId: sid, kind: 'tool_call', status: 'complete', source: 'native-hook',
      title: 'tool', createdAt: time, updatedAt: time
    } })
    if (index === 1) await f.store.applyTimelineMutation({ type: 'append', agentSessionId: sid, item: {
      id: 'report', agentSessionId: sid, kind: 'assistant_message', status: 'complete', source: 'native-hook',
      title: 'Report', content: 'original report', createdAt: time + 1, updatedAt: time + 1
    } })
  }
  const { host, render } = surface(), ref = { hostId: 'local', agentSessionId: sid }
  function Owner() {
    const owner = useConversationView(f.client, ref, true, { processDetails: 'outline', limit: 100 })
    if (!owner.snapshot) return null
    const projection = projectConversationWindow(owner.snapshot)
    return <ConversationView sessionId={sid} executionHostId="local" records={projection.records} originalRecords={projection.originalRecords}
      page={projection.historyPage ?? null} timeline={projection.captured} outline={owner.snapshot.outline} openProcessGroup={owner.openProcessGroup}
      readProcessDetail={owner.readProcessDetail} />
  }
  await render(<Owner />)
  const id = '[data-captured-reply-observation="report"]'
  await eventually(() => expect(host.querySelector('[data-conversation-process-group] ' + id)).not.toBeNull())
  expect(host.querySelectorAll(id)).toHaveLength(1)
  const peer = host.querySelector(id)!
  await click(host, id + ' button[aria-expanded]')
  const body = peer.querySelector('.log-turn__body p')!.firstChild!, range = document.createRange()
  range.selectNodeContents(body)
  const selected = window.getSelection()!
  selected.removeAllRanges(); selected.addRange(range)
  try {
    await click(host, '[data-conversation-process-group] .wf-head')
    await eventually(() => expect(host.querySelectorAll('[data-deferred-process-id]')).toHaveLength(24))
    const earlier = [...host.querySelectorAll('button')].find(button => button.textContent === '读取更早步骤')!
    await act(async () => earlier.click())
    await eventually(() => expect(host.querySelectorAll('[data-deferred-process-id]')).toHaveLength(28))
    const rows = [...host.querySelectorAll('[data-deferred-process-id], ' + id)]
    expect(rows.slice(1, 4)).toEqual([host.querySelector('[data-deferred-process-id="step-1"]'), peer, host.querySelector('[data-deferred-process-id="step-2"]')])
    await click(host, '[data-conversation-process-group] .wf-head')
    expect(host.querySelector(id)).toBe(peer)
    expect(peer.closest('[hidden], [inert]')).toBeNull()
    expect(range.startContainer).toBe(body); expect(selected.toString()).toBe('original report')
  } finally { selected.removeAllRanges() }
})

it('indexes nine original process groups without opening their readers and reveals an exact indexed step', async () => {
  const sid = 'outline-index-session', counts = [1, 4, 4, 3, 4, 3, 4, 3, 3]
  const events = counts.flatMap((count, group) => Array.from({ length: count }, (_, step) => ({
    timestamp: new Date(1000 * (10 * (group + 1) + step)).toISOString(),
    type: 'response_item', payload: { id: `original-${group}-${step}`, type: 'reasoning', turn_id: `turn-${group}`,
      summary: [{ type: 'summary_text', text: `Original step ${group}.${step}` }] }
  })))
  const f = await nativeHistoryFixture('codex', root => jsonl([{ type: 'session_meta', payload: { id: 'native-main', cwd: root } }, ...events]), { agentSessionId: sid })
  closes.push(f.close)
  const ref = { hostId: 'local', agentSessionId: sid }, { host, render } = surface()
  const targets: ConversationGroupTargets = new Map(), read = vi.spyOn(f.client, 'readAgentConversation')
  const release = vi.spyOn(f.client, 'releaseConversationView')
  let snapshot: ConversationWindowSnapshot | undefined, openProcessGroup: OpenConversationGroup | undefined
  function Owner({ pinned }: { pinned?: string }) {
    const owner = useConversationView(f.client, ref, true, { processDetails: 'outline', limit: 100 })
    snapshot = owner.snapshot ?? undefined; openProcessGroup = owner.openProcessGroup
    if (!snapshot) return null
    const projection = projectConversationWindow(snapshot)
    return <><input aria-label="原草稿" defaultValue="继续保留原草稿" /><ConversationView sessionId={sid} executionHostId="local"
      records={projection.records} originalRecords={projection.originalRecords} page={projection.historyPage ?? null} timeline={projection.captured}
      outline={snapshot.outline} groupPinned={id => id === pinned} groupTargets={targets} openProcessGroup={openProcessGroup}
      readProcessDetail={owner.readProcessDetail} /></>
  }
  const selector = '[data-conversation-process-index] button'
  const shells = () => [...host.querySelectorAll<HTMLElement>('[data-conversation-process-group]')]
  const reads = () => read.mock.calls.filter(([input]) => input.processDetails === 'deferred' && input.cursor)
  await render(<Owner />)
  await eventually(() => expect(host.querySelector(selector)?.textContent).toContain('9 段 · 29 步'))
  const originals = shells()
  expect(originals).toHaveLength(9)
  expect(originals.every(node => node.hidden && node.inert)).toBe(true)
  expect(reads()).toHaveLength(0)
  const draft = host.querySelector('input')!
  draft.value = '原草稿仍在'
  await click(host, selector)
  expect(shells()).toEqual(originals)
  expect(originals.every(node => !node.hidden)).toBe(true)
  expect(reads()).toHaveLength(0)
  await click(host, selector)
  const stepRef = { ...ref, source: { kind: 'native' as const, providerId: 'codex', nativeSessionId: 'native-main', recordId: 'original-7-2' } }
  const child = openProcessGroup!()
  try {
    const found = await child.locate(snapshot!.window.view!, stepRef, new AbortController().signal)
    const group = found.window.group!, record = projectConversationWindow(found).records[0]!
    expect(group.id).toBe(originals[7]!.dataset.conversationProcessGroup)
    expect(group.offset).toBe(0)
    await act(async () => { expect(targets.get(group.id)?.(group.revision, group.offset, record)).toBe(true) })
  } finally { child.close() }
  expect(host.querySelector(selector)?.getAttribute('aria-expanded')).toBe('true')
  expect(shells()).toEqual(originals)
  expect(host.querySelector('[data-deferred-process-id="original-7-2"]')?.closest('[hidden]')).toBeNull()
  expect(reads()).toHaveLength(0)
  const groupId = originals[1]!.dataset.conversationProcessGroup!
  await click(host, `[data-conversation-process-group="${CSS.escape(groupId)}"] .wf-head`)
  await eventually(() => expect(originals[1]!.querySelectorAll('[data-deferred-process-id]')).toHaveLength(4))
  expect(reads()).toHaveLength(1)
  await render(<Owner pinned={groupId} />)
  expect(shells()).toEqual(originals)
  expect(originals[1]!.hidden).toBe(false)
  expect(host.querySelector('input')).toBe(draft)
  expect(draft.value).toBe('原草稿仍在')
  for (const control of f.controls) expect(control).not.toHaveBeenCalled()
  await render(null)
  await Promise.all(release.mock.results.map(result => result.value))
})

it.each(['available', 'retired'] as const)('unrelated frame changes retain an in-flight exact anchor; retry reads its %s original version and inactive disclosure cancels', async availability => {
  const f = await fixture(), { host, render } = surface()
  let reject!: (reason: unknown) => void
  const read = vi.fn((anchor: ConversationProcessDetailTarget, signal: AbortSignal): Promise<ConversationWindowSnapshot> => read.mock.calls.length === 1
    ? new Promise((_resolve, fail) => { reject = fail }) : readConversationProcessDetail(f.client, anchor, signal))
  await render(view(f.snapshot, read)); await click(host, '[data-deferred-process-id="captured-tool"] > button')
  const anchor = read.mock.calls[0]![0], signal = read.mock.calls[0]![1]
  await f.store.applyTimelineMutation({ type: 'append', agentSessionId: f.ref.agentSessionId, item: {
    id: 'next-observation', agentSessionId: f.ref.agentSessionId, kind: 'assistant_message', source: 'native-hook',
    status: 'complete', title: 'Unrelated observation', content: 'Independent update', createdAt: 2000, updatedAt: 2000
  } })
  const next = consumeConversationWindowPage(await f.client.readConversationChanges({ ...f.ref, processDetails: 'deferred',
    checkpoint: f.snapshot.window.checkpoint, view: f.snapshot.window.view! }))
  if (next.kind !== 'complete') throw Error('Small updated frame should complete')
  const changed = next.snapshot
  expect(changed.units.flatMap(unit => unit.records).some(record => record.reference?.source.recordId === 'next-observation')).toBe(true)
  await render(view(changed, read))
  expect(read).toHaveBeenCalledTimes(1); expect(signal.aborted).toBe(false)
  if (availability === 'retired') {
    if (!('frontier' in anchor)) throw Error('An expanded original step must use its versioned anchor')
    await f.store.applyTimelineMutation({ type: 'update', agentSessionId: f.session.agentSessionId, itemId: 'captured-tool', updatedAt: 1002, toolInput: '{"replacement":"new version must not substitute old original"}' })
    const cut = anchor.frontier.frontier.cuts.find(source => source.kind === 'captured')!
    const retired = await f.store.readCapturedHistory(f.ref.agentSessionId, { epoch: cut.epoch, throughSequence: cut.sequence, recordId: 'captured-tool', recordRevision: anchor.revision })
    expect(retired.records).toMatchObject([{ item: null, revision: anchor.revision }])
  }
  await act(async () => reject(new Error('Original version temporarily unavailable')))
  await click(host, '[data-deferred-process-id="captured-tool"] p button')
  if (availability === 'available') await eventually(() => expect(host.textContent).toContain('captured body'))
  else {
    await eventually(() => expect(host.textContent).toContain('original captured version is unavailable'))
    expect(host.querySelector('[data-deferred-process-id="captured-tool"] p button')?.textContent).toContain('Retry original details')
    expect(host.textContent).not.toContain('new version must not substitute old original')
  }
  expect(read).toHaveBeenCalledTimes(2); expect(read.mock.calls[1]![0]).toEqual(anchor)
  const stall = vi.fn((_anchor: ConversationProcessDetailTarget, _signal: AbortSignal) => new Promise<ConversationWindowSnapshot>(() => {}))
  await render(view(changed, stall)); await click(host, '[data-deferred-process-id="native-tool"] > button')
  expect(stall).toHaveBeenCalledTimes(1)
  await render(view(changed, stall, false))
  expect(stall.mock.calls[0]![1].aborted).toBe(true)
})
it('raw nested details and JSON formatting perform their work only after the corresponding disclosure', async () => {
  const { host, render } = surface(), format = vi.spyOn(jsonc, 'format'), body = vi.fn(() => <ConversationToolPayload text={'{"n":900719925474099312345,"x":[1,2]}'} identity={platform} sourceIdentity={platform} copyLabel="Copy exact" />)
  await render(<ConversationRetainedDetails summary="Original details">{body}</ConversationRetainedDetails>)
  expect(body).not.toHaveBeenCalled(); expect(format).not.toHaveBeenCalled(); expect(host.querySelector('pre')).toBeNull()
  await act(async () => { const details = host.querySelector('details')!; details.open = true; details.dispatchEvent(new Event('toggle')) })
  expect(host.querySelector('pre')).not.toBeNull(); expect(format).not.toHaveBeenCalled()
  await click(host, '[aria-label="Format JSON"]'); expect(format).toHaveBeenCalledTimes(1)
  const pre = host.querySelector('pre')!
  await act(async () => { const details = host.querySelector('details')!; details.open = false; details.dispatchEvent(new Event('toggle')); details.open = true; details.dispatchEvent(new Event('toggle')) })
  expect(host.querySelector('pre')).toBe(pre); expect(format).toHaveBeenCalledTimes(1)
})

it('an unavailable exact version remains a retryable original target instead of accepting an empty body', async () => {
  const f = await fixture(), { host, render } = surface()
  const native = f.snapshot.units.flatMap(unit => unit.records).find(record => record.reference?.source.kind === 'native')!
  const anchor = { record: native.reference!, revision: native.revision, frontier: f.snapshot.window.checkpoint }
  const { writeFile } = await import('node:fs/promises')
  await writeFile(f.path, jsonl([{ type: 'assistant', uuid: 'native-tool', sessionId: 'native-main', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'native-call', name: 'inspect-native', input: { exact: 'changed native body' } }] } }]))
  await expect(readConversationProcessDetail(f.client, anchor, new AbortController().signal)).rejects.toThrow(/original native version/)
  const read = vi.fn((anchor: ConversationProcessDetailTarget, signal: AbortSignal) => readConversationProcessDetail(f.client, anchor, signal))
  await render(view(f.snapshot, read)); await click(host, '[data-deferred-process-id="native-tool"] > button')
  await eventually(() => expect(host.textContent).toContain('Retry original details'))
  expect(host.querySelector('[data-deferred-process-id="native-tool"]')).not.toBeNull()
  expect(host.textContent).not.toContain('changed native body')
  await click(host, '[data-deferred-process-id="native-tool"] p button')
  await eventually(() => expect(read).toHaveBeenCalledTimes(2))
  expect(read.mock.calls[0]![0]).toEqual(read.mock.calls[1]![0])
})

it('deferred step rows read like eager steps: recorded time, shared source label, no status wall', async () => {
  const f = await fixture(), { host, render } = surface()
  function Consumer() {
    const owner = useConversationView(f.client, f.ref, true)
    return owner.snapshot ? view(owner.snapshot, owner.readProcessDetail) : <p>Opening</p>
  }
  await render(<Consumer />)
  await eventually(() => expect(host.querySelectorAll('[data-deferred-process-id]')).toHaveLength(2))
  const row = (id: string) => host.querySelector<HTMLElement>(`[data-deferred-process-id="${id}"] > .log-row, [data-deferred-process-id="${id}"] > button`)!
  for (const id of ['native-tool', 'captured-tool']) expect(row(id)?.textContent).not.toContain('Status not recorded')
  expect(host.querySelector('[data-deferred-process-id="native-tool"]')!.textContent).not.toContain('Native record')
  // The captured record has a recorded span, so its row carries the time an eager step shows.
  expect(host.querySelector('[data-deferred-process-id="captured-tool"] .log-row__time')).not.toBeNull()
})

it('a new deferred version keeps its focused control until blur, then reads the updated original', async () => {
  const f = await fixture(), { host, render } = surface()
  const read = vi.fn((anchor: ConversationProcessDetailTarget, signal: AbortSignal) => readConversationProcessDetail(f.client, anchor, signal))
  await render(view(f.snapshot, read))
  const original = host.querySelector<HTMLButtonElement>('[data-deferred-process-id="captured-tool"] > button')!
  expect(original).not.toBeNull()
  await act(async () => original.focus())
  expect(document.activeElement).toBe(original)
  await f.store.applyTimelineMutation({ type: 'update', agentSessionId: f.session.agentSessionId, itemId: 'captured-tool',
    updatedAt: 1002, toolOutput: 'Original tool completed with the final retained output' })
  const next = consumeConversationWindowPage(await f.client.readConversationChanges({ ...f.ref, processDetails: 'deferred',
    checkpoint: f.snapshot.window.checkpoint, view: f.snapshot.window.view! }))
  if (next.kind !== 'complete') throw Error('Updated original deferred frame must complete')
  await render(view(next.snapshot, read))
  expect(original.isConnected, 'A focused deferred control must survive its pending remount').toBe(true)
  expect(document.activeElement).toBe(original)
  expect(read).not.toHaveBeenCalled()
  await act(async () => original.blur())
  await eventually(() => expect(host.querySelector('[data-deferred-process-id="captured-tool"] > button')).not.toBe(original))
  await click(host, '[data-deferred-process-id="captured-tool"] > button')
  await eventually(() => expect(host.textContent).toContain('final retained output'))
  const record = next.snapshot.units.flatMap(unit => unit.records).find(record => record.reference?.source.recordId === 'captured-tool')!
  expect(read.mock.calls[0]![0]).toMatchObject({ revision: record.revision })
  for (const control of f.controls) expect(control).not.toHaveBeenCalled()
})
