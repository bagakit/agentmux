// @vitest-environment happy-dom
import { act } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { composerDOM } from './helpers/composer-dom-fixture'
import { ComposerOutbox } from '../src/renderer/src/components/ComposerOutbox'
import type { ComposerQueuedMessage } from '../src/renderer/src/lib/queued-message'
import { api } from '../src/renderer/src/lib/api'
import { useAppStore, type AgentSteerQueueEntry } from '../src/renderer/src/store'

const dom = composerDOM()
const entry = (overrides: Partial<ComposerQueuedMessage> = {}): ComposerQueuedMessage => ({
  id: 'q1', text: 'Keep these exact words', status: 'queued', deliverable: true, ...overrides
})
const send = '.composer-outbox__send'
const archive = '[aria-label="归档这条待发消息"]'
const copy = '[aria-label="Copy message"]'
const record = (id: string) => dom.container.querySelector<HTMLElement>(`[data-record-key="queue:${id}"]`)!
async function disclose(owner: Element, selector = '.message-delivery-disclosure') {
  const details = owner.querySelector<HTMLDetailsElement>(selector)!
  await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle')) })
  return details
}

function actions() {
  return {
    onSend: vi.fn<(id: string) => void>(), onSelect: vi.fn(),
    onArchive: vi.fn(async () => {}), onCopy: vi.fn(async () => true)
  }
}

