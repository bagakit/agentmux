import { appendFile } from 'node:fs/promises'
import { join } from 'node:path'
import { crc32 } from 'node:zlib'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { consumeConversationWindowPage } from '../src/conversation-changes.js'
import { createNativeInputCorrelation, nativeInputSourceId } from '../src/native-input-correlation.js'
import { SESSION_HISTORY_MAX_PAGE_BYTES } from '../src/session-history.js'
import { fileUploadRevision } from '../src/public-rpc-files.js'
import type { AgentPromptSubmissionRecord } from '../src/types.js'
import { jsonl, paginatedFixture, source, turn } from './helpers/codex-paginated.js'
import { settledConversationOpening } from './helpers/settled-conversation-opening.js'

const closes: Array<() => Promise<void>> = []
beforeEach(() => vi.stubEnv('AGENTMUX_MESSAGE_QUEUE_PATH', undefined))
afterEach(async () => {
  try { for (const close of closes.splice(0).reverse()) await close() }
  finally { vi.unstubAllEnvs() }
})

const prompt = 'Review @first and @second'
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64')
function pngWithComment(size: number) {
  const length = Buffer.alloc(4), checksum = Buffer.alloc(4)
  const metadata = Buffer.concat([Buffer.from('tEXtComment\0'), Buffer.alloc(size, 120)])
  length.writeUInt32BE(metadata.length - 4)
  checksum.writeUInt32BE(crc32(metadata))
  return Buffer.concat([png.subarray(0, -12), length, metadata, checksum, png.subarray(-12)])
}

const frames = [png, pngWithComment(128)]
const dataUrl = (bytes: Buffer) => 'data:image/png;base64,' + bytes.toString('base64')

type Fault = 'edited' | 'reordered' | 'not-uploaded' | 'external-path' | 'changed-nonce' | 'wrong-mime' | 'different-response' | 'undeclared-external-image'

async function sample(mode: 'paginated' | 'legacy', fault?: Fault, selected = frames, responseDetail = 'high') {
  expect(process.env.AGENTMUX_MESSAGE_QUEUE_PATH).toBeUndefined()
  const f = await paginatedFixture([], mode)
  closes.push(f.close)
  expect(f.client.agentMessageQueuePath()).toBe(join(f.root, 'global-messages.ndjson'))
  const { agentSessionId, run } = f.session
  const key = { kind: 'prompt' as const, agentSessionId, expectedRun: run, submissionId: 'image-input' }
  const clientCorrelation = createNativeInputCorrelation(key)
  const plan = { kind: 'native-rpc' as const, operation: 'start-or-steer' as const, protocolId: 'original', actorId: 'same-actor',
    threadId: source.nativeSessionId, sourceId: nativeInputSourceId(source), clientCorrelation }
  const inputImages = selected.map((bytes, index) => {
    const name = index ? '@second' : '@first', start = prompt.indexOf(name)
    return { start, end: start + name.length, bodyRevision: fileUploadRevision(Buffer.from(prompt)), observation: 'confirmed' as const,
      upload: { hostId: 'local', agentSessionId, expectedRun: run, operationId: 'image-' + index, name: 'same.png', mimeType: 'image/png',
        byteLength: bytes.length, revision: fileUploadRevision(bytes) } }
  })
  const admission: NonNullable<AgentPromptSubmissionRecord['admission']> = { inputKey: key, submissionId: key.submissionId, operationId: key.submissionId,
    acknowledged: true, transport: 'native', native: { plan, outcome: 'admitted', turnId: turn },
    intent: { run, ownerInstanceId: 'original', plan, prompt, execution: 'immediate', admissionIntent: { kind: 'session-conversation', expectedRun: run },
      message: { authorHuman: true, userContent: prompt, inputImages: fault === 'not-uploaded' || fault === 'undeclared-external-image' ? [] : inputImages } } }
  const next = { ...f.session, promptCompletionAdmission: admission }
  await f.store.compareAndSwap(f.session, next)
  Object.assign(f.session, next)
  const capturedId = 'prompt:' + key.submissionId
  await f.store.applyTimelineMutation({ type: 'append', agentSessionId, item: { id: capturedId, agentSessionId, kind: 'user_message',
    source: 'user', status: 'complete', authorHuman: true, publicContent: 'confirmed', inputRef: key, inputImages,
    title: 'Selected images', content: prompt, createdAt: next.createdAt, updatedAt: next.createdAt } })
  const actual = selected.map(dataUrl)
  if (fault === 'edited') {
    const changed = Buffer.from(selected[1]!)
    changed[Math.floor(changed.length / 2)]! ^= 1
    actual[1] = 'data:image/png;base64,' + changed.toString('base64')
  }
  if (fault === 'reordered') actual.reverse()
  if (fault === 'external-path' || fault === 'undeclared-external-image') actual[0] = 'https://example.invalid/image.png'
  if (fault === 'wrong-mime') actual[0] = actual[0]!.replace('image/png', 'image/jpeg')
  const correlation = fault === 'changed-nonce' ? createNativeInputCorrelation(key) : clientCorrelation
  const prepared = fault === 'different-response' ? [...actual].reverse() : actual
  const rows = mode === 'paginated' ? [{
    type: 'event_msg', payload: { type: 'item_completed', thread_id: source.nativeSessionId, turn_id: turn, item: {
      type: 'UserMessage', id: 'image-message', client_id: correlation,
      content: [{ type: 'text', text: prompt, text_elements: [] }, ...actual.map(image_url => ({ type: 'image', image_url, detail: 'high' }))]
    } }
  }] : [{
    type: 'response_item', payload: { type: 'message', role: 'user', id: 'image-message',
      content: [{ type: 'input_text', text: prompt }, ...prepared.map(image_url => ({ type: 'input_image', image_url, detail: responseDetail }))],
      internal_chat_message_metadata_passthrough: { turn_id: turn, content_item_kinds: ['user.text', ...prepared.map(() => 'user.image')],
        content_item_metadata: Array.from({ length: 1 + prepared.length }, () => ({ provenance: { type: 'user' } })) } }
  }, {
    type: 'event_msg', payload: { type: 'user_message', client_id: correlation, message: prompt, images: actual, image_details: actual.map(() => 'high'),
      local_images: [], audio: [], local_audio: [], text_elements: [] }
  }]
  await appendFile(f.transcriptPath, jsonl(rows))
  const history = await f.client.sessionHistoryPage(agentSessionId)
  const observed = history.items.find(item => item.conversation?.adoptedInput)
  if (fault) { expect(observed).toBeUndefined(); return }
  expect(observed?.conversation?.nativeInput?.images).toEqual(inputImages.map(({ upload }) => ({
    mimeType: upload.mimeType, revision: upload.revision, byteLength: upload.byteLength
  })))
  const opening = await settledConversationOpening(input => f.client.readAgentConversation(input), { hostId: 'local', agentSessionId, limit: 20, maxBytes: 1024 * 1024 })
  const value = consumeConversationWindowPage(opening)
  if (value.kind !== 'complete') throw Error('Expected all original image records')
  const messages = value.snapshot.units.filter(unit => unit.event.role === 'message')
  expect(messages).toHaveLength(1)
  expect(messages[0]!.records.map(record => record.reference?.source.recordId)).toContain(capturedId)
  expect(messages[0]!.records).toHaveLength(mode === 'legacy' ? 3 : 2)
}

