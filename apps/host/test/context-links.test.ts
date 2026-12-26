import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import { AgentMuxControlServer, connectAgentMuxRpc, formatAmuxObjectLink, parseAmuxObjectLink, type ContextReplyCheck, type ContextSignal } from '@agentmux/core'
import { rpcOwnerFixture } from '../../../packages/core/test/helpers/public-rpc-owner.js'
import { objectCliEnvironment } from '../../../packages/core/test/helpers/object-cli-rpc.js'
import { runSourceObjectCli } from '../../../packages/core/test/helpers/source-object-cli.js'
import { AgentMuxRpcDispatcher } from '../../../packages/core/src/public-rpc-wire.js'
import { AgentMuxRpcService } from '../../../packages/core/src/public-rpc-service.js'
import { ContextStore } from '../src/context/store.js'
import { fixture, person, source } from './helpers/context-heartbeat.js'

const missing = { code: 'CONTROL_UNAVAILABLE' }
const id = 'external-message-id'
const configure = { source, enabled: true, retention: 'full' as const }
const agentSessionId = 'readAgent111'
const recipient = { ...person, agent:{hostId:'local',agentSessionId} }
const denied = { code:'CONTROL_PERMISSION_DENIED' }
const event: ContextSignal = {id,kind:'text',senderId:'private-author',at:1,text:'private body'}

async function savedLink(original: ContextSignal = event) {
  const sample = fixture()
  const owner = sample.host.owner
  await owner.call('context.source',configure,person)
  sample.collect.mockResolvedValueOnce({cursor:'initial',more:false,events:[original,{ ...event,id:'neighbor',text:'neighbor body' }]})
  await owner.call('context.collect',{source},person)
  const link = await owner.call('context.link',{source,message:{id,sequence:1}},person)
  const grant = {...link,agentSessionId,sequence:1,allow:true}
  return {sample,owner,link,grant}
}

it('grants one exact original to one local session without a subscription, display data or neighbor context', async () => {
  const prefix = 'a'.repeat(16383)
  const {sample,owner,link,grant} = await savedLink({...event,text:prefix+'🦉after',updatedAt:2,edited:true,
    senderName:'Ada',threadId:'group-key',parentId:'parent',mentions:['mentioned'],resources:['photo']})
  const chat = await owner.call('context.link',{source},person)
  const other = await owner.call('context.link',{source,message:{id:'neighbor',sequence:2}},person)
  await expect(owner.call('context.share-link',{...grant,url:chat.url},person)).rejects.toMatchObject({code:'INVALID_CONTROL_REQUEST'})
  await expect(owner.call('context.share-link',{...grant,sequence:2},person)).rejects.toMatchObject(denied)
  await expect(owner.call('context.share-link',grant,recipient)).rejects.toMatchObject(denied)
  await expect(owner.call('context.read-link',link,recipient)).rejects.toMatchObject(denied)
  const before = Date.now()
  const allowed = await owner.call('context.share-link',grant,person)
  expect(allowed).toEqual({...link,agentSessionId,sequence:1,allowed:true,expiresAt:expect.any(Number)})
  expect(allowed.expiresAt).toBeGreaterThanOrEqual(before + 300_000)
  expect(allowed.expiresAt).toBeLessThanOrEqual(Date.now() + 300_000)
  for (const actor of [person,{...person,agent:{hostId:'remote',agentSessionId}},
    {...person,agent:{hostId:'local',agentSessionId:'readAgent112'}}]) {
    await expect(owner.call('context.read-link',link,actor)).rejects.toMatchObject(denied)
  }
  await expect(owner.call('context.read-link',other,recipient)).rejects.toMatchObject(denied)
  expect(await owner.call('context.read-link',link,recipient)).toEqual({...link,sequence:1,at:1,kind:'text',text:prefix,
    truncated:true,hasParent:true,hasThreadKey:true,updatedAt:2})
  expect(await owner.call('context.sharing',{source},person)).toEqual({items:[],next:null})
  expect(sample.collect).toHaveBeenCalledOnce()
  expect(sample.send).not.toHaveBeenCalled()
  sample.reopen()
  await expect(sample.host.owner.call('context.read-link',link,recipient)).rejects.toMatchObject(denied)
  expect(await sample.host.owner.call('context.resolve-link',link,person)).toEqual({source,message:{id,sequence:1}})
})

