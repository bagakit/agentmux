import { afterEach, expect, it, vi } from 'vitest'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'
import { createTakeoverOwnerFixture } from './helpers/source-takeover-owner.js'
import { objectCliEnvironment } from './helpers/object-cli-rpc.js'
import type { AgentMuxStoredAgentSession } from '../src/types.js'
import { parseRpcNativeResult } from '../src/rpc-native-codec.js'
import { getAmuxProtocolTemplate } from '../src/amux-protocol.js'
import { DurableAgentMuxMessageQueue } from '../src/agent-global-message-queue.js'
import {
  parseAgentTakeoverDeliveryResult,
  type AgentTakeoverDelivery,
  type TakeoverAutomationReceipt,
  type TakeoverAutomationIdentity
} from '../src/agent-takeover.js'

const cleanup: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) await dispose()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

async function fixture() {
  const state = { advances: 0, fail: false, transfer: null as TakeoverAutomationReceipt | null }
  const f = await createTakeoverOwnerFixture(cleanup, {
    postLaunch: true,
    motePorts() {
      return {
        schedules: {
          async takeoverAutomation(input: TakeoverAutomationIdentity, advance?: { assertCurrent(): Promise<void> }) {
            if (!advance || state.transfer) return state.transfer
            await advance.assertCurrent()
            state.advances++
            if (state.fail) throw new Error('Original owner refused')
            return (state.transfer = {
              ...input,
              sourceAgentId: 'source-identity',
              recipientAgentId: 'recipient-identity',
              arrangementIds: ['same-arrangement']
            })
          }
        } as never
      }
    }
  })
  const existing = (await f.client.readAgentSession('neighbor'))!
  const common = { hostId: 'local', expectedRuntimeId: f.owner.runtimeId }
  const request: AgentTakeoverDelivery = {
    operationId: 'deliver-existing',
    source: { ...common, agentSessionId: f.source.agentSessionId, expectedRun: f.source.run, organization: null },
    recipient: { ...common, agentSessionId: existing.agentSessionId, expectedRun: existing.run }
  }
  const inspect = () => f.rpc.call('agent.takeover.deliver.inspect', request)
  const completed = async () => {
    await vi.waitFor(async () => expect(await inspect()).toMatchObject({ handoff: 'confirmed' }), { timeout: 8000, interval: 60 })
    return await inspect()
  }
  return { f, request, existing, inspect, completed, state }
}

it('delivers the exact original context into an existing conversation without creating or moving it', async () => {
  const { f, request, existing, completed } = await fixture()
  const submit = vi.spyOn(f.client, 'submitAgentPrompt')
  const before = await f.spatial.read()
  expect(await f.rpc.call('agent.takeover.deliver.inspect', request)).toMatchObject({ handoff: 'not-found' })
  expect(submit).not.toHaveBeenCalled()
  const pending = await f.rpc.call('agent.takeover.deliver', request)
  expect(pending.inputKey).toBeTruthy()
  const delivery = await completed()
  expect(delivery).toMatchObject({
    handoff: 'confirmed',
    issues: [],
    inputKey: { submissionId: request.operationId, agentSessionId: existing.agentSessionId, expectedRun: existing.run }
  })
  expect(submit).toHaveBeenCalledOnce()
  expect(submit.mock.calls[0]![0]).toMatchObject({
    agentSessionId: 'neighbor',
    admissionIntent: { kind: 'session-conversation' },
    execution: 'immediate',
    prompt: expect.stringContaining(getAmuxProtocolTemplate('agent-source', 'takeover'))
  })
  expect(submit.mock.calls[0]![0].prompt).toContain('read-via="agent context --help"')
  expect(await f.rpc.call('agent.takeover.deliver.inspect', request)).toEqual(delivery)
  expect(await f.rpc.call('agent.takeover.deliver', request)).toEqual(delivery)
  expect(submit).toHaveBeenCalledOnce()
  expect((await f.client.readAgentSession('neighbor'))?.creation).toEqual(existing.creation)
  expect(await f.spatial.read()).toEqual(before)
  expect(f.started).toHaveLength(0)
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
})

