// @vitest-environment happy-dom
import { bridge, owningBridge } from './helpers/first-execution-ipc-bridge'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { UserContextChannel } from '@agentmux/core'
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server'
import { connectAgentMuxRpc } from '../../../packages/core/src/public-rpc-client'
import { createHostContext } from '../../host/src/context/index'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  bridge.invoke.mockReset()
})

it('uses the trusted Settings bridge and original Unix user to manage a real Host subscription without a Bot', async () => {
  const desktop = await owningBridge()
  const target = { spaceId: 'space', zoneId: 'home', expectedResource: {
    hostId: 'local', workspaceId: '__scratch__', workspacePath: join(bridge.directory, 'scratch')
  } }
  const source = { adapterId: 'fixture', accountId: 'original-account', channelId: 'original-channel' }
  const ref = { subscriptionId: 'from-settings' }
  const account = vi.fn(async () => source.accountId)
  const collect = vi.fn<UserContextChannel['collect']>(async (_source, _cursor, current) => {
    await current()
    return { cursor: 'next', more: false, events: [{ id: 'signal', senderId: 'sender', kind: 'text', at: 1, text: 'private' }] }
  })
  const send = vi.fn(async () => { throw new Error('No external action in Settings') })
  const agentAudience = vi.fn(async () => undefined)
  const host = createHostContext({ path: join(bridge.directory, 'user-context.sqlite'),
    configurationPath: join(bridge.directory, 'configuration.json'), agentAudience,
    channels: [{ adapterId: source.adapterId, account, collect, send }],
    main: {
      readCurrentMoteMain: async () => ({ target, status: 'ready', identity: { hostId: 'local', moteId: 'mote' },
        resource: null, documentRevision: null, roleRevision: 'original', current: null, issue: null }),
      assertCurrent: async () => {}
    }
  })
  const server = new AgentMuxControlServer({ socketPath: join(bridge.directory, 'context.sock'), userContext: host.owner, automationHooks: host.automationHooks })
  try {
    await server.start()
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
    try {
      Object.assign(desktop.client, { forwardRpc: rpc.call.bind(rpc) })
      const route = vi.spyOn(desktop.runtime, 'callOriginalCore')
      vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', false)
      const { api } = await import('../src/renderer/src/lib/api')
      const { call } = api.userContext
      expect(await call('context.ls', { target })).toEqual({ subscriptions: [], next: null })
      expect(account).not.toHaveBeenCalled()
      expect(await call('context.account', { adapterId: source.adapterId })).toEqual({
        adapterId: source.adapterId, accountId: source.accountId
      })
      const grant = { ...ref, userId: 'local' as const, target, source }
      const subscription = await call('context.subscribe', grant)
      expect(subscription).toMatchObject({ ...grant, active: true, collectedAt: null })
      const rules = () => api.automation.call('automation.hooks', { target })
      expect(await rules()).toEqual({ hooks: [{ ...ref, source, enabled: false }], next: null })
      const change = { target, ...ref, enabled: true }
      expect(await api.automation.call('automation.hook', change)).toEqual({ ...ref, source, enabled: true })
      expect(route).toHaveBeenCalledWith('local', 'automation.hook', change, { transport: 'unix' })
      expect(await rules()).toEqual({ hooks: [{ ...ref, source, enabled: true }], next: null })
      expect(collect).not.toHaveBeenCalled()
      expect(await call('context.sync', ref)).toMatchObject({ ...grant, pending: true, issue: null })
      expect(collect).toHaveBeenCalledOnce()
      expect(collect.mock.calls[0]![0]).toEqual(source)
      expect(await rpc.call('context.ls', { target })).toMatchObject({ subscriptions: [{ ...grant, pending: true }] })
      expect(await api.automation.call('automation.history', { target, from: 0, to: Date.now() })).toEqual({
        events: [], buckets: [], next: null
      })
      expect(await call('context.revoke', ref)).toMatchObject({ ...grant, active: false })
      expect(await rules()).toEqual({ hooks: [], next: null })
      await expect(api.automation.call('automation.hook', change)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
      await expect(call('context.sync', ref)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
      expect(await call('context.ls', { target })).toEqual({ subscriptions: [], next: null })
      expect(route).toHaveBeenCalledWith('local', 'context.subscribe', grant, { transport: 'unix' })
      for (const [owner, , , context] of route.mock.calls) {
        expect(owner).toBe('local')
        expect(context).toEqual({ transport: 'unix' })
      }
      expect(account).toHaveBeenCalledOnce()
      expect(agentAudience).not.toHaveBeenCalled()
      expect(send).not.toHaveBeenCalled()
    } finally { await rpc.dispose() }
  } finally {
    await server.stop()
    host.close()
    await desktop.dispose()
  }
}, 30000)

it('rejects foreign frames, extra credentials and non-settings methods before routing to the original Host', async () => {
  const desktop = await owningBridge()
  try {
    const route = vi.spyOn(desktop.runtime, 'callOriginalCore')
    const handler = bridge.handlers.get('userContext:call')!
    const { sender } = desktop
    expect(() => handler({ sender, senderFrame: {} }, 'context.account', { adapterId: 'fixture' })).toThrow('Untrusted application')
    const ref = { subscriptionId: 'original' }
    const operation = { ...ref, operationId: 'original-operation' }
    const approval = { ...operation, source: { adapterId: 'fixture', accountId: 'account', channelId: 'room' }, text: 'original' }
    for (const [method, input] of [
      ['context.approve', approval], ['context.send', operation], ['context.inspect', operation],
      ['context.profile', ref], ['context.events', ref], ['context.read', { ...ref, sequence: 1 }],
      ['context.review', { ...ref, sequence: 1 }], ['connection.ls', {}]
    ]) {
      await expect(bridge.invoke('userContext:call', method, input)).resolves.toMatchObject({ ok: false, error: { code: 'INVALID_CONTROL_REQUEST' } })
    }
    await expect(bridge.invoke('userContext:call', 'context.account', { adapterId: 'fixture', token: 'unsolicited' }))
      .resolves.toMatchObject({ ok: false, error: { code: 'INVALID_CONTROL_REQUEST' } })
    await expect(bridge.invoke('automation:call', 'context.revoke', ref))
      .resolves.toMatchObject({ ok: false, error: { code: 'INVALID_CONTROL_REQUEST' } })
    expect(route).not.toHaveBeenCalled()
  } finally { await desktop.dispose() }
})