it('does not open a recipient archive for an unauthorized link read or idempotent removal', async () => {
  const {link,grant} = await savedLink()
  const other = fixture()
  const read = vi.spyOn(ContextStore.prototype,'linkedSignal')
  for (let n=0;n<2;n++) {
    await expect(other.host.owner.call('context.read-link',link,recipient)).rejects.toMatchObject(denied)
    expect(await other.host.owner.call('context.share-link',{...grant,allow:false},person))
      .toEqual({...link,sequence:1,agentSessionId,allowed:false,expiresAt:null})
  }
  expect(existsSync(other.path)).toBe(false)
  expect(read).not.toHaveBeenCalled()
})

it('does not publish a read whose archive snapshot completed at the deadline', async () => {
  const {owner,link,grant} = await savedLink()
  const now = Date.now()
  const clock = vi.spyOn(Date,'now').mockReturnValue(now)
  await owner.call('context.share-link',grant,person)
  const read = ContextStore.prototype.linkedSignal
  vi.spyOn(ContextStore.prototype,'linkedSignal').mockImplementationOnce(function(this:ContextStore,...args) {
    const result = read.call(this,...args)
    clock.mockReturnValue(now+300_000)
    return result
  })
  await expect(owner.call('context.read-link',link,recipient)).rejects.toMatchObject(denied)
})

it.each(['document','retained','metadata','disabled'] as const)('denies an existing %s link even if it resolves locally', async mode => {
  const {owner,grant,link} = await savedLink(mode==='document' ? {...event,kind:'document',text:''} :
    mode==='retained' ? {...event,retained:'metadata',text:''} : event)
  if (mode==='metadata') await owner.call('context.source',{...configure,retention:'metadata'},person)
  if (mode==='disabled') await owner.call('context.source',{...configure,enabled:false},person)
  await expect(owner.call('context.share-link',grant,person)).rejects.toMatchObject(denied)
  await expect(owner.call('context.read-link',link,recipient)).rejects.toMatchObject(denied)
})

it.each(['revoke','replace','expire','policy','edit','delete','restart'] as const)(
  'rechecks the exact grant at delivery after %s and never revives an old reply', async change => {
    const {sample,owner,grant,link} = await savedLink()
    const now = Date.now()
    const clock = vi.spyOn(Date,'now').mockReturnValue(now)
    await owner.call('context.share-link',grant,person)
    let guard: ContextReplyCheck | undefined
    const reply = await owner.call('context.read-link',link,{...recipient,beforeReply(check){ guard=check }})
    expect(reply.text).toEqual(event.text)
    expect(guard).toBeDefined()
    await guard!.authorize()
    guard!.check()
    if (change==='revoke' || change==='replace') {
      await owner.call('context.share-link',{...grant,allow:false},person)
      if (change==='replace') await owner.call('context.share-link',grant,person)
    } else if (change==='policy') {
      await owner.call('context.source',{...configure,enabled:false},person)
      await owner.call('context.source',configure,person)
    } else if (change==='expire') {
      clock.mockReturnValue(now+299_999)
      guard!.check()
      clock.mockReturnValue(now+300_000)
    } else if (change==='restart') sample.reopen()
    else {
      const updated = change==='delete' ? {...event,deleted:true as const,text:''} : {...event,text:'revised'}
      sample.collect.mockResolvedValueOnce({cursor:'next',more:false,events:[{...updated,updatedAt:3,edited:true}]})
      await owner.call('context.collect',{source},person)
    }
    expect(() => guard!.check()).toThrow(expect.objectContaining(denied))
    const read = () => sample.host.owner.call('context.read-link',link,recipient)
    if (change==='replace') expect(await read()).toEqual(reply)
    else await expect(read()).rejects.toMatchObject(denied)
    if (change==='edit') {
      await expect(owner.call('context.share-link',grant,person)).rejects.toMatchObject(denied)
      await owner.call('context.share-link',{...grant,sequence:3},person)
      await owner.call('context.share-link',{...grant,allow:false},person)
      expect((await read()).text).toEqual('revised')
    }
  })