it('finds one original handoff from either participant by RPC and CLI without sending it again', async () => {
  const { f, request, completed, existing } = await fixture()
  const submit = vi.spyOn(f.client, 'submitAgentPrompt')
  const observe = vi.spyOn(f.client, 'inspectAgentInput')
  const method = 'agent.takeover.deliver.ls'
  const runtimeId = f.owner.runtimeId
  const inbound = { direction: 'incoming' as const, expectedRuntimeId: runtimeId, subject: { runtimeId, agentSessionId: existing.agentSessionId } }
  const outbound = { ...inbound, direction: 'outgoing' as const, subject: { runtimeId, agentSessionId: f.source.agentSessionId } }
  await expect(f.rpc.call(method, inbound, { credentials: f.credentials })).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  await expect(f.rpc.call(method, { ...inbound, expectedRuntimeId: 'another-owner' })).rejects.toThrow()
  expect(await f.rpc.call(method, inbound)).toMatchObject({ records: [], nextCursor: null })
  await f.rpc.call('agent.takeover.deliver', request)
  const confirmed = await completed()
  await f.rpc.call('agent.takeover.deliver', request)
  observe.mockClear()
  const page = await f.rpc.call(method, inbound)
  expect(page).toMatchObject({ direction: 'incoming', subject: inbound.subject, owner: { runtimeId },
    coverage: { scope: 'selected-owner', history: 'recorded-deliveries', unindexed: false }, nextCursor: null,
    records: [{ operationId: request.operationId, handoff: 'confirmed', inputKey: confirmed.inputKey,
      source: { runtimeId, agentSessionId: f.source.agentSessionId, run: f.source.run },
      recipient: { runtimeId, agentSessionId: existing.agentSessionId, run: existing.run } }] })
  // A transport can lose the input observation while leaving the correct key and summary intact.
  const { inputStatus: confirmedStatus, ...withoutStatus } = confirmed
  const { inputStatus: listedStatus, ...row } = page.records[0]!
  expect(confirmedStatus).toBeDefined()
  expect(listedStatus).toBe(confirmedStatus)
  for (const operation of ['agent.takeover.deliver', 'agent.takeover.deliver.inspect'] as const) {
    expect(() => parseRpcNativeResult(operation, withoutStatus, request)).toThrow()
    expect(() => parseRpcNativeResult(operation, { ...confirmed, inputStatus: 'waiting' }, request)).toThrow()
    const partial = { ...withoutStatus, handoff: 'unconfirmed', issues: ['Original observation unavailable'] }
    expect(parseRpcNativeResult(operation, partial, request)).toEqual(partial)
  }
  expect(parseRpcNativeResult(method, page, inbound)).toEqual(page)
  expect(() => parseRpcNativeResult(method, { ...page, records: [row] }, inbound)).toThrow()
  expect(observe).toHaveBeenCalledOnce()
  expect(JSON.stringify(page)).not.toContain('read-via=')
  expect((await f.rpc.call(method, outbound)).records).toEqual(page.records)
  const own = await f.rpc.call(method, outbound, { credentials: f.credentials })
  expect(own.records).toMatchObject([{ operationId: request.operationId, handoff: 'confirmed', inputKey: confirmed.inputKey }])
  expect(own.records[0]!.source).not.toHaveProperty('closeOperationId')
  await expect(f.rpc.call(method, { ...outbound, subject: { ...outbound.subject, runtimeId: 'wrong' } },
    { credentials: f.credentials })).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  expect((await f.rpc.call(method, { ...inbound, direction: 'outgoing' })).records).toEqual([])
  expect((await f.rpc.call(method, { ...inbound, subject: { ...inbound.subject, runtimeId: 'different' } })).records).toEqual([])
  const input = join(f.root, 'lookup.json')
  await writeFile(input, JSON.stringify(inbound))
  const { stdout } = await promisify(execFile)(process.execPath, [
    '--no-warnings', '--experimental-loader', new URL('./fixtures/agent-takeover-source-loader.mjs', import.meta.url).href,
    new URL('../src/agentmux.ts', import.meta.url).pathname, '--endpoint', 'unix://' + f.endpointPath,
    'agent', 'takeover', 'deliver', 'ls', '--input', input
  ], { env: objectCliEnvironment(f.root) })
  expect(JSON.parse(stdout)).toMatchObject({ ok: true, result: page })
  observe.mockRejectedValue(new Error('Exact recipient unavailable'))
  expect(await f.rpc.call(method, inbound)).toMatchObject({ records: [{ operationId: request.operationId, handoff: 'unconfirmed' }] })
  expect(submit).toHaveBeenCalledOnce()
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
  expect((await f.client.readAgentSession('neighbor'))?.creation).toEqual(existing.creation)
})

it('follows a saved input once, holds closure after a refused transfer and continues only on request', async () => {
  const { f, request, completed, state, inspect } = await fixture()
  Object.assign(request.source, { automationOperationId: 'original-transfer', closeOperationId: 'original-stop' })
  const stop = vi.spyOn(f.client, 'stopAgent')
  const submit = vi.spyOn(f.client, 'submitAgentPrompt')
  state.fail = true
  const delivery = await f.rpc.call('agent.takeover.deliver', request)
  expect(delivery).toMatchObject({ handoff: 'confirmed', inputStatus: 'terminal-confirmed',
    issues: [expect.stringContaining('Original owner refused')] })
  expect(delivery.sourceStop).toBeUndefined()
  await completed()
  expect(stop).not.toHaveBeenCalled()
  expect(state.advances).toBe(1)
  expect(stop).not.toHaveBeenCalled()
  state.fail = false
  const final = await f.rpc.call('agent.takeover.deliver', request)
  expect(final).toMatchObject({
    issues: [],
    handoff: 'confirmed',
    automationTransfer: { operationId: 'original-transfer', arrangementIds: ['same-arrangement'] },
    sourceStop: { operationId: 'original-stop', agentSessionId: 'source', expectedRun: f.source.run }
  })
  expect(await inspect()).toMatchObject({
    handoff: 'confirmed',
    sourceStop: { operationId: 'original-stop', admission: 'retained' },
    automationTransfer: final.automationTransfer
  })
  expect(stop).toHaveBeenCalledOnce()
  expect(submit).toHaveBeenCalledOnce()
})

