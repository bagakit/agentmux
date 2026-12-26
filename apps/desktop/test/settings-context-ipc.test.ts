// @vitest-environment happy-dom
import { bridge, owningBridge } from './helpers/first-execution-ipc-bridge'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import type { AutomationHookExecution, AutomationHookReceipt, ContextSignal, UserContextChannel } from '@agentmux/core'
import type { ContextObservations, ContextPoll } from './helpers/settings-context-host'
import { AgentMuxControlServer } from '../../../packages/core/src/public-rpc-server'
import { connectAgentMuxRpc } from '../../../packages/core/src/public-rpc-client'
import { AgentMuxRpcDispatcher, rpcFailure, rpcRecord } from '../../../packages/core/src/public-rpc-wire'
import { contextScopeId } from '@agentmux/core/mote-preferences'
import { liveIntervalMs } from '../../host/src/automation-rules'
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
  const searchDirect = vi.fn<NonNullable<UserContextChannel['searchDirect']>>(async (accountId, query, current) => {
    await current()
    expect(accountId).toBe(source.accountId)
    expect(query).toBe('Alex')
    return { conversations: [{ channelId: 'dm_123', name: 'Alex' }], refine: true }
  })
  const searchGroups = vi.fn<NonNullable<UserContextChannel['searchGroups']>>(async (accountId, query, after, current) => {
    await current()
    expect(accountId).toBe(source.accountId)
    expect(query).toBe('Project 123')
    return after ? { conversations: [{ channelId: source.channelId }], next: null } : { conversations: [], next: 'group-page' }
  })
  const collect = vi.fn<UserContextChannel['collect']>(async (_source, _cursor, current) => {
    await current()
    return { cursor: 'next', more: false, events: [{ id: 'signal', senderId: 'sender', kind: 'text', at: 1, text: 'private', resources:['asset'] }] }
  })
  const send = vi.fn(async () => { throw new Error('No external action in Settings') })
  const agentAudience = vi.fn(async () => undefined)
  const host = createHostContext({ path: join(bridge.directory, 'user-context.sqlite'),
    configurationPath: join(bridge.directory, 'configuration.json'), agentAudience,
    channels: [{ adapterId: source.adapterId, capabilities: ['account', 'discover', 'search-groups', 'search-direct', 'history'], account, discover, searchGroups, searchDirect, collect, send,
      messageParts: () => [{kind:'text',text:'private'}, {kind:'file',name:'attachment.txt',resourceId:'asset'}],
      resource: async (original,event,key,current) => {
        await current()
        expect(original).toEqual(source)
        expect(event.id).toBe('signal')
        expect(key).toBe('asset')
        return Buffer.from('attachment')
      }
    }],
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
        adapterId: source.adapterId, identity: 'human', capabilities: ['account', 'discover', 'search-groups', 'search-direct', 'history', 'send']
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
      const direct = { ...verified, directQuery: 'Alex' }
      expect(await call('context.discover', direct)).toEqual({
        ...verified, conversations: [{ channelId: 'dm_123', name: 'Alex' }], next: null, refine: true
      })
      // @ts-expect-error A group or directory cursor must also be rejected at the untyped IPC boundary.
      await expect(call('context.discover', { ...direct, after: first.next! })).rejects.toThrow()
      expect(searchDirect).toHaveBeenCalledOnce()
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
      const matches = await call('context.search',{sources:'all',text:'attachment',media:'file'})
      expect(matches.items).toMatchObject([{ref:{source,sequence},field:'body',mediaCount:1}])
      expect(collect).toHaveBeenCalledOnce()
      await expect(call('context.events',{...ref,withContext:true})).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
      expect(await call('context.sources', { previews: true })).toMatchObject({ sources: [
        { source, latest: { sequence, text: 'private' } }
      ] })
      expect(await call('context.history', { source, recent: true })).toMatchObject({ events: [{ sequence, text: 'private' }] })
      const item = await call('context.item', { source, sequence })
      expect(item.parts?.at(-1)).toEqual({kind:'file',name:'attachment.txt',resourceId:'asset'})
      expect((await call('context.history',{source,recent:true,bodies:true})).events[0]?.parts).toEqual(item.parts)
      const file = {source,sequence,resourceId:'asset'}
      expect(await call('context.resource',file)).toEqual({...file,mimeType:'application/octet-stream',base64:'YXR0YWNobWVudA=='})
      expect(item.event).toMatchObject({ id: 'signal', text: 'private' })
      const versions = { source, sequence, limit: 2 }
      expect(await call('context.versions', versions)).toMatchObject({ source, sequence, versions: [{ sequence }], next: null })
      const expectedPolicy = { enabled: true, retention: 'full' as const }
      const paused = { source, enabled: false, retention: 'metadata' as const }
      expect(await call('context.source', { ...paused, expectedPolicy })).toMatchObject(paused)
      await expect(call('context.source', { ...settings, expectedPolicy })).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
      expect(await call('context.sources', {})).toMatchObject({ sources: [paused] })
      expect(await call('context.item', { source, sequence })).toEqual(item)
      await expect(call('context.versions', versions)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
      await expect(call('context.resource',file)).rejects.toMatchObject({code:'CONTROL_PERMISSION_DENIED'})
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
      expect(await call('context.read', origin)).toEqual({ source: item.source, event: item.event, ...origin })
      expect(await rpc.call('context.ls', { target })).toMatchObject({ subscriptions: [{ ...grant, pending: true, reviewed: 0 }] })
      expect(await api.automation.call('automation.history', { target, from: 0, to: Date.now() })).toEqual({
        events: [], buckets: [], next: null
      })
      const destination = { ...grant, subscriptionId: 'other-chat', source: { ...source, channelId: 'other' } }
      await call('context.subscribe', destination)
      const operation = { subscriptionId: destination.subscriptionId, operationId: 'exact-operation' }
      const disclosure = { ...operation, source: destination.source, text: item.event.text, origin }
      await call('context.delivery', { ...pause, expectedRevision: 2 })
      await expect(call('context.disclose', disclosure)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
      expect(await call('context.read', origin)).toEqual({ source: item.source, event: item.event, ...origin })
      await call('context.delivery', { ...pause, receiving: true, expectedRevision: 3 })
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

async function withSettingsHost<Result>(desktop: Awaited<ReturnType<typeof owningBridge>>, start: number,
  exercise: (poll: (input: ContextPoll) => Promise<ContextObservations>) => Promise<Result>) {
  const directory = bridge.directory
  const hostTests = join(import.meta.dirname, '../../host/test')
  const child = fork(join(import.meta.dirname, 'helpers/settings-context-host.ts'), [directory, String(start)], {
    cwd: directory, stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    execArgv: ['--experimental-transform-types', '--import', join(hostTests, 'mobile-web-node-loader.mjs')],
    env: {
      HOME: directory, TMPDIR: directory, AGENTMUX_RUNTIME_DIRECTORY: join(directory, 'runtime'),
      AGENTMUX_STATE_DIRECTORY: join(directory, 'state'),
      NODE_OPTIONS: '--import=' + pathToFileURL(join(hostTests, 'host-lifecycle-recovery-node-loader.mjs')).href,
      HOST_LIFECYCLE_LISTENER_ENTRY: join(import.meta.dirname, '../../../packages/core/src/control-endpoint-listener-worker.ts')
    }
  })
  let stderr = ''
  child.stderr!.on('data', bytes => { stderr += String(bytes) })
  const exited = once(child, 'exit')
  async function receive(input?: ContextPoll): Promise<ContextObservations> {
    const reply = once(child, 'message', { signal: AbortSignal.timeout(15_000) })
    if (input) child.send(input)
    const [facts] = await Promise.race([reply, exited.then(([code, signal]) => {
      throw new Error(`Settings Host exited early (${code ?? signal}). ${stderr}`)
    })])
    expect(facts.pid).toBe(child.pid)
    expect(facts.pid).not.toBe(process.pid)
    expect(facts.sends).toBe(0)
    return facts
  }
  try {
    await receive()
    const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: join(directory, 'rpc') } })
    try {
      Object.assign(desktop.client, { forwardRpc: rpc.call.bind(rpc) })
      return await exercise(receive)
    } finally { await rpc.dispose() }
  } finally {
    if (child.connected) child.disconnect()
    const deadline = setTimeout(() => child.kill('SIGTERM'), 5000)
    try { expect(await exited, stderr).toEqual([0, null]) }
    finally { clearTimeout(deadline) }
  }
}

it('recovers one submitted group hook across Settings Host restarts and cancels pending work on pause and revoke', async ({ onTestFinished }) => {
  const home = await mkdtemp(join(tmpdir(), 'settings-home-'))
  onTestFinished(() => rm(home, { recursive: true, force: true }))
  vi.stubEnv('HOME', home)
  const desktop = await owningBridge()
  try {
    vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', false)
    const route = vi.spyOn(desktop.runtime, 'callOriginalCore')
    const { api } = await import('../src/renderer/src/lib/api')
    const { call } = api.userContext
    const target = { spaceId: 'space', zoneId: 'home', expectedResource: {
      hostId: 'local', workspaceId: '__scratch__', workspacePath: join(bridge.directory, 'scratch')
    } }
    const source = { adapterId: 'fixture', accountId: 'original-account', channelId: 'group-chat' }
    const ref = { subscriptionId: 'original-grant' }, selection = { ...ref, target }
    const grant = { ...selection, source, userId: 'local', receiving: false, expectedRetention: 'metadata', scope: { read: 'metadata' } } as const
    const rule = { event: 'group', thread: 'reuse', prompt: 'Review the group count', debounceMs: 0, maxWaitMs: 1000, revision: 0 } as const
    const delivery = (receiving: boolean, expectedRevision: number) => call('context.delivery', { ...selection, receiving, expectedRevision })
    const sharing = async () => (await call('context.sharing', { source })).items
    const hooks = async () => (await api.automation.call('automation.hooks', selection)).hooks
    const historyQuery = { ...selection, from: 0, to: Number.MAX_SAFE_INTEGER }
    const history = async () => (await api.automation.call('automation.history', historyQuery)).events
    let now = Date.now()
    const nextCheck = () => now += liveIntervalMs + 1
    const message = (id: string): ContextSignal => ({ id, kind: 'text', at: now + 1, senderId: 'peer', text: 'private', automationEvent: 'group' })
    const original = message('first')
    const receipt = ({ id, submissionId, scheduleId, at }: AutomationHookReceipt, status: AutomationHookExecution['status']) => ({
      ...ref, id, submissionId, scheduleId, at, execution: { event: 'group', count: 1, status }
    })

    const { submitted, unconfirmed } = await withSettingsHost(desktop, now, async poll => {
      await call('context.source', { source, enabled: true, retention: 'metadata', createOnly: true })
      expect(await call('context.subscribe', grant)).toMatchObject({ ...selection, source, active: true, receiving: false, deliveryRevision: 0 })
      expect(await delivery(true, 0)).toMatchObject({ ...ref, receiving: true, deliveryRevision: 1 })
      expect(await api.automation.call('automation.hook', { ...selection, enabled: true, rule })).toMatchObject({
        ...ref, source, rules: [{ ...rule, enabled: true, revision: 1 }]
      })
      expect(await poll({ now: nextCheck(), message: original })).toMatchObject({ collections: [{ source, cursor: null }], dispatches: [] })
      const { dispatches } = await poll({ now })
      expect(dispatches).toHaveLength(1)
      const submitted = dispatches[0]!
      const events = await history()
      expect(events).toMatchObject([{ ...ref, scheduleId: submitted.scheduleId, at: submitted.occurrenceAt, submissionId: submitted.operationId,
        execution: { status: 'unknown', event: 'group', count: 1, threadId: submitted.threadId, agentSessionId: submitted.agentSessionId } }])
      const recent = await call('context.history', { source, recent: true })
      expect(recent.events).toMatchObject([{ retained: 'metadata', text: '', hooks: [
        { ...ref, receiptId: events[0]!.id, at: events[0]!.at, event: 'group', status: 'unknown' }
      ] }])
      return { submitted, unconfirmed: events[0]! }
    })

    const unknown = receipt(unconfirmed, 'unknown'), accepted = receipt(unconfirmed, 'accepted')
    await withSettingsHost(desktop, now, async poll => {
      expect(await sharing()).toMatchObject([{ subscription: { ...selection, source, receiving: true, deliveryRevision: 1 },
        hook: { rules: [{ ...rule, revision: 1, enabled: true }] }, latest: unknown }])
      const { scheduleId, occurrenceAt, threadId, agentSessionId } = submitted
      expect(await poll({ now: nextCheck(), message: original })).toMatchObject({
        collections: [{ source, cursor: '1' }], inspections: [{ scheduleId, occurrenceAt, threadId, agentSessionId }], dispatches: []
      })
      expect((await poll({ now })).dispatches).toEqual([])
      expect(await history()).toMatchObject([unknown])
      expect((await poll({ now: nextCheck(), accepted: submitted })).dispatches).toEqual([])
      expect(await history()).toMatchObject([accepted])
      expect((await call('context.history', { source, recent: true })).events[0]?.hooks)
        .toMatchObject([{ ...ref, receiptId: accepted.id, status: 'accepted' }])
      expect(await sharing()).toMatchObject([{ latest: accepted }])
    })

    const paused = await withSettingsHost(desktop, now, async poll => {
      expect(await sharing()).toMatchObject([{ latest: accepted }])
      expect((await api.automation.call('automation.history', { ...historyQuery, subscriptionId: 'another-grant' })).events).toEqual([])
      expect(await poll({ now: nextCheck(), message: original })).toMatchObject({ collections: [{ source }], dispatches: [] })
      expect(await poll({ now })).toMatchObject({ inspections: [], dispatches: [] })
      expect(await history()).toMatchObject([accepted])
      const pending = message('before-pause')
      expect((await poll({ now: nextCheck(), message: pending })).dispatches).toEqual([])
      const events = await history()
      expect(events).toMatchObject([{ execution: { status: 'pending' } }, accepted])
      expect(await delivery(false, 1)).toMatchObject({ ...ref, active: true, receiving: false, deliveryRevision: 2 })
      return receipt(events[0]!, 'cancelled')
    })

    const revoked = await withSettingsHost(desktop, now, async poll => {
      expect(await call('context.ls', selection)).toMatchObject({ subscriptions: [{ ...selection, source, active: true, receiving: false, deliveryRevision: 2 }] })
      expect(await hooks()).toMatchObject([{ ...ref, source, context: { receiving: false }, rules: [{ event: 'group', enabled: true }] }])
      await expect(call('context.sync', ref)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
      const blocked = message('while-paused')
      expect(await poll({ now: nextCheck(), message: blocked })).toMatchObject({ collections: [], dispatches: [] })
      expect(await history()).toMatchObject([paused, accepted])
      expect(await delivery(true, 2)).toMatchObject({ ...ref, receiving: true, deliveryRevision: 3 })
      const pending = message('before-revoke')
      expect(await poll({ now: nextCheck(), message: pending })).toMatchObject({ collections: [{ source }], dispatches: [] })
      const events = await history()
      expect(events).toMatchObject([{ execution: { status: 'pending' } }, paused, accepted])
      expect(await call('context.revoke', ref)).toMatchObject({ ...ref, active: false })
      return receipt(events[0]!, 'cancelled')
    })

    await withSettingsHost(desktop, now, async poll => {
      expect(await sharing()).toEqual([])
      expect(await hooks()).toEqual([])
      expect((await call('context.ls', selection)).subscriptions).toEqual([])
      await expect(delivery(true, 3)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
      const blocked = message('after-revoke')
      expect(await poll({ now: nextCheck(), message: blocked })).toMatchObject({ collections: [], dispatches: [] })
      expect(await history()).toMatchObject([revoked, paused, accepted])
    })
    expect(bridge.invoke).toHaveBeenCalledWith('userContext:call', 'context.subscribe', grant)
    expect(bridge.invoke).toHaveBeenCalledWith('automation:call', 'automation.hook', { ...selection, enabled: true, rule })
    expect(route).toHaveBeenCalledWith('local', 'context.delivery', { ...selection, receiving: false, expectedRevision: 1 }, { transport: 'unix' })
    expect(route).toHaveBeenCalledWith('local', 'automation.history', historyQuery, { transport: 'unix' })
  } finally { await desktop.dispose() }
}, 60000)

it('round trips only private source setup through the original settings document without any Host calls', async () => {
  const desktop = await owningBridge()
  vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', false)
  try {
    const route = vi.spyOn(desktop.runtime, 'callOriginalCore')
    const { api } = await import('../src/renderer/src/lib/api')
    const record = { revision: 'original', draft: { selected: [], adding: {
      adapterId: 'slack', accountId: 'TTEST:UTEST', fromFile: true, manual: 'CDRAFT',
      chats: [{ channelId: 'CNEAR', name: 'Design' }], policy: { continuous: true, enabled: true, retention: 'metadata' as const }
    } } }
    const { sender } = desktop
    for (const name of ['ui:readSourceSetupDraft', 'ui:writeSourceSetupDraft']) {
      expect(() => bridge.handlers.get(name)!({ sender, senderFrame: {} }, null, record)).toThrow('Untrusted application')
    }
    expect(await api.ui.readSourceSetupDraft()).toBeNull()
    expect(await api.ui.writeSourceSetupDraft(null, record)).toBe('original')
    expect(await api.ui.readSourceSetupDraft()).toEqual(record)
    await expect(api.ui.writeSourceSetupDraft(null, null)).rejects.toThrow('changed')
    for (const extra of [{ token: 'private' }, { verified: true }, { request: 'grant' }]) {
      const next = { revision: 'new', draft: { ...record.draft, adding: { ...record.draft.adding, ...extra } } }
      await expect(api.ui.writeSourceSetupDraft('original', next)).rejects.toThrow('could not be verified')
    }
    expect(await desktop.workbenchUserState.readSourceSetupDraft()).toEqual(record)
    expect(await api.ui.writeSourceSetupDraft('original', null)).toBeNull()
    expect(await api.ui.readSourceSetupDraft()).toBeNull()
    expect(route).not.toHaveBeenCalled()
  } finally { await desktop.dispose() }
}, 30_000)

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

it('shares one local Context reader per document, reconnects and releases it across navigation', async () => {
  const desktop = await owningBridge()
  const source = { adapterId: 'fixture', accountId: 'original', channelId: 'shared' }
  const socketPath = join(bridge.directory, 'updates.sock')
  const owner = new ContextMux({ path: join(bridge.directory, 'updates.sqlite'), profile: vi.fn(),
    authorize: vi.fn(async () => { throw Error('Personal source does not require a Mote') }),
    channels: [{ adapterId: source.adapterId, capabilities: ['account', 'history'], account: async () => source.accountId,
      collect: async () => { throw Error('Observation cannot collect messages') } }] })
  let server = new AgentMuxControlServer({ socketPath, userContext: owner })
  const endpoint = { transport: 'unix', path: socketPath } as const
  const ui = await connectAgentMuxRpc({ endpoint })
  const peer = await connectAgentMuxRpc({ endpoint })
  const releases: Array<() => void> = []
  try {
    await server.start()
    Object.assign(desktop.client, { forwardRpc: ui.call.bind(ui), subscribeRpc: ui.subscribe.bind(ui) })
    const watches = vi.spyOn(desktop.runtime, 'subscribeOriginalCore')
    vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', false)
    const { api } = await import('../src/renderer/src/lib/api')
    for (const method of ['userContext:watch', 'userContext:cancel']) {
      expect(() => bridge.handlers.get(method)!({ sender: desktop.sender, senderFrame: {} }, 'foreign')).toThrow('Untrusted application')
    }
    await expect(bridge.invoke('userContext:call', 'context.watch', {})).resolves.toMatchObject({ ok: false })
    expect(watches).not.toHaveBeenCalled()
    const { observeContext } = await import('../src/renderer/src/lib/context-observation')
    const first = vi.fn(), second = vi.fn(), status = vi.fn()
    const stop = observeContext(first)
    releases.push(stop, observeContext(second))
    await vi.waitFor(() => expect(first.mock.calls).toEqual([[]]))
    expect(second.mock.calls).toEqual([[]])
    expect(watches).toHaveBeenCalledOnce()
    expect(watches.mock.calls[0]?.slice(0, 3)).toEqual(['local', 'context.watch', { review: true }])
    const signal = watches.mock.calls[0]![4].signal!
    desktop.sender.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true })
    desktop.sender.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false })
    expect(signal.aborted).toBe(false)
    const entry = await peer.call('context.source', { source, enabled: true, retention: 'metadata' })
    const change = { kind: 'source', source }
    await vi.waitFor(() => expect(first.mock.calls).toEqual([[], [change]]))
    expect(second.mock.calls).toEqual(first.mock.calls)
    stop()
    expect(signal.aborted).toBe(false)
    desktop.sender.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    expect(signal.aborted).toBe(true)
    releases.pop()!()
    await Promise.resolve()
    const close = api.userContext.onChange(second, status)
    releases.push(close)
    await vi.waitFor(() => expect(status.mock.calls).toEqual([['ready']]))
    await server.stop()
    await vi.waitFor(() => expect(status.mock.calls).toEqual([['ready'], ['unavailable']]))
    server = new AgentMuxControlServer({ socketPath, userContext: owner })
    await server.start()
    expect(await api.userContext.call('context.sources', { source })).toMatchObject({ sources: [entry] })
    await vi.waitFor(() => expect(status.mock.calls).toEqual([['ready'], ['unavailable'], ['ready']]), { timeout: 5000 })
    await peer.call('context.source', { source, enabled: false, retention: 'metadata', expectedRevision: entry.revision })
    await vi.waitFor(() => expect(second.mock.calls).toEqual([[], [change], [change]]))
    expect(first.mock.calls).toEqual([[], [change]])
    const active = watches.mock.calls.at(-1)![4].signal!
    expect(active.aborted).toBe(false)
    close()
    expect(active.aborted).toBe(true)
  } finally {
    for (const release of releases) release()
    await Promise.all([ui.dispose(), peer.dispose()])
    await server.stop()
    owner.close()
    await desktop.dispose()
  }
}, 30_000)