it('does not adopt a replacement grant while the original reader is being authenticated', async () => {
  const {owner,link,grant} = await savedLink()
  await owner.call('context.share-link',grant,person)
  const ready = Promise.withResolvers<void>()
  const pending = owner.call('context.read-link',link,{...recipient,assertCurrent:()=>ready.promise})
  await owner.call('context.share-link',{...grant,allow:false},person)
  await owner.call('context.share-link',grant,person)
  ready.resolve()
  await expect(pending).rejects.toMatchObject(denied)
})

it('stores chat and message addresses in one archive, never in a link recipient or a subscription alone', async () => {
  const sample = fixture(), other = fixture()
  const owner = sample.host.owner
  await sample.grant()
  await expect(owner.call('context.link', { source }, person)).rejects.toMatchObject(missing)
  await owner.call('context.source', configure, person)
  const chat = await owner.call('context.link', { source }, person)
  sample.batch(id)
  await owner.call('context.collect', { source }, person)
  const message = { sequence: 1, id }
  const item = await owner.call('context.link', { source, message }, person)
  expect(chat.url).toMatch(/^amux:\/\/context\/human\/chat\/[A-Za-z0-9]{12}$/)
  expect(item.url.startsWith(chat.url + '/message/')).toBe(true)
  expect(item.url.slice(chat.url.length)).toMatch(/^\/message\/[A-Za-z0-9]{12}$/)
  expect(await owner.call('context.link', { source, message }, person)).toEqual(item)
  expect(await owner.call('context.resolve-link', item, person)).toEqual({ source, message })
  await expect(other.host.owner.call('context.resolve-link', item, person)).rejects.toMatchObject(missing)
  expect(existsSync(other.path)).toBe(false)
  await other.host.owner.call('context.source', configure, person)
  await expect(other.host.owner.call('context.resolve-link', chat, person)).rejects.toMatchObject(missing)
  const check = new DatabaseSync(other.path, { readOnly: true })
  try { expect(check.prepare("SELECT name FROM sqlite_schema WHERE name LIKE 'personal_%_links'").all()).toEqual([]) }
  finally { check.close() }
  expect(await other.host.owner.call('context.link', { source }, person)).not.toEqual(chat)
  sample.reopen()
  expect(await sample.host.owner.call('context.resolve-link', item, person)).toEqual({ source, message })
  expect(await sample.host.owner.call('context.link', { source }, person)).toEqual(chat)
  expect(await sample.host.owner.call('context.resolve-link', chat, person)).toEqual({ source })
  expect(sample.collect).toHaveBeenCalledTimes(1)
  expect(sample.send).not.toHaveBeenCalled()
  expect(other.collect).not.toHaveBeenCalled()
})

it('pins the original across edits and rejects outdated, crossed or withdrawn messages', async () => {
  const sample = fixture()
  const owner = sample.host.owner
  const second = { ...source, channelId: 'second' }
  for (const saved of [source, second]) {
    await owner.call('context.source', { ...configure, source: saved }, person)
    sample.batch(id)
    await owner.call('context.collect', { source: saved }, person)
  }
  const original = await owner.call('context.link', { source, message: { id, sequence: 1 } }, person)
  const another = await owner.call('context.link', { source: second, message: { id, sequence: 2 } }, person)
  const a = parseAmuxObjectLink(original.url), b = parseAmuxObjectLink(another.url)
  if (a.kind !== 'human-chat' || b.kind !== 'human-chat' || !a.messageId) throw Error('Expected saved message links')
  expect(b.chatId).not.toEqual(a.chatId)
  expect(b.messageId).not.toEqual(a.messageId)
  const mixed = { url: formatAmuxObjectLink({ ...b, messageId: a.messageId }) }
  await expect(owner.call('context.resolve-link', mixed, person)).rejects.toMatchObject(missing)
  for (const message of [{ id, sequence: 2 }, { id: 'other', sequence: 1 }]) {
    await expect(owner.call('context.link', { source, message }, person)).rejects.toMatchObject(missing)
  }
  const event = { id, at: 1, kind: 'text' as const, senderId: 'sender', updatedAt: 2, edited: true as const, text: 'changed' }
  sample.collect.mockResolvedValueOnce({ cursor: 'updated', more: false, events: [event] })
  await owner.call('context.collect', {source}, person)
  const latest = { source, message: { id, sequence: 3 } }
  expect(await owner.call('context.resolve-link', original, person)).toEqual(latest)
  expect(await owner.call('context.link', latest, person)).toEqual(original)
  await expect(owner.call('context.link', { source, message: { id, sequence: 1 } }, person)).rejects.toMatchObject(missing)
  sample.collect.mockResolvedValueOnce({ cursor: 'removed', more: false, events: [{...event, deleted: true, text: ''}] })
  await owner.call('context.collect', {source}, person)
  await expect(owner.call('context.resolve-link', original, person)).rejects.toMatchObject(missing)
  await expect(owner.call('context.link', { source, message: { id, sequence: 4 } }, person)).rejects.toMatchObject(missing)
  expect(await owner.call('context.resolve-link', another, person)).toEqual({source: second, message: { id, sequence: 2 }})
})