describe('queue delivery facts and recovery actions', () => {
  it('an explicit Send selects just this original and leaves a restored neighbor waiting', async () => {
    const callbacks = actions()
    const queued = [entry(), entry({ id: 'restored', text: 'Neighbor', awaitingExplicitSend: true })]
    await dom.render(<ComposerOutbox queued={queued} selectedId="q1" {...callbacks} />)
    const detail = await disclose(record('q1'))
    expect(detail.textContent).toContain('只提交这条消息')
    expect(record('q1').textContent).toContain(queued[0]!.text)
    expect(callbacks.onSend).not.toHaveBeenCalled()
    await dom.click(send)
    expect(callbacks.onSend).toHaveBeenCalledExactlyOnceWith('q1')
    await dom.render(<ComposerOutbox queued={queued} selectedId="restored" {...callbacks} />)
    expect((await disclose(record('restored'))).textContent).toContain('待手动发送')
    expect(callbacks.onSend).toHaveBeenCalledTimes(1)
    expect(callbacks.onArchive).not.toHaveBeenCalled()
  })

  it('opens the original deferred cause in place without a duplicate banner or implicit retry', async () => {
    const callbacks = actions()
    const original = entry({ status: 'deferred', error: 'Readiness not observed Diagnostic: latestOutputBytes=123' })
    await dom.render(<ComposerOutbox queued={[original]} selectedId={original.id} {...callbacks} />)
    const row = record(original.id)
    expect(row.closest('li')?.dataset.state).toBe('deferred')
    const details = await disclose(row)
    const report = await disclose(details, '.message-delivery-failure__details')
    expect(report.querySelector('[aria-label="诊断摘要"]')?.textContent).toContain(original.error)
    expect(dom.container.querySelectorAll('.message-delivery-failure')).toHaveLength(1)
    expect(dom.container.querySelector('.composer__queue-notice')).toBeNull()
    expect(callbacks.onSend).not.toHaveBeenCalled()
    await dom.click(send)
    expect(callbacks.onSend).toHaveBeenCalledExactlyOnceWith(original.id)
  })

  it('copies and checks a frozen previous Run without dispatching it to the current Run', async () => {
    const sid = 'agent-1', original = entry({ status: 'deferred', deliverable: false, unconfirmed: true,
      text: 'Original body\n  第二行', error: 'Earlier attempt has no receipt' })
    const stale: AgentSteerQueueEntry = { operationId: original.id, text: original.text, status: 'deferred', runId: 'old-run',
      promptCondition: { expectedRun: { runId: 'old-run' }, afterSubmissionId: 'old-predecessor' }, awaitingExplicitSend: true }
    useAppStore.setState({ agentSteerQueues: { [sid]: [structuredClone(stale)] } })
    const submit = vi.spyOn(api.sessions, 'submitPrompt').mockResolvedValue()
    const callbacks = actions(), refused = vi.fn()
    callbacks.onSend.mockImplementation(id => { void useAppStore.getState().sendQueuedAgentSteer(sid, id).catch(refused) })
    await dom.render(<ComposerOutbox queued={[original]} selectedId={original.id} {...callbacks} />)
    const row = record(original.id)
    expect((await disclose(row)).textContent).toContain('发送结果待核实')
    await dom.click(copy)
    expect(callbacks.onCopy).toHaveBeenCalledExactlyOnceWith(stale.text)
    expect(callbacks.onSend).not.toHaveBeenCalled()
    await dom.click(send)
    await vi.waitFor(() => expect(refused.mock.calls.length + submit.mock.calls.length).toBeGreaterThan(0))
    expect(submit).not.toHaveBeenCalled()
    expect(refused).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 'STALE_AGENT_SESSION' }))
    expect(callbacks.onSend).toHaveBeenCalledExactlyOnceWith(stale.operationId)
    expect(useAppStore.getState().agentSteerQueues[sid]).toMatchObject([stale])
    expect(dom.draft()).toBe('Keep my draft')
  })

  it('keeps send, copy and archive scoped to the selected operation across old and current Runs', async () => {
    const callbacks = actions()
    const old = entry({ deliverable: false }), current = entry({ id: 'q2', text: 'Current Run', status: 'deferred' })
    const queued = [old, current]
    await dom.render(<ComposerOutbox queued={queued} selectedId={null} {...callbacks} />)
    for (const item of queued) await dom.click(`li[data-operation-id="${item.id}"] [aria-label="复制这条待发消息"]`)
    expect(callbacks.onCopy.mock.calls).toEqual([[old.text], [current.text]])
    await dom.render(<ComposerOutbox queued={queued} selectedId={old.id} {...callbacks} />)
    expect((await disclose(record(old.id))).textContent).toContain('不会投递到其他 Run')
    expect(record(current.id)).toBeNull()
    await dom.click(archive)
    expect(callbacks.onArchive).toHaveBeenCalledExactlyOnceWith(old.id, old.text, true)
    expect(callbacks.onSend).not.toHaveBeenCalled()
    await dom.render(<ComposerOutbox queued={queued} selectedId={current.id} {...callbacks} />)
    expect(record(old.id)).toBeNull()
    expect(record(current.id).textContent).toContain(current.text)
    await dom.click(send)
    expect(callbacks.onSend).toHaveBeenCalledExactlyOnceWith(current.id)
    expect(callbacks.onArchive).toHaveBeenCalledTimes(1)
  })

  it('cannot recall or retry an in-flight message while its original stays readable', async () => {
    const callbacks = actions(), original = entry({ sending: true })
    await dom.render(<ComposerOutbox queued={[original]} selectedId={original.id} {...callbacks} />)
    expect((await disclose(record(original.id))).textContent).toContain('等待投递确认')
    expect(dom.container.querySelector('[aria-label="取消发送"]')).toBeNull()
    for (const selector of [send, archive]) {
      expect(dom.container.querySelector<HTMLButtonElement>(selector)?.disabled).toBe(true)
      await dom.click(selector)
    }
    expect(callbacks.onArchive).not.toHaveBeenCalled()
    expect(callbacks.onSend).not.toHaveBeenCalled()
    await dom.click(copy)
    expect(callbacks.onCopy).toHaveBeenCalledExactlyOnceWith(original.text)
  })

  it('exposes the shared record copy when the host has no queue clipboard action', async () => {
    const queued = [entry({ deliverable: false })]
    await dom.render(<ComposerOutbox queued={queued} selectedId="q1" onSelect={vi.fn()} />)
    expect(record('q1').querySelectorAll(copy)).toHaveLength(1)
    await dom.render(<ComposerOutbox queued={queued} selectedId={null} onSelect={vi.fn()} />)
    expect(dom.container.querySelector('[aria-label="复制这条待发消息"]')).toBeNull()
  })
})
