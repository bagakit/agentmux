import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentMuxHostedClient } from '@agentmux/core/hosted'
import type { MobileSnapshotShare } from '@agentmux/core/mobile-web'
import { useSnapshotShare } from '../src/mobile-web/use-snapshot-share'
import { MobileWebReporter } from '../src/mobile-web/reporter'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const page = { documentId: 'device-document', buildId: 'standalone', namespaceDigest: null }
const key = 'ab'.repeat(16)
const image = '/9j/2Q=='
const reply = (input: MobileSnapshotShare) => ({ shareId: input.shareId, hostId: 'local', readId: key, receivedAt: 10, expiresAt: 600010,
  producer: { devicePrincipalId: 'phone', documentId: input.documentId } })
let current: ReturnType<typeof useSnapshotShare>
let root: ReturnType<typeof createRoot>
function Probe({ client, scope }: { client: AgentMuxHostedClient | null; scope?: string }) {
  current = useSnapshotShare(client, page, scope)
  return null
}
function connect(forwardRpc: unknown, scope?: string) {
  const client = forwardRpc ? { forwardRpc } as AgentMuxHostedClient : null
  return act(async () => { root.render(<Probe client={client} {...(scope ? { scope } : {})} />) })
}
afterEach(async () => {
  if (root) await act(async () => root.unmount())
  vi.useRealTimers()
})

it('keeps the original withdrawal through delayed admission and transport replacement, only in the same scope', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  root = createRoot(document.createElement('div'))
  const share = vi.fn(async (_method, input) => { vi.advanceTimersByTime(20000); return reply(input) })
  await connect(share, 'A')
  await act(async () => { await Promise.all([current.submit(image), current.submit(image)]) })
  expect(share).toHaveBeenCalledTimes(1)
  const [method, input] = share.mock.calls[0]!
  expect(method).toBe('app.mobile.snapshot.share')
  expect(input).toEqual({ ...page, observedAt: expect.any(Number), jpegBase64: image, shareId: expect.stringMatching(/^[0-9a-f]{32}$/u) })
  expect(current.share?.phase).toBe('shared')
  expect(JSON.stringify(current.share)).not.toContain(image)
  await connect(null)
  expect(current.share).toBeUndefined()
  await act(async () => current.forget())
  const revoke = vi.fn(async (_method, params) => ({ ...params, status: 'withdrawn' }))
  await connect(revoke, 'B')
  await act(async () => current.withdraw())
  expect(revoke).not.toHaveBeenCalled()
  await connect(revoke, 'A')
  await act(async () => { vi.advanceTimersByTime(590000) })
  expect(current.share?.phase).toBe('shared')
  await act(async () => current.withdraw())
  expect(revoke).toHaveBeenCalledWith('app.mobile.snapshot.revoke', { shareId: input.shareId })
  expect(current.share?.phase).toBe('withdrawn')
})

it('never promotes a foreign receipt or malformed withdrawal, never resends pixels and permits explicit recovery', async () => {
  root = createRoot(document.createElement('div'))
  const rpc = vi.fn(async (_method, input) => ({ ...reply(input), readId: 'foreign', secret: image }))
  await connect(rpc, 'A')
  await act(async () => current.submit(image))
  expect(current.share?.phase).toBe('unknown')
  await act(async () => current.withdraw())
  expect(current.share?.phase).toBe('unknown')
  expect(rpc.mock.calls.map(([method]) => method)).toEqual(['app.mobile.snapshot.share', 'app.mobile.snapshot.revoke'])
  expect(JSON.stringify(current.share)).not.toContain(image)
  await act(async () => current.forget())
  expect(current.share).toBeUndefined()
})

it('retains a rejected observation for manual retry while newer compatible evidence proceeds', async () => {
  const reporter = new MobileWebReporter(page)
  const rpc = vi.fn(async (_method, input) => ({ accepted: true, producer: { devicePrincipalId: 'phone', documentId: input.documentId } }))
  rpc.mockRejectedValueOnce(Object.assign(Error('private data'), { code: 'CONTROL_PROTOCOL_ERROR' }))
  reporter.bindClient({ forwardRpc: rpc } as unknown as AgentMuxHostedClient)
  reporter.setConnected(true)
  reporter.observeCatalog({ failure: { code: 'CONTROL_TIMEOUT' } })
  reporter.observeCatalog({ failure: { code: 'CONTROL_UNAVAILABLE' } })
  await vi.waitFor(() => expect(reporter.snapshot().queuedCount).toBe(1))
  expect(rpc).toHaveBeenCalledTimes(2)
  expect(rpc.mock.calls[1]![1].observation.code).toBe('CONTROL_UNAVAILABLE')
  reporter.retry()
  await vi.waitFor(() => expect(reporter.snapshot().queuedCount).toBe(0))
  expect(rpc.mock.calls[2]).toEqual(rpc.mock.calls[0])
  reporter.dispose()
})