it('settles transfer and closure on the original submit without a second click or a global stream', async () => {
  const { f, request, inspect, state } = await fixture()
  Object.assign(request.source, { automationOperationId: 'one-transfer', closeOperationId: 'one-stop' })
  const submit = vi.spyOn(f.client, 'submitAgentPrompt')
  const observe = vi.spyOn(f.client, 'onAgentInputReceipt')
  const stop = vi.spyOn(f.client, 'stopAgent')
  const result = await f.rpc.call('agent.takeover.deliver', request)
  expect(result).toMatchObject({ handoff: 'confirmed', automationTransfer: { operationId: 'one-transfer' },
    sourceStop: { operationId: 'one-stop' }, issues: [] })
  expect(observe).toHaveBeenCalledOnce()
  expect(observe.mock.calls[0]![0]).toEqual(result.inputKey)
  expect((await inspect()).sourceStop?.operationId).toBe('one-stop')
  expect(submit).toHaveBeenCalledOnce()
  expect(stop).toHaveBeenCalledOnce()
  expect(state.advances).toBe(1)
})

it('distinguishes a serving PTY from structured prompt admission when confirming an existing handoff', async () => {
  const { f, request, existing, completed, inspect } = await fixture()
  request.source.closeOperationId = 'after-pty-confirmed'
  const submit = vi.spyOn(f.client, 'submitAgentPrompt')
  // Simulate a transport without live receipt observation. Intake remains
  // usable and an explicit continuation must recheck the current target.
  vi.spyOn(f.client, 'onAgentInputReceipt').mockImplementationOnce(() => { throw new Error('No live receipts') })
  expect(await f.rpc.call('agent.takeover.deliver', request)).toMatchObject({ handoff: 'unconfirmed', inputStatus: 'waiting' })
  expect((await completed()).inputStatus).toBe('terminal-confirmed')
  const current = await f.client.statusAgent(existing.agentSessionId)
  const service = { revision: 1, owner: { type: 'serving' }, output: { type: 'serving' }, terminalFault: null,
    input: { phase: { type: 'open' }, unsettledCommands: 0, unsettledRequestBytes: 0, writeBlocked: false,
      completedInputBytes: 0, currentSize: { cols: 80, rows: 24 }, activeConfirmedBytes: 0 } } as const
  const status = vi.spyOn(f.client, 'statusAgent')
  status.mockResolvedValueOnce({ ...current, session: { ...current.session, structuredPromptInput: true } })
  expect(await inspect()).toMatchObject({ handoff: 'unconfirmed', inputStatus: 'terminal-confirmed' })
  expect(f.inner.kernel.stop).not.toHaveBeenCalled()
  status.mockResolvedValue({ ...current, run: { ...current.run, nativeService: service } })
  expect(await inspect()).toMatchObject({ handoff: 'confirmed', inputStatus: 'terminal-confirmed' })
  expect(await f.rpc.call('agent.takeover.deliver', request)).toMatchObject({
    handoff: 'confirmed', sourceStop: { operationId: request.source.closeOperationId }
  })
  expect(f.inner.kernel.stop).toHaveBeenCalledOnce()
  expect(submit).toHaveBeenCalledOnce()
})

it('holds source actions after PTY delivery until the original native identity is durable, without another submission', async () => {
  const { f, request, completed, existing, inspect, state } = await fixture()
  Object.assign(request.source, { automationOperationId: 'transfer-after-save', closeOperationId: 'close-after-save' })
  const submit = vi.spyOn(f.client, 'submitAgentPrompt')
  const stop = vi.spyOn(f.client, 'stopAgent')
  // Simulate a transport without live receipt observation. Intake remains
  // usable and an explicit continuation must recheck the current target.
  vi.spyOn(f.client, 'onAgentInputReceipt').mockImplementationOnce(() => { throw new Error('No live receipts') })
  expect(await f.rpc.call('agent.takeover.deliver', request)).toMatchObject({ handoff: 'unconfirmed', inputStatus: 'waiting' })
  expect((await completed()).inputStatus).toBe('terminal-confirmed')
  const provider = f.client.providers.get(existing.providerId)
  f.client.providers.replace({ ...provider, catalog: { ...provider.catalog,
    resumeStrategy: { kind: 'provider-native', locator: 'session-id' }, capabilities: { ...provider.catalog.capabilities, providerResume: true } } })
  await f.inner.registry.update(existing.agentSessionId, existing.run, (session: AgentMuxStoredAgentSession) => ({
    ...session, nativeHandle: { kind: 'provider', providerId: session.providerId, sessionId: 'original-native-receipt' }
  }))
  const durability = vi.spyOn(f.inner.registry, 'isDurabilityUnconfirmed').mockImplementation(id => id === existing.agentSessionId)
  expect((await f.client.statusAgent(existing.agentSessionId)).session).toMatchObject({
    nativeHandle: { sessionId: 'original-native-receipt' }, nativeHandlePersistence: 'unconfirmed'
  })
  const held = await f.rpc.call('agent.takeover.deliver', request)
  expect(held).toMatchObject({ handoff: 'unconfirmed', inputStatus: 'terminal-confirmed', issues: [expect.stringContaining('durable')] })
  expect((await inspect()).handoff).toBe('unconfirmed')
  expect(state.advances).toBe(0)
  expect(stop).not.toHaveBeenCalled()
  expect(await f.client.readAgentSession('source')).toEqual(f.source)
  durability.mockRestore()
  const catalog = vi.spyOn(f.client, 'catalog')
  expect((await inspect()).handoff).toBe('confirmed')
  expect(state.advances).toBe(0)
  expect(stop).not.toHaveBeenCalled()
  expect(await f.rpc.call('agent.takeover.deliver', request)).toMatchObject({
    handoff: 'confirmed', sourceStop: { operationId: 'close-after-save' }, automationTransfer: { operationId: 'transfer-after-save' }
  })
  expect(catalog).not.toHaveBeenCalled()
  expect(state.advances).toBe(1)
  expect(stop).toHaveBeenCalledOnce()
  expect(submit).toHaveBeenCalledOnce()
})

