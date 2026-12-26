import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { AgentMuxRpcService } from '../src/public-rpc-service.js'
import { parseAgentMuxCliInvocation } from '../src/agentmux-cli-commands.js'
import { contextCaller } from '../src/context/access.js'
import { agentMuxCommandHelp } from '../src/agentmux-cli-help.js'
import { agentMuxModuleSkill } from '../src/agentmux-cli-module-skills.js'
import { ObjectCliProbe, objectCliEnvironment } from './helpers/object-cli-rpc.js'
import { runSourceObjectCli } from './helpers/source-object-cli.js'
import { rpcOwnerFixture } from './helpers/public-rpc-owner.js'

const local = { transport: 'unix', principal: { kind: 'user', id: 'local-user:' + (process.getuid?.() ?? 'current') } } as const
const denied = { code: 'CONTROL_PERMISSION_DENIED' }
const sources = { method: 'context.sources' } as const
const agentDenial = { ...sources, caller: 'agent', required: 'local-user', decision: 'denied', next: 'use-original-local-user' }

it('explains denials to a real authenticated CLI without touching the private archive', async () => {
  const owner = await rpcOwnerFixture()
  onTestFinished(owner.close)
  const call = vi.fn().mockRejectedValue(Error('Unexpected lookup'))
  const server = new AgentMuxControlServer({ socketPath: join(owner.root, 'access.sock'), coreClients: owner.coreClients, userContext: { call } })
  await server.start()
  onTestFinished(() => server.stop())
  const endpoint = { transport: 'unix', path: server.path } as const
  const agent = await connectAgentMuxRpc({ endpoint, credentials: owner.credentials })
  onTestFinished(() => agent.dispose())
  const env = objectCliEnvironment(owner.root, { HOME: owner.root, TMPDIR: owner.root,
    AGENTMUX_AGENT_SESSION_ID: owner.credentials.agentSessionId, AGENTMUX_AGENT_CAPABILITY: owner.capability,
    NODE_OPTIONS: '--experimental-transform-types --no-warnings' })
  const loader = new URL('../../../apps/host/test/helpers/continuous-progress-source-loader.mjs', import.meta.url)
  const reply = await runSourceObjectCli(['--endpoint', 'unix:' + server.path, 'context', 'access', '--method', sources.method], env, '', 30_000, loader)
  expect(reply.code, reply.stderr + reply.stdout).toBe(0)
  expect(JSON.parse(reply.stdout)).toMatchObject({ ok: true, operation: 'context.access', result: agentDenial })
  expect(reply.stdout + reply.stderr).not.toContain(owner.capability)
  await expect(agent.call('context.sources', {})).rejects.toMatchObject({ ...denied, message: expect.stringContaining('context access --method context.sources') })
  await expect(agent.call('context.resolve-link', { url: 'amux://context/human/chat/123456789ABC' })).rejects.toMatchObject({
    ...denied, message: expect.stringContaining('original local user')
  })
  for (const method of ['context.resolve-link', 'context.subscribe', 'context.watch', 'context.approve'] as const)
    expect(await agent.call('context.access', { method })).toEqual({ ...agentDenial, method })
  for (const method of ['context.read', 'context.ls', 'context.scan', 'context.commit-scan', 'context.send'] as const)
    expect(await agent.call('context.access', { method })).toMatchObject({ caller: 'agent', decision: 'unverified', next: 'check-private-main-and-grant' })
  await expect(server.callRpc('context.access', sources, { ...local, caller: { ...owner.credentials, capability: 'invalid' } }))
    .rejects.toMatchObject({ code: 'AGENT_CAPABILITY_INVALID' })
  for (const transport of ['http', 'relay'] as const) {
    const context = { ...local, transport, caller: owner.credentials }
    await expect(server.callRpc('context.access', sources, context)).rejects.toMatchObject(denied)
    await expect(server.callRpc('context.read', { subscriptionId: 'x', sequence: 1 }, context)).rejects.toMatchObject(denied)
  }
  expect(call).not.toHaveBeenCalled()
  call.mockResolvedValueOnce({ sources: [], next: null })
  const user = await connectAgentMuxRpc({ endpoint })
  onTestFinished(() => user.dispose())
  await expect(user.call('context.sources', {})).resolves.toEqual({ sources: [], next: null })
  expect(call).toHaveBeenCalledOnce()
}, 60_000)

