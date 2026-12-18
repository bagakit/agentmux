import { setImmediate } from 'node:timers/promises'
import type { RoomBinding } from '@agentmux/core/connections'
import { afterEach, expect, it, vi } from 'vitest'
import { recordedRaster } from '../../core/test/helpers/recorded-raster.js'
import { ConnectionHost } from '../src/connection-host.js'
import type { PublicationAdapter } from '../src/publication-adapter.js'
import { PublicationHost, type PublicationHostOptions } from '../src/publication-host.js'
import { deferred } from './fixtures/profile-loopback.js'
import { publicationPage } from './fixtures/publication-page.js'

const native = { agentSessionId: 'session', source: { providerId: 'claude', nativeSessionId: 'original' }, cursor: 'start' }
const binding: RoomBinding = {
  bindingId: 'binding', revision: 1, state: 'active', authorizedBy: { kind: 'user', id: 'owner' },
  connectionId: 'connection', application: { domain: 'chat.example', appId: 'app' }, externalConversationId: 'room',
  executionHostId: 'local', agentSessionId: native.agentSessionId, sourceCheckpoints: [native],
  scope: { input: 'mentions-and-replies', publication: 'future-shared-conversation' }
}
const images = [recordedRaster(2), recordedRaster(3)].map((image, index) => ({
  ...image, key: index ? 'B' : 'A', dataBase64: image.bytes.toString('base64')
}))
const cleanup: Array<() => void> = []
afterEach(() => { for (const close of cleanup.splice(0).reverse()) close() })

async function fixture(outcome: 'confirmed' | 'unknown' | 'dispatching') {
  const uploaded: string[] = [], sent: string[] = []
  const started = deferred<void>(), pending = deferred<{ state: 'unknown' }>()
  let hold = true, revision = 0
  const publication: PublicationAdapter = {
    adapterId: 'fixture', renderVersion: 'v1', supportedRenderVersions: ['v1'], fragmentBytes: 4096,
    images: { maxBytes: 1024, accepts: () => true, async upload(image) {
      const imageKey = images.find(item => item.dataBase64 === image.dataBase64)?.key
      if (!imageKey) throw Error('Unexpected upload body')
      uploaded.push(imageKey)
      started.resolve()
      if (hold && outcome === 'dispatching') return pending.promise
      if (hold && outcome === 'unknown') return { state: 'unknown' }
      return { state: 'confirmed', imageKey }
    } },
    prepare(operation) {
      const upload = operation.uploads?.at(-1)
      if (hold || upload?.state !== 'confirmed' || !('imageKey' in upload)) throw Error('Message preparation unavailable')
      return { adapterId: 'fixture', renderVersion: 'v1', requestKey: operation.operationId,
        request: { method: 'POST', path: '/messages', body: upload.imageKey } }
    },
    async dispatch(request) {
      sent.push(request.request.body!)
      return { state: 'confirmed', mapping: { messageId: request.requestKey } }
    }
  }
  const connections = new ConnectionHost({ databasePath: ':memory:', secrets: { resolve: async () => 'fixture' },
    adapters: [{ adapterId: 'fixture', publication, test: vi.fn() }] })
  cleanup.push(() => connections.close())
  await connections.configure({ operationId: 'configure', expectedRevision: null, connection: { connectionId: binding.connectionId,
    application: binding.application, adapterId: 'fixture', label: 'Fixture', credentialRef: 'fixture', enabled: true } })
  const cut = (...visibility: ('public' | 'private')[]) => publicationPage(binding, { ...native, cursor: `cut-${++revision}` }, [{
    id: 'same-record', kind: 'assistant-message', messagePhase: 'final', contentParts: visibility.map((contentEligibility, index) => ({
      kind: 'resource', resourceType: 'image', reference: images[index]!.reference, contentEligibility
    }))
  }]).page
  let page = cut('public'), fresh = true
  const options: PublicationHostOptions = {
    connections, bindings: { listActive: () => [binding], readExact: () => binding, publicationAuthority: () => ({ binding, authorized: true }),
      readCurrent: vi.fn(), findActiveAudience: vi.fn(), effectiveGrant: vi.fn(), effectiveGrants: vi.fn(), findGrant: vi.fn(), readGrant: vi.fn() },
    conversation: {
      checkpoint: async () => page, observe: async (_reference, _listener, closed) => ({ ...page, closed, dispose() {} }),
      changes: async () => {
        if (fresh) { fresh = false; return page }
        return { ...page, items: [], window: { ...page.window, itemCount: 0 } }
      },
      async inspect(input) {
        await setImmediate()
        const { checkpoint, more, ...read } = page
        return { ...read, budgetBytes: input.maxBytes!, window: { ...read.window, anchor: input.anchor!, checkpoint } }
      },
      async resource(reference, input) {
        const { bytes, width, height, dataBase64 } = images[input.partIndex]!
        return { agentSessionId: reference.agentSessionId, source: input.source, recordId: input.recordId, partIndex: input.partIndex,
          reference: input.expectedReference, result: { status: 'read', mimeType: 'image/png', width, height, byteLength: bytes.length, dataBase64 } }
      },
      notification: vi.fn(), message: vi.fn()
    }
  }
  let host = new PublicationHost(options)
  cleanup.push(() => { host.close(); pending.resolve({ state: 'unknown' }) })
  const operations = () => host.store.list(binding, 100)
  const settle = async () => {
    host.refresh()
    const lane = host['lanes'].get(binding.bindingId)!
    while (lane.work || lane.contentReads?.size) {
      await setImmediate()
      expect(operations().some(op => op.state === 'cancelled' && op.reason === 'version-unavailable')).toBe(false)
    }
    expect(host.store.retainedCheckpoint(binding)).toEqual(page.checkpoint)
  }
  if (outcome === 'dispatching') await started.promise
  else await settle()
  const original = operations()[0]!
  expect(original.uploads).toMatchObject([{ state: outcome }])
  expect(original.attempt).toBeUndefined()
  expect(original.prepared).toBeUndefined()
  host.close()
  hold = false
  page = cut('private'); fresh = true
  host = new PublicationHost(options)
  pending.resolve({ state: 'unknown' })
  await settle()
  expect(sent).toEqual([])
  expect(uploaded).toEqual(['A'])
  expect((await host.inspect({ operationId: original.operationId })).delivery?.retrySource).toBeUndefined()
  return { host, original, operations, uploaded, sent, settle, async reveal(...visibility: Parameters<typeof cut>) {
    page = cut(...visibility); fresh = true
    await settle()
  } }
}