it('reads both original source receipts independently after the receiving Run or input observer becomes unavailable', async () => {
  const { f, request, completed, existing, inspect, state } = await fixture()
  Object.assign(request.source, { automationOperationId: 'transfer-before-exit', closeOperationId: 'stop-before-exit' })
  const submit = vi.spyOn(f.client, 'submitAgentPrompt')
  const stop = vi.spyOn(f.client, 'stopAgent')
  await f.rpc.call('agent.takeover.deliver', request)
  await completed()
  const final = await f.rpc.call('agent.takeover.deliver', request)
  expect(final).toMatchObject({ handoff: 'confirmed', sourceStop: { operationId: 'stop-before-exit' },
    automationTransfer: { operationId: 'transfer-before-exit' } })
  const expected = { handoff: 'unconfirmed', inputKey: final.inputKey, sourceStop: { operationId: 'stop-before-exit', admission: 'retained' },
    automationTransfer: final.automationTransfer, issues: [expect.any(String)] }
  const status = await f.client.statusAgent(existing.agentSessionId)
  vi.spyOn(f.client, 'statusAgent').mockResolvedValue({ ...status, run: { ...status.run, runId: 'replaced' } })
  expect(await inspect()).toMatchObject({ ...expected, inputStatus: 'terminal-confirmed' })
  vi.spyOn(f.client, 'inspectAgentInput').mockRejectedValue(new Error('The original recipient cannot be reached.'))
  expect(await inspect()).toMatchObject(expected)
  expect(await f.rpc.call('agent.takeover.deliver', request)).toMatchObject(expected)
  expect(submit).toHaveBeenCalledOnce()
  expect(stop).toHaveBeenCalledOnce()
  expect(state.advances).toBe(1)
})

async function reopenDelivery(f: Awaited<ReturnType<typeof fixture>>['f'], request: AgentTakeoverDelivery, remoteEndpoint?: string) {
  const loader = new URL('./fixtures/agent-takeover-source-loader.mjs', import.meta.url)
  const reader = new URL('./fixtures/agent-takeover-reader.mjs', import.meta.url)
  const registration = `import { register } from 'node:module'; register(${JSON.stringify(loader.href)}, ${JSON.stringify(import.meta.url)});`
  const { stdout } = await promisify(execFile)(process.execPath, [
    '--import', 'data:text/javascript,' + encodeURIComponent(registration), reader.pathname, f.root, f.owner.runtimeId,
    request.recipient.agentSessionId, request.operationId, JSON.stringify(request), ...(remoteEndpoint ? [remoteEndpoint] : [])
  ], { env: objectCliEnvironment(f.root) })
  const reopened = JSON.parse(stdout)
  expect(reopened.pid).not.toBe(process.pid)
  return reopened
}

it('reopens a completed source Stop in a fresh Core process without a live receiving Run', async () => {
  const { f, request, completed } = await fixture()
  request.source.closeOperationId = 'close-before-restart'
  const originalGraph = await f.spatial.read()
  await f.rpc.call('agent.takeover.deliver', request)
  await completed()
  const confirmed = await f.rpc.call('agent.takeover.deliver', request)
  expect(confirmed.sourceStop?.operationId).toBe('close-before-restart')
  const reopened = await reopenDelivery(f, request)
  expect(reopened.incoming.records).toEqual(reopened.outgoing.records)
  expect(reopened.incoming.records).toMatchObject([{ operationId: request.operationId,
    inputKey: confirmed.inputKey, source: { agentSessionId: f.source.agentSessionId, closeOperationId: 'close-before-restart' } }])
  expect(reopened).toMatchObject({ controls: 0, graphUnchanged: true, draft: 'Keep the unsent original.',
    result: { inputKey: confirmed.inputKey, handoff: 'unconfirmed',
      sourceStop: { admission: 'retained', operationId: 'close-before-restart', expectedRun: f.source.run } } })
  expect(await f.spatial.read()).toEqual(originalGraph)
})

