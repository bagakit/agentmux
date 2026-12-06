// @vitest-environment happy-dom
import { createHash } from 'node:crypto'
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { fileUploadRevision, type AgentInputImageReference, type AgentSessionHistoryResourceRequest, type AgentSessionHistoryResourceReadResult, type AgentSessionUserMessage } from '@agentmux/core'
import * as completeInput from '@agentmux/client-ui/input-history-text'
import { InputHistoryCard } from '../src/renderer/src/input-history/InputHistoryCard'
import type { InputHistoryRecord } from '../src/renderer/src/input-history/input-history-feed'
import { api } from '../src/renderer/src/lib/api'
import { composerDOM } from './helpers/composer-dom-fixture'

const dom = composerDOM()
const route = { hostId: 'route-alias', agentSessionId: 'input-session' }
const context = { agentName: 'Destination', moteName: 'Origin', providerName: 'Provider', moteId: 'mote' }
const source = { kind: 'native' as const, providerId: 'codex', nativeSessionId: 'native-session', recordId: 'native-record' }
const wire = 'wrapped readable suffix'
const imageWire = '@/fixture/original.png 查看图像'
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
function fragment(request: AgentSessionHistoryResourceRequest, sourceBytes = bytes, sourceSha256 = sha256): AgentSessionHistoryResourceReadResult {
  const offset = request.offsetBytes ?? 0
  const chunk = sourceBytes.subarray(offset, offset === 0 ? 19 : sourceBytes.length)
  return { agentSessionId: route.agentSessionId, source: request.source, recordId: request.recordId,
    turnId: 'original-turn', partIndex: request.partIndex, reference: request.expectedReference,
    result: { status: 'fragment', encoding: 'json-utf8', dataBase64: chunk.toString('base64'),
      byteLength: chunk.length, totalBytes: sourceBytes.length, offsetBytes: offset, sha256: sourceSha256,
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

it.each([false, true])('native long input reads a complete native message on expansion and copies its exact original text (mixed=%s)', async mixed => {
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

it('native long input preserves the record after a foreign Session receipt and retries only its exact original', async () => {
  const record = fixture(true), onTextRead = vi.fn()
  let sourceSession = 'other-session'
  const read = vi.spyOn(api.sessions, 'historyResource').mockImplementation(async (_route, request) =>
    ({ ...fragment(request), agentSessionId: sourceSession }))
  await dom.render(card(record, onTextRead)); await toggle(true)
  expect(read).toHaveBeenCalledOnce()
  expect(onTextRead).not.toHaveBeenCalled()
  expect(dom.container.textContent).toContain('different Agent')
  expect(button('Copy original').disabled).toBe(true)
  expect(dom.container.querySelector('pre')).toBeNull()
  sourceSession = route.agentSessionId
  await act(async () => button('Retry complete text').click())
  expect(read).toHaveBeenCalledTimes(3)
  expect(dom.container.querySelector('pre')?.textContent).toBe('prefix\n' + wire)
})

it('native long input keeps original image reference text after deferred expansion', async () => {
  const record = fixture(false)
  const imageBytes = Buffer.from(JSON.stringify({ kind: 'text', text: imageWire, readingRange: { start: 0, end: imageWire.length } }))
  const imageSha256 = createHash('sha256').update(imageBytes).digest('hex')
  const imageBody = '@/fixture/original.png'
  const image: AgentInputImageReference = {
    start: 0,
    end: imageBody.length,
    bodyRevision: fileUploadRevision(new TextEncoder().encode(imageWire)),
    upload: {
      hostId: 'route-alias',
      agentSessionId: route.agentSessionId,
      expectedRun: { runId: 'original-run' },
      operationId: 'original-image',
      name: 'original.png',
      mimeType: 'image/png',
      byteLength: 3,
      revision: fileUploadRevision(new Uint8Array([1, 2, 3]))
    }
  }
  record.images = [image]
  const deferredRecord = { ...record, message: { ...record.message!, contentParts: [{ kind: 'resource' as const, resourceType: 'text' as const, reference: 'original-reference', content: { encoding: 'json-utf8' as const, kind: 'text' as const, byteLength: imageBytes.length, sha256: imageSha256 } }] }, originalText: '' }
  vi.spyOn(api.sessions, 'historyResource').mockImplementation(async (_route, request) => fragment(request, imageBytes, imageSha256))
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue()
  await dom.render(card(deferredRecord, vi.fn()))
  await toggle(true)
  expect(dom.container.querySelector('pre')?.textContent).toBe(imageWire)
  await act(async () => button('Copy original').click())
  expect(copy).toHaveBeenCalledExactlyOnceWith(imageWire)
})

it('native input with materialized text keeps original image reference text', async () => {
  const record = fixture(false)
  record.message = { ...record.message!, contentParts: [{ kind: 'text', text: imageWire }] }
  record.originalText = imageWire
  const image: AgentInputImageReference = {
    start: 0,
    end: '@/fixture/original.png'.length,
    bodyRevision: fileUploadRevision(new TextEncoder().encode(imageWire)),
    upload: {
      hostId: 'route-alias',
      agentSessionId: route.agentSessionId,
      expectedRun: { runId: 'original-run' },
      operationId: 'original-image',
      name: 'original.png',
      mimeType: 'image/png',
      byteLength: 3,
      revision: fileUploadRevision(new Uint8Array([1, 2, 3]))
    }
  }
  record.images = [image]
  const copy = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue()
  await dom.render(card(record, vi.fn()))
  await toggle(true)
  expect(dom.container.querySelector('pre')?.textContent).toBe(imageWire)
  await act(async () => button('Copy original').click())
  expect(copy).toHaveBeenCalledExactlyOnceWith(imageWire)
})

it.each(['hidden', 'collapsed', 'unmounted', 'changed-source'] as const)('native long input discards late native bytes after %s', async boundary => {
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

it('native long input opens the Focus action, finds a hydrated native suffix and copies the same private Hosted Provider record', async () => {
  const { mkdtemp, appendFile, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const isolated = await mkdtemp(join(tmpdir(), 'amx-focus-native-text-'))
  // The helper assigns another private journal to its owner. Keep every other queue
  // constructor during this test isolated as well, independent of the launch environment.
  vi.stubEnv('AGENTMUX_MESSAGE_QUEUE_PATH', join(isolated, 'messages.ndjson'))
  try {
    const { createHostedHistoryFixture } = await import('../../../packages/core/test/helpers/session-history-query')
    const { FocusScanActions } = await import('../src/renderer/src/components/FocusScanActions')
    const { focusScanAction } = await import('./fixtures/focus-scan-actions')
    const f = await createHostedHistoryFixture('claude', 1)
    try {
      expect(await f.ownerClient.readAgentMessageQueuePath()).toBe(join(f.root, 'global-messages.ndjson'))
      const heading = 'Original private input with deferred text'
      const suffix = 'suffix at the end of the private native input'
      const body = '中'.repeat(Math.ceil(2 * 1024 * 1024 / 3) + 100) + suffix
      const id = 'private-focus-deferred-record'
      await appendFile(f.transcript, JSON.stringify({ type: 'user', uuid: id, sessionId: 'original-native',
        message: { role: 'user', content: [{ type: 'text', text: heading }, { type: 'text', text: body }] } }) + '\n')
      const search = vi.spyOn(api.search, 'query').mockImplementation((query, context) =>
        f.rpc.call('app.search', query, context?.signal ? { signal: context.signal } : {}))
      vi.spyOn(api.ui, 'readWorkbenchInputArchive').mockResolvedValue({ entries: [], nextCursor: null })
      const read = vi.spyOn(api.sessions, 'historyResource').mockImplementation((control, input) =>
        f.client.sessionHistoryResource(control.agentSessionId, input))
      const complete = vi.spyOn(completeInput, 'inputHistoryText')
      const clipboard = vi.spyOn(api.ui, 'writeClipboardText').mockResolvedValue()
      await dom.render(<FocusScanActions order="priority" onOrderChange={() => {}} />)
      await focusScanAction(dom.container, 'Input history')
      const dialog = document.querySelector<HTMLElement>('.focus-input-history')!
      const cards = () => [...dialog.querySelectorAll<HTMLElement>('.focus-input-history__card')]
      const originalCard = () => cards().find(node => node.textContent?.includes(heading))
      expect(search).toHaveBeenCalledOnce()
      await act(async () => { await search.mock.results[0]!.value })
      expect(originalCard()).toBeDefined()
      expect(read).not.toHaveBeenCalled()
      const details = originalCard()!.querySelector('details')!
      await act(async () => { details.open = true; details.dispatchEvent(new Event('toggle')) })
      expect(complete).toHaveBeenCalledOnce()
      await act(async () => { await complete.mock.results[0]!.value })
      expect(originalCard()?.querySelector('pre')?.textContent?.endsWith(suffix)).toBe(true)
      expect(read.mock.calls.length).toBeGreaterThan(1)
      for (const [control, request] of read.mock.calls) {
        expect(control).toEqual(f.reference)
        expect(request).toMatchObject({ source: { providerId: 'claude', nativeSessionId: 'original-native' }, recordId: id, partIndex: 1 })
      }
      const input = dialog.querySelector<HTMLInputElement>('[aria-label="Search input history"]')!
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, suffix)
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      expect(cards()).toHaveLength(1)
      const copy = [...cards()[0]!.querySelectorAll('button')].find(node => node.textContent === 'Copy original')!
      await act(async () => copy.click())
      expect(clipboard.mock.calls.length).toBe(1)
      expect(clipboard.mock.calls[0]![0] === heading + '\n' + body).toBe(true)
      expect(search).toHaveBeenCalledOnce()
      expect(f.forbidden.map(spy => spy.mock.calls.length)).toEqual([0, 0, 0, 0, 0, 0, 0])
    } finally { await dom.render(<div />); await f.dispose() }
  } finally {
    vi.unstubAllEnvs()
    await rm(isolated, { recursive: true, force: true })
  }
}, 45000)