it.each([1, 2])('publishes the requalified sequence once after upload succeeded and the original was withdrawn (images=%i)', async count => {
  const { host, original, reveal, operations, sent, uploaded } = await fixture('confirmed')
  const retired = host.store.inspect(original.operationId)
  expect(retired).toMatchObject({ state: 'cancelled', reason: 'original-speech-withdrawn' })
  const publish = () => count === 1 ? reveal('public') : reveal('public', 'public')
  await publish()
  const expected = ['A', 'B'].slice(0, count)
  expect(sent).toEqual(expected)
  expect(uploaded).toEqual(expected)
  const before = operations()
  expect(before.map(op => op.state)).toEqual(['cancelled', ...expected.map(() => 'confirmed')])
  expect(host.store.recoverableGaps(binding)).toEqual([])
  expect(host.store.inspect(original.operationId)).toEqual(retired)
  await publish()
  expect(operations()).toEqual(before)
  expect(uploaded).toEqual(expected)
  expect(sent).toEqual(expected)
})

it.each(['unknown', 'dispatching'] as const)('preserves the exact %s upload for explicit recovery without automatic replay', async outcome => {
  const { host, original, reveal, settle, operations, sent, uploaded } = await fixture(outcome)
  const request = { operationId: original.operationId, source: { kind: 'content-upload' as const, attempt: 1 } }
  const context = { actor: binding.authorizedBy }
  await expect(host.retry(request, context)).rejects.toMatchObject({ code: 'PUBLICATION_RETRY_UNCONFIRMED' })
  await reveal('public', 'private')
  await settle()
  expect(uploaded).toEqual(['A'])
  expect(sent).toEqual([])
  expect(operations().map(op => op.operationId)).toEqual([original.operationId])
  expect((await host.inspect({ operationId: original.operationId })).delivery).toMatchObject({ state: 'not-applied', retrySource: request.source })
  const accepted = await host.retry(request, context)
  await settle()
  expect((await host.retry(request, context)).continuation).toEqual(accepted.continuation)
  await settle()
  expect(uploaded).toEqual(['A', 'A'])
  expect(sent).toEqual(['A'])
  expect(host.store.inspect(original.operationId)).toMatchObject({ state: 'confirmed', uploads: [{ state: 'unknown' }, { state: 'confirmed' }] })
})
