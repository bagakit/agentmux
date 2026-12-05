import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { AgentMuxClient, AgentMuxFileAgentSessionStore } from '@agentmux/core'
import type { MoteMainReader } from '@agentmux/core/mote-dialogue'
import { rpcOwnerFixture } from '../../../packages/core/test/helpers/public-rpc-owner.js'
import { createHostContext } from '../src/context/index.js'
import { createMoteScheduleThreads } from '../src/mote-schedule-threads.js'

async function fixture(arrivals = 1) {
  const executor = { providerId: 'grok', executorId: 'grok' }
  const f = await rpcOwnerFixture(['worker'], undefined, () => executor)
  const target = { spaceId: 'mote', zoneId: 'home', expectedResource: { hostId: 'local', workspaceId: 'work', workspacePath: f.root } }
  const source = { adapterId: 'test', accountId: 'me', channelId: 'room' }
  const person = { assertCurrent: async () => {} }
  const main: MoteMainReader = {
    readCurrentMoteMain: async () => ({ target, status: 'ready', identity: { hostId: 'local', moteId: 'original' },
      current: { hostId: 'local', sessionId: 'worker', displayWorkspaceId: 'work', groupId: 'g', tabId: 't', regionId: 'r' },
      roleRevision: 'role', resource: null, documentRevision: null, issue: null }),
    assertCurrent: person.assertCurrent
  }
  const launch = vi.fn(async () => 'worker')
  const resource = async () => ({ path: f.root, moteId: 'original', executors: () => [executor.executorId] })
  const open = (client: AgentMuxClient) => {
    const threads = createMoteScheduleThreads({ path: join(f.root, 'threads.sqlite'), client: () => client, resource, launch,
      owners: { main, agents: { resolve: async () => { throw Error('Unexpected Agent lookup') } } } })
    const host = createHostContext({ path: join(f.root, 'context.sqlite'), configurationPath: join(f.root, 'settings.json'),
      main, agentAudience: async () => ({ assertOwnAgent: person.assertCurrent }),
      channels: [{ adapterId: 'test', capabilities: ['automation'], account: async () => source.accountId,
        collect: async (_, cursor) => ({ cursor: String(Number(cursor) + 1), more: false, events: Number(cursor) >= arrivals ? [] :
          [{ id: 'event-' + Number(cursor), kind: 'text', senderId: 'another', at: Date.now(), automationEvent: 'mention', text: 'Hello' }] }) }] })
    host.runner.start({ threads, resource })
    return host
  }
  let host = open(f.client)
  const history = async () => (await host.automationHooks.call('automation.history', { target, from: 0, to: Number.MAX_SAFE_INTEGER }, person)).events
  vi.spyOn(f.client, 'listHostExecutors').mockResolvedValue({ runtimeId: 'fixture-runtime', executors: [{ ...executor,
    label: 'Grok', command: 'grok', source: 'provider-default', configRevision: 'default', availability: 'available' }] })
  const clock = Date.now
  let offset = 0
  vi.spyOn(Date, 'now').mockImplementation(() => clock() + offset)
  const poll = async (advance = 0) => {
    offset += advance
    await host.runner.poll()
  }
  const start = async (kind: 'shared' | 'mote') => {
    const subscriptionId = 'live'
    await host.owner.call('context.subscribe', { subscriptionId, target, source, userId: 'local' }, person)
    await host.automationHooks.call('automation.hook', { subscriptionId, target, enabled: true,
      rule: { ...(kind === 'shared' ? { thread: 'shared' as const } : { destination: { kind: 'mote' as const } }),
        event: 'mention', prompt: 'Check this notification', revision: 0, debounceMs: 0, maxWaitMs: 10000 } }, person)
    await poll(10)
    await poll()
  }
  const close = async () => {
    host.close()
    vi.restoreAllMocks()
    await f.close()
  }
  return { ...f, launch, start, poll, history, close, stop: () => host.close(), reopen: (client: AgentMuxClient) => { host = open(client) } }
}