it('refuses replacement Runs, missing authority, aliases of the original and late source actions without losing either Session', async () => {
  const { f, request, completed } = await fixture()
  const submit = vi.spyOn(f.client, 'submitAgentPrompt')
  const stop = vi.spyOn(f.client, 'stopAgent')
  await expect(f.rpc.call('agent.takeover.deliver', request, { credentials: f.credentials })).rejects.toMatchObject({
    code: 'CONTROL_PERMISSION_DENIED'
  })
  for (const recipient of [
    { ...request.recipient, agentSessionId: 'source' },
    { ...request.recipient, expectedRuntimeId: 'another-runtime' },
    { ...request.recipient, expectedRun: { runId: 'replacement' } },
    { ...request.recipient, inputEpoch: 'stale-epoch' }
  ])
    await expect(f.rpc.call('agent.takeover.deliver', { ...request, recipient })).rejects.toThrow()
  await expect(
    f.rpc.call('agent.takeover.deliver', { ...request, source: { ...request.source, expectedRun: { runId: 'replaced-source' } } })
  ).rejects.toThrow()
  expect(submit).not.toHaveBeenCalled()
  await f.rpc.call('agent.takeover.deliver', request)
  const receipt = await completed()
  for (const method of ['agent.takeover.deliver', 'agent.takeover.deliver.inspect'] as const) {
    await expect(f.rpc.call(method, { ...request, source: { ...request.source, closeOperationId: 'late-stop' } })).rejects.toMatchObject({
      code: 'AGENT_PROMPT_OPERATION_CONFLICT'
    })
    await expect(f.rpc.call(method, { ...request, recipient: { ...request.recipient, hostId: 'other-host' } })).rejects.toMatchObject({
      code: 'AGENT_PROMPT_OPERATION_CONFLICT'
    })
  }
  expect(() => parseAgentTakeoverDeliveryResult({ ...receipt, inputKey: { ...receipt.inputKey, submissionId: 'wrong' } }, request)).toThrow()
  expect(() =>
    parseAgentTakeoverDeliveryResult({ ...receipt, recipient: { ...request.recipient, expectedRun: { runId: 'other' } } }, request)
  ).toThrow()
  expect(submit).toHaveBeenCalledOnce()
  expect(stop).not.toHaveBeenCalled()
  expect(await f.client.readAgentSession('source')).toEqual(f.source)
})

async function crossRuntimeFixture() {
  const remote = await createTakeoverOwnerFixture(cleanup, { postLaunch: true, runtimeId: 'receiving-runtime' })
  const { f, request, inspect, completed } = await fixture()
  f.extraClients.push({ hostId: 'receiving', client: remote.client })
  const recipient = (await remote.client.readAgentSession('neighbor'))!
  request.recipient = { hostId: 'receiving', expectedRuntimeId: remote.owner.runtimeId, agentSessionId: recipient.agentSessionId, expectedRun: recipient.run }
  const file = f.client.agentMessageQueuePath()
  expect(remote.client.agentMessageQueuePath()).not.toBe(file)
  const page = vi.spyOn(f.client, 'runtimeDiagnostics').mockRejectedValueOnce(new Error('original-context-page-1'))
  const admit = remote.client.submitAgentPrompt.bind(remote.client)
  const submit = vi.spyOn(remote.client, 'submitAgentPrompt')
  const deliver = () => f.rpc.call('agent.takeover.deliver', request)
  return { f, remote, request, inspect, completed, file, page, submit, deliver, admit }
}

it('resumes the original cross-runtime handoff after a changed context page, then erases only its staged content', async () => {
  const { f, request, inspect, completed, file, page, submit, deliver } = await crossRuntimeFixture()
  submit.mockRejectedValueOnce(new Error('Interrupted before recipient intake'))
  await expect(deliver()).resolves.toMatchObject({ handoff: 'unconfirmed', issues: [expect.stringContaining('Interrupted')] })
  const prompt = submit.mock.calls[0]![0].prompt
  expect(prompt).toContain('original-context-page-1')
  expect((await readFile(file)).includes('original-context-page-1')).toBe(true)
  expect(await inspect()).toMatchObject({ handoff: 'unconfirmed' })
  const original = new DurableAgentMuxMessageQueue(file)
  const { route } = (await original.takeoverDeliveryRoute(request.operationId))!
  expect(await original.pendingTakeoverPrompt(route)).toBe(prompt)
  const current = await f.rpc.call('agent.context', { hostId: 'local', agentSessionId: 'source' })
  expect(JSON.stringify(current)).not.toContain('original-context-page-1')
  page.mockClear()
  expect(await deliver()).toMatchObject({ handoff: 'confirmed', inputStatus: 'terminal-confirmed' })
  expect(page).not.toHaveBeenCalled()
  expect(submit).toHaveBeenCalledTimes(2)
  expect(submit.mock.calls[1]![0]).toEqual(submit.mock.calls[0]![0])
  expect(await original.pendingTakeoverPrompt(route)).toBeNull()
  expect((await readFile(file)).includes('original-context-page-1')).toBe(false)
  expect(await completed()).toMatchObject({ handoff: 'confirmed', issues: [] })
  expect(await deliver()).toMatchObject({ handoff: 'confirmed' })
  expect(submit).toHaveBeenCalledTimes(2)
})

