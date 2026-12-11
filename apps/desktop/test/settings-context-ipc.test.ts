// @vitest-environment happy-dom
import { bridge, owningBridge } from './helpers/first-execution-ipc-bridge'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { UserContextChannel } from '@agentmux/core'
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server'
import { connectAgentMuxRpc } from '../../../packages/core/src/public-rpc-client'
import { ContextMux } from '../../host/src/context/amux/index'
import { createHostContext } from '../../host/src/context/index'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  bridge.invoke.mockReset()
})

it('preserves the real missing-token error and opens only the local default directory on a trusted click', async () => {
  const desktop = await owningBridge()
  const { shell } = await import('electron')
  const open = vi.fn(async (_path: string) => '')
  Object.assign(shell, { openPath: open })
  const fetch = vi.fn(async () => { throw new Error('Unexpected platform request') })
  vi.stubGlobal('fetch', fetch)
  vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', false)
  const owner = new ContextMux({ path: join(bridge.directory, 'user-context.sqlite'),
    profile: vi.fn(), authorize: vi.fn(async () => { throw new Error('No Mote') }) })
  const server = new AgentMuxControlServer({ socketPath: join(bridge.directory, 'account.sock'), userContext: owner })
  try {
    await server.start()
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
    try {
      Object.assign(desktop.client, { forwardRpc: rpc.call.bind(rpc) })
      const { api } = await import('../src/renderer/src/lib/api')
      for (const adapterId of ['feishu', 'slack']) {
        const variable = 'AGENTMUX_' + adapterId.toUpperCase() + '_USER_TOKEN_FILE'
        const code = adapterId.toUpperCase() + '_CONTEXT_CREDENTIAL_UNAVAILABLE'
        vi.stubEnv(variable, undefined)
        await expect(api.userContext.call('context.account', { adapterId })).rejects.toMatchObject({
          code, detail: adapterId + '-user-token', message: expect.stringContaining('default folder')
        })
        vi.stubEnv(variable, join(bridge.directory, 'private-override'))
        await expect(api.userContext.call('context.account', { adapterId })).rejects.toMatchObject({
          code, detail: variable, message: expect.not.stringContaining('private-override')
        })
      }
      expect(fetch).not.toHaveBeenCalled()
      const handler = bridge.handlers.get('userContext:openDefaultFolder')!
      expect(() => handler({ sender: desktop.sender, senderFrame: {} })).toThrow('Untrusted application')
      expect(open).not.toHaveBeenCalled()
      await api.userContext.openDefaultFolder()
      expect(open).toHaveBeenCalledWith(bridge.directory)
      open.mockResolvedValueOnce('sensitive host path')
      await expect(api.userContext.openDefaultFolder()).rejects.toThrow('Could not open the default folder')
      expect(open).toHaveBeenCalledTimes(2)
      expect(fetch).not.toHaveBeenCalled()
    } finally { await rpc.dispose() }
  } finally {
    Reflect.deleteProperty(shell, 'openPath')
    await server.stop()
    owner.close()
    await desktop.dispose()
  }
}, 30000)