it('rolls back over-quota allocation and keeps old links readable without creating tables', async () => {
  const sample = fixture()
  await sample.host.owner.call('context.source', configure, person)
  const chat = await sample.host.owner.call('context.link', { source }, person)
  sample.batch(id)
  await sample.host.owner.call('context.collect', { source }, person)
  sample.reopen(1)
  const input = { source, message: { id, sequence: 1 } }
  await expect(sample.host.owner.call('context.link', input, person)).rejects.toMatchObject({code: 'CONTEXT_STORAGE_QUOTA_EXCEEDED'})
  expect(await sample.host.owner.call('context.link', { source }, person)).toEqual(chat)
  const reader = new DatabaseSync(sample.path, { readOnly: true })
  try { expect(reader.prepare("SELECT name FROM sqlite_schema WHERE name='personal_message_links'").get()).toBeUndefined() }
  finally { reader.close() }
  sample.reopen()
  const link = await sample.host.owner.call('context.link', input, person)
  sample.reopen(1)
  expect(await sample.host.owner.call('context.resolve-link', link, person)).toEqual(input)
  const identity = sample.path + '.sqlite-identity'
  const original = readFileSync(identity)
  sample.reopen()
  writeFileSync(identity, 'other-archive')
  try { await expect(sample.host.owner.call('context.resolve-link', link, person)).rejects.toMatchObject(missing) }
  finally { writeFileSync(identity, original) }
  expect(await sample.host.owner.call('context.resolve-link', link, person)).toEqual(input)
})

it('rejects only the revoked reply in a concurrent RPC batch even if the same session is regranted that version', async () => {
  const registry = await rpcOwnerFixture([agentSessionId])
  try {
    const {owner,link,grant} = await savedLink()
    const other = await owner.call('context.link',{source,message:{id:'neighbor',sequence:2}},person)
    vi.spyOn(Date,'now').mockReturnValue(Date.now())
    await owner.call('context.share-link',grant,person)
    await owner.call('context.share-link',{...grant,...other,sequence:2},person)
    const service = new AgentMuxRpcService({coreClients:registry.coreClients,userContext:owner})
    const call = service.call.bind(service)
    let finished = 0
    vi.spyOn(service,'call').mockImplementation(async (method,params,context) => {
      const reply = await call(method,params,context)
      if (++finished===2) {
        await owner.call('context.share-link',{...grant,allow:false},person)
        await owner.call('context.share-link',grant,person)
      }
      return reply
    })
    const requests = [link,other].map((input,index)=>({jsonrpc:'2.0',id:index,method:'context.read-link',
      params:{...input,caller:registry.credentials}}))
    const batch = await new AgentMuxRpcDispatcher(service).receive(requests,{transport:'unix',
      signal:new AbortController().signal,stream:false,afterResponse:[],send:vi.fn(),activate:vi.fn(),cancel:async()=>false})
    expect(finished).toBe(2)
    expect(batch).toMatchObject([{id:0,error:expect.any(Object)},{id:1,result:{...other,text:'neighbor body'}}])
    expect(JSON.stringify(batch)).not.toContain(event.text)
    expect((await owner.call('context.read-link',link,recipient)).text).toEqual(event.text)
  } finally { await registry.close() }
})