it('reopens once on a legacy parameter refusal and keeps that reader live until cancellation', async () => {
  const desktop = await owningBridge()
  const source = { adapterId: 'fixture', accountId: 'person', channelId: 'room' }
  const target = { spaceId: 'space', zoneId: 'home', expectedResource: {
    hostId: 'local', workspaceId: '__scratch__', workspacePath: join(bridge.directory, 'scratch')
  } }
  const owner = new ContextMux({ path: join(bridge.directory, 'legacy.sqlite'), profile: vi.fn(), authorize: async () => 'mote',
    channels: [{ adapterId: source.adapterId, capabilities: ['history'], account: async () => source.accountId,
      collect: async () => ({ cursor: 'page', more: false, events: [{ id: 'one', senderId: 'member', at: 1, kind: 'text', text: 'private' }] }) }] })
  const server = new AgentMuxControlServer({ socketPath: join(bridge.directory, 'legacy.sock'), userContext: owner })
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: server.path } })
  let stop: (() => void) | undefined
  try {
    await server.start()
    Object.assign(desktop.client, { subscribeRpc: rpc.subscribe.bind(rpc) })
    const offers: unknown[] = []
    const receive = AgentMuxRpcDispatcher.prototype.receive
    let refusal: string | undefined
    vi.spyOn(AgentMuxRpcDispatcher.prototype, 'receive').mockImplementation(async function (this: AgentMuxRpcDispatcher, frame, channel) {
      const request = frame as { id: string; method: string; params: unknown }
      if (request.method === 'context.watch') {
        offers.push(request.params)
        if (refusal) return rpcFailure(request.id, Object.assign(new Error('Reader refused'), { code: refusal }))
        // The old dispatcher only accepts an empty object. Send its real
        // invalid-parameters reply over Unix, before opening any reader.
        try { rpcRecord(request.params, []) } catch (error) { return rpcFailure(request.id, error) }
      }
      return receive.call(this, frame, channel)
    })
    for (const code of ['CONTROL_PERMISSION_DENIED', 'CONTROL_UNAVAILABLE', 'INVALID_CONTROL_REQUEST']) {
      refusal = code
      await expect(bridge.invoke('userContext:watch', 'refused')).resolves.toMatchObject({ ok: false, error: { code } })
      expect(offers.splice(0)).toEqual(code === 'INVALID_CONTROL_REQUEST' ? [{ review: true }, {}] : [{ review: true }])
    }
    refusal = undefined
    const change = vi.fn(), status = vi.fn()
    stop = bridge.api!.userContext.onChange(change, status)
    await vi.waitFor(() => expect(status.mock.calls).toEqual([['ready']]))
    const ref = { subscriptionId: 'legacy-grant' }
    await rpc.call('context.subscribe', { ...ref, source, target, userId: 'local' })
    await rpc.call('context.sync', ref)
    await rpc.call('context.review', { ...ref, sequence: 1 })
    const grant = { kind: 'subscription', ...ref, source, scopeId: contextScopeId(target) }
    await vi.waitFor(() => expect(change.mock.calls).toEqual([[grant], [{ kind: 'collection', source }], [grant]]))
    expect(status.mock.calls).toEqual([['ready']])
    expect(offers).toEqual([{ review: true }, {}])
  } finally {
    stop?.()
    await rpc.dispose()
    await server.stop()
    owner.close()
    await desktop.dispose()
  }
}, 30_000)