it('continues a staged cross-runtime handoff from a fresh process through the original hosted recipient', async () => {
  const { f, remote, request, completed, file, submit, deliver } = await crossRuntimeFixture()
  submit.mockRejectedValueOnce(new Error('Interrupted before recipient intake'))
  expect(await deliver()).toMatchObject({ handoff: 'unconfirmed' })
  const reopened = await reopenDelivery(f, request, remote.endpointPath)
  expect(reopened).toMatchObject({ controls: 0, graphUnchanged: true, draft: 'Keep the unsent original.',
    result: { inputKey: { submissionId: request.operationId }, inputStatus: 'waiting' } })
  expect(submit).toHaveBeenCalledTimes(2)
  expect(submit.mock.calls[1]![0].prompt).toBe(submit.mock.calls[0]![0].prompt)
  expect((await readFile(file)).includes('original-context-page-1')).toBe(false)
  expect(await completed()).toMatchObject({ handoff: 'confirmed', issues: [] })
}, 30000)

it('checks both original cross-runtime owners, authorization, Runs and the staged digest before resubmission', async () => {
  const { f, remote, request, inspect, file, submit, deliver } = await crossRuntimeFixture()
  submit.mockRejectedValueOnce(new Error('Interrupted before recipient intake'))
  await deliver()
  await expect(f.rpc.call('agent.takeover.deliver', request, { credentials: f.credentials })).rejects.toMatchObject({
    code: 'CONTROL_PERMISSION_DENIED'
  })
  for (const owner of [f, remote]) {
    const authority = await owner.client.agentCreationAuthority()
    vi.spyOn(owner.client, 'agentCreationAuthority').mockResolvedValueOnce({ ...authority, runtimeId: 'replacement-core' })
    if (owner === f) await expect(deliver()).rejects.toMatchObject({ code: 'RUNTIME_OWNER_MISMATCH' })
    else expect(await deliver()).toMatchObject({ handoff: 'unconfirmed', issues: [expect.stringContaining('Runtime changed')] })
  }
  vi.spyOn(f.client, 'readAgentSession').mockResolvedValueOnce({ ...f.source, run: { runId: 'other-source' } })
  await expect(deliver()).rejects.toMatchObject({ code: 'AGENT_TAKEOVER_SOURCE_CHANGED' })
  const status = await remote.client.statusAgent(request.recipient.agentSessionId)
  vi.spyOn(remote.client, 'statusAgent').mockResolvedValueOnce({ ...status, run: { ...status.run, runId: 'other-recipient' } })
  await expect(deliver()).rejects.toMatchObject({ code: 'AGENT_TAKEOVER_RECIPIENT_CHANGED' })
  const db = new DatabaseSync(file)
  try {
    db.prepare('UPDATE takeover_delivery_pending SET prompt=? WHERE operation_id=?').run('replacement prompt', request.operationId)
    await expect(deliver()).rejects.toMatchObject({ code: 'CONTROL_PROTOCOL_ERROR' })
    expect(await inspect()).toMatchObject({ handoff: 'unconfirmed' })
    db.prepare('DELETE FROM takeover_delivery_pending WHERE operation_id=?').run(request.operationId)
    expect(await deliver()).toMatchObject({ handoff: 'unconfirmed', issues: [expect.stringContaining('unavailable')] })
  } finally { db.close() }
  expect(submit).toHaveBeenCalledOnce()
  expect(remote.inner.kernel.input).not.toHaveBeenCalled()
})

it('keeps cross-runtime receipts usable when cleanup fails and retries cleanup only on explicit continuation', async () => {
  const { f, request, completed, inspect, file, submit, deliver } = await crossRuntimeFixture()
  request.source.closeOperationId = 'close-after-receipt'
  submit.mockRejectedValueOnce(new Error('Interrupted before recipient intake'))
  await deliver()
  const db = new DatabaseSync(file)
  try {
    const staged = () => db.prepare('SELECT 1 FROM takeover_delivery_pending WHERE operation_id=?').get(request.operationId)
    db.exec("CREATE TRIGGER prevent_release BEFORE DELETE ON takeover_delivery_pending BEGIN SELECT RAISE(ABORT, 'busy'); END")
    expect(await deliver()).toMatchObject({ handoff: 'confirmed', inputStatus: 'terminal-confirmed', issues: [expect.stringContaining('staged copy')] })
    await completed()
    expect(await deliver()).toMatchObject({ handoff: 'confirmed', issues: [expect.stringContaining('staged copy')],
      sourceStop: { operationId: request.source.closeOperationId } })
    db.exec('DROP TRIGGER prevent_release')
    const read = vi.spyOn(DurableAgentMuxMessageQueue.prototype, 'pendingTakeoverPrompt')
    const release = vi.spyOn(DurableAgentMuxMessageQueue.prototype, 'releaseTakeoverPrompt')
    expect(await inspect()).toMatchObject({ handoff: 'confirmed', issues: [] })
    expect(read).not.toHaveBeenCalled()
    expect(release).not.toHaveBeenCalled()
    expect(staged()).toBeTruthy()
    expect(await deliver()).toMatchObject({ handoff: 'confirmed', issues: [] })
    expect(staged()).toBeUndefined()
    expect(submit).toHaveBeenCalledTimes(2)
    expect(f.inner.kernel.stop).toHaveBeenCalledOnce()
  } finally { db.close() }
})