it.each(['shared', 'mote'] as const)('wakes the original %s Hook wait after reopening Host and Core, without submitting again', async kind => {
  const f = await fixture()
  let reopened: AgentMuxClient | undefined
  try {
    const submit = f.client.submitAgentPrompt.bind(f.client)
    const initial = vi.spyOn(f.client, 'submitAgentPrompt').mockImplementationOnce((input, context) => {
      // Keep the real journal intake and interrupt the Runtime before its first byte.
      f.inner.connected = false
      return submit(input, context)
    })
    await f.start(kind)
    const [first] = await f.history()
    expect(first?.execution).toMatchObject({ status: 'unknown', agentSessionId: 'worker' })
    expect(initial).toHaveBeenCalledOnce()
    const key = { kind: 'prompt' as const, agentSessionId: 'worker', expectedRun: { runId: 'run-worker' }, submissionId: first!.submissionId }
    await vi.waitFor(async () => expect(await f.client.inspectAgentInput({ key })).toMatchObject({
      status: 'waiting', observation: 'owned', control: { waiting: { reason: 'runtime-unavailable' } }
    }))
    const { ref } = (await f.client.inspectAgentInput({ key }))!
    expect(f.inner.kernel.input).not.toHaveBeenCalled()
    f.stop()
    await f.client.dispose()

    reopened = new AgentMuxClient({ store: new AgentMuxFileAgentSessionStore(join(f.root, 'sessions.json')) })
    const inner = reopened as unknown as typeof f.inner
    for (const method of ['isConnected', 'connect', 'status', 'identity', 'input', 'openInput', 'observeOutput', 'attach', 'detach', 'stop'])
      inner.kernel[method] = f.inner.kernel[method]
    await inner.registry.load('local')
    inner.connected = true
    vi.spyOn(reopened.providers.get('grok'), 'planPromptInput').mockImplementation(body => ({ kind: 'single-phase', data: body + '\r' }))
    const resubmit = vi.spyOn(reopened, 'submitAgentPrompt')
    const wake = vi.spyOn(reopened, 'rejoinAgentInputWaiting')
    const read = () => reopened!.inspectAgentInput({ key })
    expect(await read()).toMatchObject({ ref, status: 'waiting', observation: 'rejoin-needed', continuation: 'rejoin-wait' })
    f.reopen(reopened)
    await f.poll(60000)
    expect(wake).toHaveBeenCalledWith({ ref, scope: 'wake-only' }, expect.anything())
    await vi.waitFor(async () => expect(await read()).toMatchObject({ ref, status: 'terminal-confirmed' }), { timeout: 4000 })
    await f.poll(60000)
    expect(await f.history()).toMatchObject([{ id: first!.id, submissionId: first!.submissionId,
      execution: { status: 'accepted', agentSessionId: 'worker' } }])
    expect(resubmit).not.toHaveBeenCalled()
    expect(f.launch).toHaveBeenCalledTimes(kind === 'shared' ? 1 : 0)
    expect(inner.kernel.input).toHaveBeenCalledExactlyOnceWith('run-worker', expect.objectContaining({ data: expect.stringContaining('Check this notification') }))
  } finally {
    await reopened?.dispose()
    await f.close()
  }
}, 20000)

it('merges later hits while the original Thread write is awaiting its Runtime ACK', async () => {
  const f = await fixture(3)
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const input = vi.mocked(f.inner.kernel.input as (...args: unknown[]) => Promise<unknown>)
  const write = input.getMockImplementation()!
  input.mockImplementationOnce(async (...args) => {
    const applied = await write(...args)
    await held
    return applied
  })
  try {
    vi.spyOn(f.client.providers.get('grok'), 'planPromptInput').mockImplementation(body => ({ kind: 'single-phase', data: body + '\r' }))
    const submit = vi.spyOn(f.client, 'submitAgentPrompt')
    await f.start('shared')
    await vi.waitFor(() => expect(input).toHaveBeenCalledOnce())
    const [first] = await f.history()
    expect(first?.execution).toMatchObject({ status: 'unknown', count: 1, agentSessionId: 'worker' })
    // Two separate collection windows, each past the zero debounce.
    for (let i = 0; i < 2; i++) {
      await f.poll(17000)
      await f.poll()
    }
    const pending = await f.history()
    expect(pending).toMatchObject([{ execution: { status: 'pending', count: 2 } },
      { id: first!.id, submissionId: first!.submissionId, execution: { status: 'unknown', count: 1 } }])
    expect(submit).toHaveBeenCalledOnce()
    expect(input).toHaveBeenCalledOnce()
    release()
    const key = { kind: 'prompt' as const, agentSessionId: 'worker', expectedRun: { runId: 'run-worker' }, submissionId: first!.submissionId }
    await vi.waitFor(async () => expect(await f.client.inspectAgentInput({ key })).toMatchObject({ status: 'terminal-confirmed' }))
    await f.poll(60000)
    await f.poll(60000)
    await vi.waitFor(async () => expect(await f.history()).toMatchObject([
      { id: pending[0]!.id, submissionId: pending[0]!.submissionId, execution: { status: 'accepted', count: 2 } },
      { id: first!.id, submissionId: first!.submissionId, execution: { status: 'accepted', count: 1 } }
    ]), { timeout: 4000 })
    expect(f.launch).toHaveBeenCalledOnce()
    expect(submit).toHaveBeenCalledTimes(2)
    expect(input).toHaveBeenCalledTimes(2)
  } finally {
    release()
    await f.close()
  }
}, 20000)