for (const mode of ['legacy', 'paginated'] as const) {
  it('reconciles two original image byte revisions in ' + mode + ' history', () => sample(mode))
  it.each(['edited', 'reordered', 'not-uploaded', 'external-path', 'changed-nonce', 'wrong-mime', 'undeclared-external-image'] as const)(
    'retains the original without an image receipt for %s in ' + mode, fault => sample(mode, fault))
}

it('reconciles an original-detail response image with its high-detail input event', () =>
  sample('legacy', undefined, [png], 'original'))

it('keeps an original-detail response with different image bytes separate', () =>
  sample('legacy', 'different-response', frames, 'original'))

it.each([
  ['start-or-steer','turn/start'], ['steer','turn/steer'], ['queue-idle','thread/queue/add']
])('preserves both selected bytes and the original correlation on %s', async (operation, method) => {
  const { sendCodexNativeInput } = await import('@agentmux/providers/codex/input-protocol')
  const rpc = vi.fn(async (_method: string, params: unknown) => {
    const { input, clientUserMessageId } = params as { input: unknown[]; clientUserMessageId: string }
    return operation === 'queue-idle' ? { queuedSubmission: { input, clientUserMessageId, id: 'queued' } } :
      operation === 'steer' ? { turnId: turn } : { turn: { id: turn } }
  })
  const plan = { operation, threadId: source.nativeSessionId, clientCorrelation: 'original-client',
    ...(operation === 'steer' ? { expectedTurnId: turn } : {}) }
  const images = frames.map(bytes => ({ mimeType: 'image/png', dataBase64: bytes.toString('base64') }))
  await sendCodexNativeInput(rpc, () => Error('Original actor unavailable'), prompt, plan, images)
  expect(rpc).toHaveBeenCalledExactlyOnceWith(method, { threadId: source.nativeSessionId, clientUserMessageId: plan.clientCorrelation,
    ...(operation === 'steer' ? { expectedTurnId: turn } : {}),
    input: [{ type: 'text', text: prompt, ...(operation === 'queue-idle' ? { text_elements: [] } : {}) },
      ...frames.map(dataUrl).map(url => ({ type: 'image', url, detail: 'high' }))] })
})

it('keeps an altered native queue acknowledgement unconfirmed', async () => {
  const { sendCodexNativeInput } = await import('@agentmux/providers/codex/input-protocol')
  const rpc = vi.fn(async () => ({ queuedSubmission: { id: 'queued', clientUserMessageId: 'original-client',
    input: [{ type: 'text', text: prompt, text_elements: [] }, { type: 'image', url: dataUrl(frames[1]!), detail: 'high' }] } }))
  await expect(sendCodexNativeInput(rpc, () => Error('Unconfirmed original queue ACK'), prompt,
    { operation: 'queue-idle', threadId: source.nativeSessionId, clientCorrelation: 'original-client' },
    [{ mimeType: 'image/png', dataBase64: frames[0]!.toString('base64') }])).rejects.toThrow('Unconfirmed original queue ACK')
  expect(rpc).toHaveBeenCalledTimes(1)
})

it('leaves changed prepared legacy image bytes unassociated even with a matching input event', () => sample('legacy', 'different-response'))

it('reconciles every byte of a deferred paginated image', async () => {
  const large = pngWithComment(Math.ceil(SESSION_HISTORY_MAX_PAGE_BYTES * 3 / 8))
  expect(dataUrl(large).length).toBeGreaterThan(SESSION_HISTORY_MAX_PAGE_BYTES / 2)
  await sample('paginated', undefined, [png, large])
})
