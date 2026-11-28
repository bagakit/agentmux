// @vitest-environment happy-dom
import { fixtureEpoch } from '../../../test/fixture-values.mjs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { AgentMuxClient, AgentMuxFileAgentSessionStore, type AgentMuxStoredAgentSession } from '@agentmux/core'
import type { SessionHistoryReference } from '../src/shared/contracts'
import { unwrapSessionInputOperationResult } from '../src/shared/session-input-result'
import { bridge, owningBridge } from './helpers/first-execution-ipc-bridge'
import { isolateCoreFixtureEnvironment } from './helpers/isolate-core-environment'

it('reads retired source, native and captured content through actual preload/IPC/Main without a Run lease or Runtime connection', async ({ onTestFinished }) => {
  onTestFinished(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })
  const root = await mkdtemp(join(tmpdir(), 'agentmux-retired-ipc-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const owner = await owningBridge()
  onTestFinished(owner.dispose)
  isolateCoreFixtureEnvironment(root)
  const native = join(root, 'native.jsonl')
  await writeFile(native, JSON.stringify({ sessionId: 'retained-native', uuid: 'native-body', type: 'user', message: { role: 'user', content: 'Original retained input' } }) + '\n')
  const store = new AgentMuxFileAgentSessionStore(join(root, 'agent-sessions.json'))
  const session: AgentMuxStoredAgentSession = { kind: 'agent', agentSessionId: 'retired-agent', providerId: 'claude', executorId: 'private-claude', hostId: 'private-host', workspacePath: root,
    run: { runId: 'never-controlled-run' }, retiredRuns: [], createdAt: fixtureEpoch(0, 0, 1), updatedAt: fixtureEpoch(0, 0, 1), hookBindingId: 'private-hook', hookToken: 'private-secret',
    nativeHandle: { kind: 'provider', providerId: 'claude', sessionId: 'retained-native', transcriptPath: native } }
  await store.compareAndSwap(null, session)
  await store.applyTimelineMutation({ type: 'append', agentSessionId: session.agentSessionId, item: { id: 'captured-body', agentSessionId: session.agentSessionId,
    kind: 'user_message', status: 'complete', source: 'user', createdAt: fixtureEpoch(0, 0, 100), updatedAt: fixtureEpoch(0, 0, 100), title: 'Input', content: 'Original captured input' } })
  await store.applyTimelineMutation({ type: 'append', agentSessionId: session.agentSessionId, item: { id: 'large-captured', title: 'Large input', agentSessionId: session.agentSessionId, kind: 'user_message', status: 'complete', source: 'user', createdAt: Date.now(), updatedAt: Date.now(), content: 'large budget ' + 'x'.repeat(8000) } })
  const reservation = { kind: 'stop' as const, reservationId: 'private-retire', ownerId: 'private-owner', ownerPid: process.pid,
    agentSessionId: session.agentSessionId, expectedRun: session.run, operationId: 'private-retire-operation', expiresAt: Date.now() + 60_000,
    stopOperation: { daemonInstance: 'private-unconnected', operationKey: 'private-stop', runId: session.run.runId } }
  await store.reserveLifecycle(reservation); await store.commitLifecycle(reservation, null)
  const client = new AgentMuxClient({ store })
  const connect = vi.spyOn(client, 'connect').mockRejectedValue(new Error('Private Runtime unavailable'))
  const kernel = (client as unknown as { kernel: Record<string, () => Promise<void>> }).kernel
  const controls = ['connect', 'start', 'input', 'resize', 'stop', 'attach', 'status'].map(name => vi.spyOn(kernel, name))
  // Keep a distinct Desktop Host to exercise the Core local → Desktop remapping.
  owner.runtime.commit({ hosts: [{ id: 'private-host', config: { id: 'private-host', kind: 'ssh', label: 'Private', hostname: 'target.invalid' }, client, executionHost: { kind: 'ssh', dispose: vi.fn() } as never }], removedHostIds: ['local'], reservedHostIds: [], hostSignatures: new Map() })
  const reference: SessionHistoryReference = { hostId: 'private-host', agentSessionId: 'retired-agent' }
  const sources = await bridge.api!.sessions.historySources()
  expect(sources.map(source => [source.agentSessionId, source.hostId, source.state])).toEqual([['retired-agent', 'private-host', 'retired']])
  expect(sources[0]).not.toHaveProperty('run')
  expect((await bridge.api!.sessions.historyPage(reference)).items.map(item => [item.id, item.contentParts])).toEqual([['native-body', [{ kind: 'text', text: 'Original retained input', contentEligibility: 'unconfirmed' }]]])
  expect((await bridge.api!.sessions.timeline(reference)).items.find(item => item.id === 'captured-body')?.content).toBe('Original captured input')
  const capturedReceipt = await bridge.api!.sessions.readHistory(reference, { source: 'captured', kind: 'user-message', query: 'captured' })
  expect(capturedReceipt).toMatchObject({ ok: true, value: reference })
  const capturedQuery = unwrapSessionInputOperationResult(capturedReceipt)
  expect(capturedQuery.hostId).toBe('private-host')
  expect(capturedQuery.userMessages?.map(message => [message.agentSessionId, message.content])).toEqual([['retired-agent', 'Original captured input']])
  const nativeQuery = unwrapSessionInputOperationResult(await bridge.api!.sessions.readHistory(reference, { source: 'native', kind: 'user-message', query: 'retained' }))
  expect(nativeQuery.userMessages?.map(message => [message.agentSessionId, message.content, message.source.kind])).toEqual([
    ['retired-agent', 'Original retained input', 'native']])
  const budgetQuery = await bridge.api!.sessions.readHistory(reference, { source: 'captured', kind: 'user-message', limit: 1, maxBytes: 4096 })
  expect(budgetQuery).toMatchObject({ ok: false, error: { code: 'AGENT_SESSION_HISTORY_BUDGET' } })
  if (budgetQuery.ok) throw new Error('Expected the original typed budget receipt')
  const detail = JSON.parse(budgetQuery.error.detail!)
  expect(detail).toMatchObject({ phase: 'query-result', requiredBytes: expect.any(Number), cursor: expect.any(String) })
  expect(detail.requiredBytes).toBeGreaterThan(4096)
  const expanded = unwrapSessionInputOperationResult(await bridge.api!.sessions.readHistory(reference, { source: 'captured', kind: 'user-message', limit: 1, cursor: detail.cursor, maxBytes: detail.requiredBytes }))
  expect(expanded.userMessages?.[0]?.content).toBe('large budget ' + 'x'.repeat(8000))
  const unavailableQuery = await bridge.api!.sessions.readHistory({ ...reference, hostId: 'foreign-host' }, { source: 'captured', kind: 'user-message' })
  expect(() => unwrapSessionInputOperationResult(unavailableQuery)).toThrow('not configured')
  await expect(bridge.api!.sessions.historyPage({ ...reference, hostId: 'foreign-host' })).rejects.toThrow('not configured')
  expect(connect).not.toHaveBeenCalled()
  expect(controls).toHaveLength(7)
  for (const control of controls) expect(control).not.toHaveBeenCalled()
})