it('uses the authenticated Unix caller and exact local owner for a single link without a Mote', async () => {
  const registry = await rpcOwnerFixture([agentSessionId])
  const {sample,link,grant} = await savedLink()
  const server = new AgentMuxControlServer({ socketPath: join(registry.root,'grant.sock'),
    coreClients: registry.coreClients, userContext: sample.host.owner })
  try {
    await server.start()
    const endpoint = { transport:'unix' as const, path:server.path }
    const user = await connectAgentMuxRpc({endpoint})
    const agent = await connectAgentMuxRpc({endpoint,credentials:registry.credentials})
    try {
      await expect(agent.call('context.share-link',grant)).rejects.toMatchObject(denied)
      await expect(user.call('context.read-link',link)).rejects.toMatchObject(denied)
      await expect(agent.call('context.read-link',link)).rejects.toMatchObject(denied)
      const unregistered = {...grant,agentSessionId:'readAgent112'}
      await expect(user.call('context.share-link',unregistered)).rejects.toMatchObject({code:'UNKNOWN_AGENT_SESSION'})
      expect((await user.call('context.share-link',{...unregistered,allow:false})).allowed).toBe(false)
      expect((await user.call('context.share-link',grant)).allowed).toBe(true)
      expect(await agent.call('context.read-link',link)).toEqual({...link,sequence:1,at:1,kind:'text',text:event.text,
        truncated:false,hasParent:false,hasThreadKey:false})
      await expect(agent.call('context.resolve-link',link)).rejects.toMatchObject(denied)
      expect((await user.call('context.share-link',{...grant,allow:false})).allowed).toBe(false)
      await expect(agent.call('context.read-link',link)).rejects.toMatchObject(denied)
    } finally { agent.dispose(); user.dispose() }
  } finally { await server.stop(); await registry.close() }
})

it('round-trips through the real CLI and Unix owner while excluding an authenticated Agent', async () => {
  const registry = await rpcOwnerFixture(['private'])
  const sample = fixture()
  const server = new AgentMuxControlServer({ socketPath: join(registry.root, 'links.sock'), coreClients: registry.coreClients, userContext: sample.host.owner })
  try {
    await sample.host.owner.call('context.source', configure, person)
    await sample.grant()
    sample.batch(id)
    await sample.sync()
    await server.start()
    const env = objectCliEnvironment(registry.root, { HOME: registry.root, TMPDIR: registry.root, NODE_OPTIONS: '--experimental-transform-types --no-warnings' })
    const loader = new URL('../../../packages/core/test/fixtures/agent-takeover-source-loader.mjs', import.meta.url)
    async function cli(action: string, input: unknown) {
      const reply = await runSourceObjectCli(['--endpoint', 'unix:' + server.path, 'context', action, '--input', '-'], env, JSON.stringify(input), 30_000, loader)
      expect(reply.code, reply.stderr + reply.stdout).toBe(0)
      const envelope = JSON.parse(reply.stdout)
      expect(envelope).toMatchObject({ ok: true, operation: 'context.' + action })
      return envelope.result
    }
    const address = { source, message: { id, sequence: 1 } }
    const link = await cli('link', address)
    expect(Object.keys(link)).toEqual(['url'])
    expect(await cli('resolve-link', link)).toEqual(address)
    const agent = await connectAgentMuxRpc({endpoint: { transport:'unix', path:server.path }, credentials:registry.credentials})
    try {
      const denied = {code:'CONTROL_PERMISSION_DENIED'}
      await expect(agent.call('context.link', address)).rejects.toMatchObject(denied)
      await expect(agent.call('context.resolve-link', link)).rejects.toMatchObject(denied)
    } finally { agent.dispose() }
    expect(sample.collect).toHaveBeenCalledOnce()
  } finally {
    await server.stop()
    await registry.close()
  }
}, 80_000)