it('verifies and stores only an explicit account from the trusted document, without a grant or token on RPC', async () => {
  const desktop = await owningBridge()
  vi.stubEnv('AGENTMUX_FEISHU_USER_TOKEN_FILE', undefined)
  vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', false)
  const fetch = vi.fn(async () => Response.json({ code: 0, data: { open_id: 'ou_first' } }))
  vi.stubGlobal('fetch', fetch)
  const owner = new ContextMux({ path: join(bridge.directory, 'user-context.sqlite'), profile: vi.fn(), authorize: vi.fn() })
  const server = new AgentMuxControlServer({ socketPath: join(bridge.directory, 'save.sock'), userContext: owner })
  try {
    await server.start()
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
    try {
      const forward = vi.fn(rpc.call.bind(rpc))
      Object.assign(desktop.client, { forwardRpc: forward })
      const { api } = await import('../src/renderer/src/lib/api')
      const { call, configureAccount } = api.userContext
      const input = { adapterId: 'feishu', token: 'private-test-string' }
      const request = { adapterId: input.adapterId }, account = { ...request, accountId: 'ou_first' }
      const handler = bridge.handlers.get('userContext:configureAccount')!
      expect(() => handler({ sender: desktop.sender, senderFrame: {} }, input)).toThrow('Untrusted application')
      await expect(call('context.account', input)).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
      await expect(configureAccount({ ...input, path: '/tmp/other' } as typeof input)).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
      vi.stubEnv('AGENTMUX_FEISHU_USER_TOKEN_FILE', join(bridge.directory, 'custom'))
      await expect(configureAccount(input)).rejects.toMatchObject({ code: 'HUMAN_ACCOUNT_CUSTOM' })
      expect(fetch).not.toHaveBeenCalled()
      vi.stubEnv('AGENTMUX_FEISHU_USER_TOKEN_FILE', undefined)
      await expect(configureAccount(input)).resolves.toEqual(account)
      await expect(call('context.accounts', request)).resolves.toEqual({ ...request, custom: false, hasDefault: false, accountIds: ['ou_first'] })
      expect(fetch).toHaveBeenCalledOnce()
      await expect(call('context.account', account)).resolves.toEqual(account)
      expect(JSON.stringify(forward.mock.calls.map(call => call.slice(0, 2)))).not.toContain(input.token)
      expect(forward.mock.calls.map(call => call[0])).toEqual(['context.accounts', 'context.accounts', 'context.accounts', 'context.accounts', 'context.account'])
    } finally { await rpc.dispose() }
  } finally {
    await server.stop()
    owner.close()
    await desktop.dispose()
  }
}, 30000)