it('retains cross-runtime content on an observed intake until the confirmed original receipt is checked explicitly', async () => {
  const { request, completed, file, submit, deliver, admit } = await crossRuntimeFixture()
  submit.mockImplementationOnce(async (...args) => {
    const receipt = await admit(...args)
    if (!receipt || !('key' in receipt)) throw new Error('The original owner did not return its directed input receipt.')
    return { ...receipt, persistence: 'observed' as const }
  })
  expect(await deliver()).toMatchObject({ handoff: 'unconfirmed', inputStatus: 'waiting' })
  const queue = new DurableAgentMuxMessageQueue(file)
  const { route } = (await queue.takeoverDeliveryRoute(request.operationId))!
  expect(await queue.pendingTakeoverPrompt(route)).toBe(submit.mock.calls[0]![0].prompt)
  await completed()
  expect(await queue.pendingTakeoverPrompt(route)).toBe(submit.mock.calls[0]![0].prompt)
  expect(await deliver()).toMatchObject({ handoff: 'confirmed', issues: [] })
  expect(await queue.pendingTakeoverPrompt(route)).toBeNull()
  expect(submit).toHaveBeenCalledOnce()
})

it('uses a single cross-runtime payload and one dispatch when concurrent context reads differ', async () => {
  const { remote, page, completed, submit, deliver } = await crossRuntimeFixture()
  let release!: () => void
  const both = new Promise<void>(resolve => { release = resolve })
  page.mockReset()
    .mockImplementationOnce(async () => { await both; throw new Error('earlier page') })
    .mockImplementationOnce(async () => { release(); throw new Error('later page') })
  const results = await Promise.all([deliver(), deliver()])
  expect(results[0]?.inputKey).toEqual(results[1]?.inputKey)
  expect(page).toHaveBeenCalledTimes(2)
  expect(await completed()).toMatchObject({ handoff: 'confirmed' })
  expect(new Set(submit.mock.calls.map(([input]) => input.prompt)).size).toBe(1)
  expect(remote.inner.kernel.input).toHaveBeenCalledOnce()
})

it('commits cross-runtime content atomically, bounds reads to one operation and holds restored inputs', async () => {
  const { f } = await fixture()
  const file = f.client.agentMessageQueuePath()
  const queue = new DurableAgentMuxMessageQueue(file)
  const hash = (value: string) => createHash('sha256').update(value).digest('hex')
  const prompt = 'first-sensitive-content-' + 'x'.repeat(32768)
  const route = { operationId: 'staged', requestDigest: hash('request'), promptDigest: hash(prompt),
    sourceRuntimeId: f.owner.runtimeId, recipientRuntimeId: 'other' }
  await queue.takeoverDeliveryRoute(route.operationId, route, prompt)
  const db = new DatabaseSync(file)
  try {
    db.exec("CREATE TRIGGER prevent_route BEFORE INSERT ON takeover_delivery_routes BEGIN SELECT RAISE(ABORT, 'busy'); END")
    await expect(queue.takeoverDeliveryRoute('break', { ...route, operationId: 'break' }, prompt)).rejects.toThrow()
    expect(await queue.takeoverDeliveryRoute('break')).toBeNull()
    expect(db.prepare("SELECT 1 FROM takeover_delivery_pending WHERE operation_id='break'").get()).toBeUndefined()
    db.exec('DROP TRIGGER prevent_route')
    const body = 'independent-' + 'y'.repeat(8192)
    for (let i = 0; i < 32; i++) {
      const operationId = 'unrelated-' + i
      await queue.takeoverDeliveryRoute(operationId, { ...route, operationId, promptDigest: hash(body) }, body)
    }
    const size = () => db.prepare('SELECT count(*) AS rows, max(length(json)) AS maximum FROM records').get()
    const before = size()
    expect(Number(before?.maximum)).toBeLessThan(512)
    const queries: string[] = [], prepare = DatabaseSync.prototype.prepare
    const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: DatabaseSync, sql: string) {
      if (sql.includes('FROM takeover_delivery_pending')) queries.push(sql)
      return prepare.call(this, sql)
    })
    expect(await queue.takeoverDeliveryRoute(route.operationId)).toEqual({ route, restored: false })
    expect(queries).toHaveLength(0)
    expect(await queue.pendingTakeoverPrompt(route)).toBe(prompt)
    spy.mockRestore()
    expect(queries).toHaveLength(1)
    expect(db.prepare('EXPLAIN QUERY PLAN ' + queries[0]).all(route.operationId).map(row => row.detail))
      .toEqual([expect.stringMatching(/^SEARCH takeover_delivery_pending USING INDEX/)])
    const capture = await queue.storageRecoverySource().capture(join(f.root, 'cross-runtime-cut'))
    const restored = await queue.prepareRecoveryRestore({
      sourcePath: capture.members.find(member => member.id === 'journal')!.file,
      sourceMutexPath: capture.members.find(member => member.id === 'mutex')!.file,
      stagingPath: join(f.root, 'cross-runtime-held'), operationId: 'restore', expectedIncarnation: JSON.parse(capture.revision)[0]
    })
    const held = new DurableAgentMuxMessageQueue(restored.file)
    expect(await held.takeoverDeliveryRoute(route.operationId)).toEqual({ route, restored: true })
    await expect(held.pendingTakeoverPrompt(route)).rejects.toMatchObject({ code: 'AGENT_PROMPT_INPUT_UNCONFIRMED' })
    await expect(held.releaseTakeoverPrompt(route)).rejects.toMatchObject({ code: 'AGENT_PROMPT_INPUT_UNCONFIRMED' })
    db.exec('PRAGMA secure_delete=OFF')
    await queue.releaseTakeoverPrompt(route)
    expect(db.prepare('PRAGMA secure_delete').get()).toEqual({ secure_delete: 0 })
    expect(size()).toEqual(before)
    expect(db.prepare('SELECT count(*) AS remaining FROM takeover_delivery_pending').get()).toEqual({ remaining: 32 })
    expect((await readFile(file)).includes('first-sensitive-content-')).toBe(false)
    expect((await readFile(file)).includes('x'.repeat(1024))).toBe(false)
  } finally { db.close() }
})

