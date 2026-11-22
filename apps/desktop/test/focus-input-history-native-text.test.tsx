// @vitest-environment happy-dom
import { createHash } from 'node:crypto'
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import type { AgentSessionHistoryResourceRequest, AgentSessionHistoryResourceReadResult, AgentSessionUserMessage } from '@agentmux/core'
import { InputHistoryCard } from '../src/renderer/src/input-history/InputHistoryCard'
import type { InputHistoryRecord } from '../src/renderer/src/input-history/input-history-feed'
import { api } from '../src/renderer/src/lib/api'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const route = { hostId: 'route-alias', agentSessionId: 'input-session' }
const context = { agentName: 'Destination', moteName: 'Origin', providerName: 'Provider', moteId: 'mote' }
const source = { kind: 'native' as const, providerId: 'codex', nativeSessionId: 'native-session', recordId: 'native-record' }
const wire = 'wrapped readable suffix'
const bytes = Buffer.from(JSON.stringify({ kind: 'text', text: wire, readingRange: { start: 8, end: wire.length } }))
const sha256 = createHash('sha256').update(bytes).digest('hex')
function fixture(mixed: boolean): InputHistoryRecord {
  const message: AgentSessionUserMessage = {
    id: 'native-input', rawId: source.recordId, agentSessionId: route.agentSessionId,
    source, author: { kind: 'unknown' }, turnId: 'original-turn', content: mixed ? 'prefix' : 'User message',
    contentParts: [...(mixed ? [{ kind: 'text' as const, text: 'prefix' }] : []),
      { kind: 'resource', resourceType: 'text', reference: 'original-reference',
        content: { encoding: 'json-utf8', kind: 'text', byteLength: bytes.length, sha256 } }],
  }
  return { id: message.id, message, source: 'Provider history', route, sourceHostId: 'original-owner',
    original: { hostId: 'original-owner', agentSessionId: route.agentSessionId, source },
    text: message.content, originalText: mixed ? 'prefix' : '', status: { filter: 'other', label: 'Recorded' } }
}
function fragment(request: AgentSessionHistoryResourceRequest): AgentSessionHistoryResourceReadResult {
  const offset = request.offsetBytes ?? 0
  const chunk = bytes.subarray(offset, offset === 0 ? 19 : bytes.length)
  return { agentSessionId: route.agentSessionId, source: request.source, recordId: request.recordId,
    turnId: 'original-turn', partIndex: request.partIndex, reference: request.expectedReference,
    result: { status: 'fragment', encoding: 'json-utf8', dataBase64: chunk.toString('base64'),
      byteLength: chunk.length, totalBytes: bytes.length, offsetBytes: offset, sha256,
      nextOffsetBytes: offset === 0 ? chunk.length : null, ...(offset === 0 ? { continuationReference: 'next-fragment' } : {}) } }
}
async function toggle(open: boolean) {
  const details = dom.container.querySelector<HTMLDetailsElement>('.focus-input-history__disclosure')!
  await act(async () => { details.open = open; details.dispatchEvent(new Event('toggle')) })
}
const button = (label: string) => Array.from(dom.container.querySelectorAll('button')).find(node => node.textContent === label)!
function card(record: InputHistoryRecord, onTextRead: (record: InputHistoryRecord, text: string) => void, active = true) {
  return <InputHistoryCard record={record} onTextRead={onTextRead} context={context} active={active} previouslyRead={false} onBlock={() => {}} />
}

it.each([false, true])('reads a complete native message on expansion and copies its exact original text (mixed=%s)', async mixed => {
  const record = fixture(mixed), onTextRead = vi.fn()
  const read = vi.spyOn(api.sessions, 'historyResource').mockImplementation(async (_route, request) => fragment(request))
  const write = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue()
  await dom.render(card(record, onTextRead))
  expect(read).not.toHaveBeenCalled()
  await toggle(true)
  const prefix = mixed ? 'prefix\n' : ''
  expect(read).toHaveBeenCalledTimes(2)
  expect(read.mock.calls[0]).toEqual([route, { source: { providerId: source.providerId, nativeSessionId: source.nativeSessionId },
    recordId: source.recordId, turnId: 'original-turn', partIndex: mixed ? 1 : 0,
    expectedReference: 'original-reference', offsetBytes: 0, maxBytes: 128 * 1024 }])
  expect(read.mock.calls[1]![1]).toMatchObject({ expectedReference: 'next-fragment', offsetBytes: 19 })
  expect(onTextRead).toHaveBeenCalledExactlyOnceWith(record, prefix + 'readable suffix')
  expect(dom.container.querySelector('pre')?.textContent).toBe(prefix + wire)
  await act(async () => button('Copy original').click())
  expect(write).toHaveBeenCalledExactlyOnceWith(prefix + wire)
  await toggle(false); await toggle(true)
  expect(read).toHaveBeenCalledTimes(2)
})

it('preserves the record after a foreign Session receipt and retries only its exact original', async () => {
  const record = fixture(true), onTextRead = vi.fn()
  const read = vi.spyOn(api.sessions, 'historyResource')
    .mockImplementationOnce(async (_route, request) => ({ ...fragment(request), agentSessionId: 'other-session' }))
    .mockImplementation(async (_route, request) => fragment(request))
  await dom.render(card(record, onTextRead)); await toggle(true)
  expect(dom.container.textContent).toContain('different Agent')
  expect(button('Copy original').disabled).toBe(true)
  expect(dom.container.querySelector('pre')).toBeNull()
  expect(onTextRead).not.toHaveBeenCalled()
  await act(async () => button('Retry complete text').click())
  expect(read).toHaveBeenCalledTimes(3)
  expect(dom.container.querySelector('pre')?.textContent).toBe('prefix\n' + wire)
})

it.each(['hidden', 'collapsed', 'unmounted', 'changed-source'] as const)('discards late native bytes after %s', async boundary => {
  const record = fixture(false), onTextRead = vi.fn()
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const read = vi.spyOn(api.sessions, 'historyResource').mockImplementation(async (_route, request) => {
    await gate
    return fragment(request)
  })
  await dom.render(card(record, onTextRead)); await toggle(true)
  expect(read).toHaveBeenCalledOnce()
  if (boundary === 'hidden') await dom.render(card(record, onTextRead, false))
  else if (boundary === 'collapsed') await toggle(false)
  else if (boundary === 'unmounted') await dom.render(<div />)
  else await dom.render(card({ ...record, message: { ...record.message!, contentParts: [{ kind: 'text', text: 'later version' }] }, originalText: 'later version' }, onTextRead))
  await act(async () => { release(); await gate })
  expect(read).toHaveBeenCalledOnce()
  expect(onTextRead).not.toHaveBeenCalled()
  expect(dom.container.textContent).not.toContain(wire)
})