it('uses the trusted Settings bridge and original Unix user to manage a real Host subscription without a Bot', async () => {
  const desktop = await owningBridge()
  const target = { spaceId: 'space', zoneId: 'home', expectedResource: {
    hostId: 'local', workspaceId: '__scratch__', workspacePath: join(bridge.directory, 'scratch')
  } }
  const source = { adapterId: 'fixture', accountId: 'original-account', channelId: 'original-channel' }
  const ref = { subscriptionId: 'from-settings' }
  const account = vi.fn(async () => source.accountId)
  const discover = vi.fn<NonNullable<UserContextChannel['discover']>>(async (accountId, after, current) => {
    await current()
    expect(accountId).toBe(source.accountId)
    return after ? { conversations: [{ channelId: source.channelId }], next: null } : { conversations: [], next: 'channel-page' }
  })
  const searchGroups = vi.fn<NonNullable<UserContextChannel['searchGroups']>>(async (accountId, query, after, current) => {
    await current()
    expect(accountId).toBe(source.accountId)
    expect(query).toBe('Project 123')
    return after ? { conversations: [{ channelId: source.channelId }], next: null } : { conversations: [], next: 'group-page' }
  })
  const collect = vi.fn<UserContextChannel['collect']>(async (_source, _cursor, current) => {
    await current()
    return { cursor: 'next', more: false, events: [{ id: 'signal', senderId: 'sender', kind: 'text', at: 1, text: 'private' }] }
  })
  const send = vi.fn(async () => { throw new Error('No external action in Settings') })
  const agentAudience = vi.fn(async () => undefined)
  const host = createHostContext({ path: join(bridge.directory, 'user-context.sqlite'),
    configurationPath: join(bridge.directory, 'configuration.json'), agentAudience,
    channels: [{ adapterId: source.adapterId, capabilities: ['account', 'discover', 'search-groups', 'history'], account, discover, searchGroups, collect, send }],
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
      expect((await call('context.connectors', {})).connectors).toContainEqual({
        adapterId: source.adapterId, identity: 'human', capabilities: ['account', 'discover', 'search-groups', 'history', 'send']
      })
      expect(account).not.toHaveBeenCalled()
      expect(await call('context.account', { adapterId: source.adapterId })).toEqual({
        adapterId: source.adapterId, accountId: source.accountId
      })
      const verified = { adapterId: source.adapterId, accountId: source.accountId }
      expect(discover).not.toHaveBeenCalled()
      const first = await call('context.discover', verified)
      expect(first.conversations).toEqual([])
      expect(await call('context.discover', { ...verified, after: first.next! })).toEqual({
        ...verified, conversations: [{ channelId: source.channelId }], next: null
      })
      expect(discover.mock.calls.map(([, after]) => after)).toEqual([undefined, 'channel-page'])
      const search = { ...verified, groupQuery: 'Project 123' }
      const partial = await call('context.discover', search)
      expect(partial.conversations).toEqual([])
      expect(partial.next).toBeTruthy()
      for (const wrong of [verified, { ...search, accountId: 'other' }, { ...search, groupQuery: 'other' }])
        await expect(call('context.discover', { ...wrong, after: partial.next! })).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
      await expect(call('context.discover', { ...search, after: first.next! })).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
      expect(discover).toHaveBeenCalledTimes(2)
      expect(searchGroups).toHaveBeenCalledOnce()
      expect(await call('context.discover', { ...search, after: partial.next! })).toEqual({
        ...verified, conversations: [{ channelId: source.channelId }], next: null
      })
      expect(searchGroups.mock.calls.map(([, query, after]) => [after, query])).toEqual([
        [undefined, search.groupQuery], ['group-page', search.groupQuery]
      ])
      const settings = { source, enabled: true, retention: 'full' as const }
      const stale = await call('context.source', { ...settings, retention: 'metadata' })
      const original = await rpc.call('context.source', settings)
      const background = await call('context.source', { ...settings, expectedRevision: original.revision, continuous: true })
      expect(background.continuous).toBe(true)
      expect(await call('context.sources', {})).toEqual({ sources: [background], next: null })
      await expect(call('context.source', { ...settings, expectedRevision: original.revision, continuous: false }))
        .rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
      const latest = await call('context.source', { ...settings, expectedRevision: background.revision, continuous: false })
      expect(latest.continuous).toBeFalsy()
      expect(await call('context.sources', {})).toEqual({ sources: [latest], next: null })
      await expect(call('context.collect', { source, expectedRevision: stale.revision }))
        .rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
      expect(collect).not.toHaveBeenCalled()
      expect(await call('context.collect', { source, expectedRevision: latest.revision }))
        .toMatchObject({ ...settings, issue: null })
      const archive = await call('context.history', { source })
      expect(archive).toMatchObject({ source, events: [{ text: 'private' }], next: null })
      const sequence = archive.events[0]!.sequence
      const item = await call('context.item', { source, sequence })
      expect(item.event).toMatchObject({ id: 'signal', text: 'private' })
      const expectedPolicy = { enabled: true, retention: 'full' as const }
      const paused = { source, enabled: false, retention: 'metadata' as const }
      expect(await call('context.source', { ...paused, expectedPolicy })).toMatchObject(paused)
      await expect(call('context.source', { ...settings, expectedPolicy })).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
      expect(await call('context.sources', {})).toMatchObject({ sources: [paused] })
      expect(await call('context.item', { source, sequence })).toEqual(item)
      expect(await call('context.ls', { target })).toEqual({ subscriptions: [], next: null })
      expect(collect).toHaveBeenCalledOnce()
      const grant = { ...ref, userId: 'local' as const, target, source }
      const subscription = await call('context.subscribe', grant)
      expect(subscription).toMatchObject({ ...grant, active: true, pending: false, collectedAt: null })
      await expect(call('context.read', { ...ref, sequence })).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
      const rules = () => api.automation.call('automation.hooks', { target })
      const context = {receiving:true,archive:false,retention:'metadata',read:'full'}
      const pause = {...ref,target,receiving:false,expectedRevision:0}
      expect(await call('context.delivery',pause)).toMatchObject({receiving:false,active:true,deliveryRevision:1})
      expect(route).toHaveBeenCalledWith('local','context.delivery',pause,{transport:'unix'})
      expect(await call('context.sharing',{source})).toMatchObject({items:[{
        subscription:{...grant,receiving:false},personal:paused,hook:{context:{...context,receiving:false}}
      }],next:null})
      expect((await rules()).hooks[0]?.context).toEqual({...context,receiving:false})
      expect(collect).toHaveBeenCalledOnce()
      await expect(call('context.delivery',{...pause,receiving:true})).rejects.toMatchObject({code:'INVALID_CONTROL_REQUEST'})
      await call('context.delivery',{...pause,receiving:true,expectedRevision:1})
      expect(await rules()).toEqual({ hooks: [{ ...ref, source, enabled: false,context }], next: null })
      const change = { target, ...ref, enabled: true }
      expect(await api.automation.call('automation.hook', change)).toEqual({ ...ref, source, enabled: true,context })
      expect(route).toHaveBeenCalledWith('local', 'automation.hook', change, { transport: 'unix' })
      expect(await rules()).toEqual({ hooks: [{ ...ref, source, enabled: true,context }], next: null })
      expect(await call('context.sync', ref)).toMatchObject({ ...grant, pending: true, issue: null })
      expect(collect).toHaveBeenCalledTimes(2)
      expect(collect.mock.calls[0]![0]).toEqual(source)
      const page = await call('context.events', ref)
      expect(page).toMatchObject({ events: [{ text: 'private' }], next: null })
      const origin = { ...ref, sequence: page.events[0]!.sequence }
      expect(await call('context.read', origin)).toEqual({ ...item, ...origin })
      expect(await rpc.call('context.ls', { target })).toMatchObject({ subscriptions: [{ ...grant, pending: true, reviewed: 0 }] })
      expect(await api.automation.call('automation.history', { target, from: 0, to: Date.now() })).toEqual({
        events: [], buckets: [], next: null
      })
      const destination = { ...grant, subscriptionId: 'other-chat', source: { ...source, channelId: 'other' } }
      await call('context.subscribe', destination)
      const operation = { subscriptionId: destination.subscriptionId, operationId: 'exact-operation' }
      const disclosure = { ...operation, source: destination.source, text: item.event.text, origin }
      expect(await call('context.disclose', disclosure)).toEqual({ ...disclosure, status: 'disclosed', messageId: null })
      expect(await call('context.approve', disclosure)).toEqual({ ...disclosure, status: 'approved', messageId: null })
      await expect(bridge.invoke('userContext:call', 'context.send', operation)).resolves.toMatchObject({
        ok: false, error: { code: 'INVALID_CONTROL_REQUEST' }
      })
      expect(await call('context.inspect', operation)).toEqual({ ...disclosure, status: 'approved', messageId: null })
      expect(await call('context.revoke', ref)).toMatchObject({ ...grant, active: false })
      expect(await call('context.inspect', operation)).toEqual({ ...disclosure, status: 'revoked', messageId: null })
      await call('context.revoke', { subscriptionId: destination.subscriptionId })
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
      ['context.sharing', {userId:'someone-else'}], ['context.delivery',{...ref,receiving:true}],
      ['context.approve', { ...approval, send: true }], ['context.send', operation], ['context.inspect', { ...operation, hostId: 'remote' }],
      ['context.profile', ref], ['context.connectors', { token: 'unsolicited' }], ['context.collect', { source: { ...approval.source, token: 'unsolicited' } }],
      ['context.disclose', approval], ['context.events', { ...ref, agent: true }], ['context.read', { ...ref, sequence: 0 }],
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