it('finds one retained receipt by operation without loading unrelated handoffs, copying input bodies or growing the journal', async () => {
  const { f, request, completed } = await fixture()
  const { connectAgentMuxRpc } = await import('../src/public-rpc-client.js')
  const file = f.client.agentMessageQueuePath(),
    journal = new DurableAgentMuxMessageQueue(file)
  await f.rpc.call('agent.takeover.deliver', request)
  const original = await completed()
  const record = (await journal.takeoverDeliveryRoute(request.operationId))!
  expect(record.route).toMatchObject({
    operationId: request.operationId,
    sourceRuntimeId: f.owner.runtimeId,
    recipientRuntimeId: f.owner.runtimeId
  })
  const bytes = Buffer.byteLength(JSON.stringify(record.route))
  expect(bytes).toBeLessThan(512)
  for (let i = 0; i < 32; i++) {
    const operationId = 'other-operation-' + i
    await journal.takeoverDeliveryRoute(operationId, { ...record.route, operationId })
  }
  const fresh = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: f.endpointPath } })
  cleanup.push(() => fresh.dispose())
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const size = () => db.prepare('SELECT count(*) AS rows, sum(length(json)) AS bytes FROM records').get()
    const before = size()
    expect(db.prepare("SELECT 1 FROM sqlite_master WHERE name='takeover_delivery_pending'").get()).toBeUndefined()
    const prepare = DatabaseSync.prototype.prepare,
      queries: string[] = []
    const spy = vi.spyOn(DatabaseSync.prototype, 'prepare').mockImplementation(function (this: InstanceType<typeof DatabaseSync>, sql: string) {
      if (sql.includes('FROM takeover_delivery_routes')) queries.push(sql)
      return prepare.call(this, sql)
    })
    expect(await fresh.call('agent.takeover.deliver.inspect', request)).toEqual(original)
    spy.mockRestore()
    expect(size()).toEqual(before)
    expect(queries).toHaveLength(1)
    const plan = db
      .prepare('EXPLAIN QUERY PLAN ' + queries[0])
      .all(request.operationId)
      .map(row => row.detail)
    expect(plan).toEqual([expect.stringMatching(/^SEARCH t USING INDEX/), expect.stringMatching(/^SEARCH r USING INTEGER PRIMARY KEY/)])
  } finally {
    db.close()
  }
})

it('reads from the selected source when a second Host mapping appears during handoff', async () => {
  const { f, remote, deliver, submit, page } = await crossRuntimeFixture()
  const read = f.client.readAgentSession.bind(f.client)
  vi.spyOn(f.client, 'readAgentSession').mockImplementationOnce(async sid => {
    const original = await read(sid)
    f.extraClients.push({ hostId: 'local', client: remote.client })
    return original
  })
  await deliver()
  expect(page).toHaveBeenCalledOnce()
  expect(submit.mock.calls[0]![0].prompt).toContain('original-context-page-1')
})

it('rejects a changed source Run in the context before committing any route or submitting', async () => {
  const { f, request, inspect, submit, deliver } = await crossRuntimeFixture()
  const read = f.client.readAgentSession.bind(f.client)
  vi.spyOn(f.client, 'readAgentSession').mockImplementationOnce(read).mockImplementationOnce(async sid => {
    const selected = (await read(sid))!
    return { ...selected, run: { ...selected.run, runId: 'other-source-run' } }
  })
  await expect(deliver()).rejects.toMatchObject({ code: 'AGENT_TAKEOVER_SOURCE_CHANGED' })
  expect(submit).not.toHaveBeenCalled()
  expect(await inspect()).toMatchObject({ operationId: request.operationId, handoff: 'not-found' })
  expect(await read(f.source.agentSessionId)).toEqual(f.source)
})