it('distinguishes the owner and enriched reads without requiring a configured Context Host', async () => {
  const rpc = new AgentMuxRpcService({})
  await expect(rpc.call('context.access', sources, local)).resolves.toEqual({
    ...sources, caller: 'local-user', required: 'local-user', decision: 'eligible', next: 'check-operation'
  })
  const events = { method: 'context.events' } as const
  await expect(rpc.call('context.access', events, local)).resolves.toMatchObject({ required: 'local-user-or-private-main', decision: 'eligible' })
  for (const input of [{ ...events, withContext: true }, { method: 'context.resolve' }, { method: 'context.scan' }] as const) {
    await expect(rpc.call('context.access', input, local)).resolves.toEqual({ ...input, caller: 'local-user',
      required: 'private-main', decision: 'denied', next: 'use-current-private-main' })
  }
  await expect(rpc.call('context.sources', {}, local)).rejects.toMatchObject({ code: 'CONTROL_UNAVAILABLE' })
  for (const context of [{}, { ...local, transport: 'http' }, { ...local, transport: 'relay' },
    { ...local, principal: { kind: 'device', id: local.principal.id } }, { ...local, principal: { kind: 'user', id: 'other' } }] as const) {
    await expect(rpc.call('context.access', sources, context)).rejects.toMatchObject(denied)
    await expect(rpc.call('context.sources', {}, context)).rejects.toMatchObject(denied)
  }
})

it('keeps delegated requests and foreign Agent owners outside the local Context boundary', () => {
  const delegation = { ...local, routeDelegation: {} }
  expect(() => contextCaller(delegation, { hostId: 'local' })).toThrow(expect.objectContaining(denied))
  expect(() => contextCaller(delegation, undefined)).toThrow(expect.objectContaining(denied))
  expect(() => contextCaller(local, { hostId: 'remote' })).toThrow(expect.objectContaining(denied))
})

it('rejects authority claims, object probes and mismatched or overbroad wire receipts', async () => {
  const service = new AgentMuxRpcService({})
  for (const input of [{}, { method: 'context.access' }, { method: 'schedule.list' }, { method: 'context.events', withContext: false },
    ...[{ withContext: true }, { url: 'private' }, { source: {} }, { subscriptionId: 'x' }, { caller: 'local-user' },
      { target: {} }, { operationId: 'x' }].map(extra => ({ ...sources, ...extra }))])
    await expect(service.call('context.access', input as never, local)).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })

  let result: unknown = agentDenial
  const probe = new ObjectCliProbe(() => result)
  await probe.start()
  onTestFinished(() => probe.stop())
  const client = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: probe.socketPath } })
  onTestFinished(() => client.dispose())
  for (const change of [{ method: 'context.resolve-link' }, { withContext: true }, { decision: 'eligible' }, { required: 'private-main' },
    { next: 'check-operation' }, { caller: 'device' }, { accountId: 'private' }, { source: {} }]) {
    result = { ...agentDenial, ...change }
    await expect(client.call('context.access', sources)).rejects.toMatchObject({ code: 'CONTROL_PROTOCOL_ERROR' })
  }
})

it('discovers the diagnostic in module help and parses enriched reads separately', async () => {
  const parse = (method: string) => parseAgentMuxCliInvocation(['context', 'access', '--method', method, '--with-context'])
  expect((await parse('context.events')).params).toEqual({ method: 'context.events', withContext: true })
  await expect(parse('context.sources')).rejects.toMatchObject({ code: 'INVALID_CONTROL_REQUEST' })
  expect(agentMuxCommandHelp('context')).toContain('amux context access')
  expect(agentMuxCommandHelp('context.access', 'full')).toContain('--method')
  expect(agentMuxModuleSkill('context')).toContain('amux context access')
})

it('routes a selected message only to a local Agent and never accepts an Agent as the approver', async () => {
  const owner = await rpcOwnerFixture(['123456789XYZ','recipient'])
  onTestFinished(owner.close)
  const call = vi.fn().mockRejectedValue(Error('Unexpected lookup'))
  const server = new AgentMuxControlServer({ socketPath: join(owner.root, 'links.sock'), coreClients: owner.coreClients, userContext: { call } })
  await server.start()
  onTestFinished(() => server.stop())
  const agent = { ...local, caller:owner.credentials }
  const url = 'amux://context/human/chat/123456789ABC/message/123456789DEF'
  const grant = {url,agentSessionId:owner.credentials.agentSessionId,sequence:5,allow:true}
  const receipt = {url,agentSessionId:grant.agentSessionId,sequence:5,allowed:true,expiresAt:100000}
  const selected = {url,sequence:5,kind:'text',at:10,text:'One message',truncated:false,hasParent:true,hasThreadKey:false}
  await expect(server.callRpc('context.share-link', grant, agent)).rejects.toMatchObject(denied)
  await expect(server.callRpc('context.read-link', {url}, local)).rejects.toMatchObject(denied)
  await expect(server.callRpc('context.read-link', {url}, {...agent,transport:'http'})).rejects.toMatchObject(denied)
  await expect(server.callRpc('context.access', {method:'context.read-link'}, agent)).resolves.toMatchObject({
    decision:'unverified',required:'local-agent',next:'check-message-grant'
  })
  expect(call).not.toHaveBeenCalled()
  call.mockResolvedValueOnce(receipt).mockResolvedValueOnce(selected)
  const env = objectCliEnvironment(owner.root, { HOME:owner.root,TMPDIR:owner.root,NODE_OPTIONS:'--experimental-transform-types --no-warnings' })
  const loader = new URL('../../../apps/host/test/helpers/continuous-progress-source-loader.mjs', import.meta.url)
  for (const [action,input,expected] of [['share-link',grant,receipt],['read-link',{url},selected]] as const) {
    const who = action === 'read-link' ? {...env, AGENTMUX_AGENT_SESSION_ID:grant.agentSessionId, AGENTMUX_AGENT_CAPABILITY:owner.capability} : env
    const reply = await runSourceObjectCli(['--endpoint','unix:'+server.path,'context',action,'--input','-'], who, JSON.stringify(input), 30_000, loader)
    expect(reply.code,reply.stderr+reply.stdout).toBe(0)
    expect(JSON.parse(reply.stdout)).toEqual({ok:true,operation:'context.'+action,result:expected})
  }
  expect(call).toHaveBeenCalledTimes(2)
  expect(call.mock.calls[0]![2].agent).toBeUndefined()
  expect(call.mock.calls[1]![2].agent).toMatchObject({hostId:'local',agentSessionId:grant.agentSessionId})
}, 90_000)

it('asks only the local owner to authenticate a link reader, including at delivery', async () => {
  const owner = await rpcOwnerFixture(['123456789XYZ'])
  onTestFinished(owner.close)
  const url = 'amux://context/human/chat/123456789ABC/message/123456789DEF'
  const routes: (string|undefined)[] = []
  const call = vi.fn().mockResolvedValue({url,sequence:3,kind:'text',at:1,text:'example',truncated:false,hasParent:false,hasThreadKey:false})
  const service = new AgentMuxRpcService({ coreClients: host => {
    routes.push(host)
    return owner.coreClients()
  },userContext:{call} })
  onTestFinished(() => service.dispose())
  await service.call('context.read-link',{url},{...local,caller:owner.credentials})
  expect(routes.length).toBeGreaterThanOrEqual(3)
  expect(new Set(routes)).toEqual(new Set(['local']))
  routes.length = 0
  await expect(service.call('context.read-link',{url},{...local,caller:{...owner.credentials,agentSessionId:'23456789WXYZ'}})).rejects.toThrow()
  expect(routes).toEqual(['local'])
  expect(call).toHaveBeenCalledOnce()
})
