import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { AgentMuxError } from '@agentmux/core'
import { meetings, meetingInvite } from '../src/adapters/feishu/meeting.js'
import { ConnectionHost } from '../src/connection-host.js'
import { ConnectionApiHost } from '../src/connection-api.js'
import type { ConnectionApiAdapter } from '../src/connection-api-adapter.js'
import type { ConnectionApiCallContext, ConnectionApiRequestInput, RoomBinding } from '@agentmux/core/connections'

const clean: Array<() => unknown | Promise<unknown>> = []
afterEach(async () => { for (const close of clean.splice(0).reverse()) await close(); vi.restoreAllMocks() })
const credential = 'original-private-credential', token = 'original-sdk-derived-token'
const actor: ConnectionApiCallContext = { actor: { kind: 'agent', id: 'self' }, session: { hostId: 'local', agentSessionId: 'self' } }
const binding: RoomBinding = { bindingId: 'original-group', revision: 1, connectionId: 'original-bot', application: { domain: 'chat.example', appId: 'original-app' }, externalConversationId: 'original-room', executionHostId: 'local', agentSessionId: 'self', scope: { input: 'all-messages', publication: 'future-shared-conversation' }, sourceCheckpoints: [], state: 'active', authorizedBy: { kind: 'user', id: 'original-person' } }
const request: ConnectionApiRequestInput = { operationId: 'original-call', identity: { bindingId: binding.bindingId, bindingRevision: 1, connectionId: binding.connectionId, connectionRevision: 1 }, request: { method: 'POST', path: '/native/messages', body: { content: 'private-original-body' } } }
async function fixture(perform?: ConnectionApiAdapter['request'], application = binding.application) {
  const directory = await mkdtemp(join(tmpdir(), 'amux-native-api-')); clean.push(() => rm(directory, { recursive: true, force: true }))
  const state = { binding: structuredClone({...binding, application}) as RoomBinding | null }
  const calls = vi.fn(perform ?? (async () => ({ status: 200, body: { format: 'json' as const, value: { code: 230002, message: 'not in chat' } } })))
  const adapter: ConnectionApiAdapter = { description: { documentationUrl: 'https://chat.example/native-api', requestFormats: ['json', 'multipart'], responseFormats: ['json', 'empty'] }, validate: vi.fn(), request: calls }
  const resolve = vi.fn(async () => credential)
  const options = { databasePath: join(directory, 'connections.sqlite'), secrets: { resolve }, adapters: [{ adapterId: 'native-chat', api: adapter, test: async () => ({ authentication: { state: 'ready' as const }, transport: { state: 'ready' as const }, intake: { state: 'ready' as const }, delivery: { state: 'ready' as const } }) }] }
  let connections = new ConnectionHost(options)
  const owner = { sources: [() => state.binding ? [state.binding.bindingId] : []], current: () => state.binding }
  let api = new ConnectionApiHost(connections, owner)
  await connections.configure({ operationId: 'save-bot', expectedRevision: null, connection: { connectionId: binding.connectionId, adapterId: 'native-chat', application, label: 'Original bot', enabled: true, credentialRef: 'opaque-original-reference' } })
  clean.push(() => connections.close())
  return { state, adapter, resolve, calls, get connections() { return connections }, get api() { return api },
    reopen() { connections.close(); connections = new ConnectionHost(options); api = new ConnectionApiHost(connections, owner) } }
}
it('uses exact self binding authority independently of enrollment and automatic-sync policy', async () => {
  const f = await fixture()
  expect(await f.api.identities({ agentSessionId: 'self' }, actor)).toMatchObject({ identities: [{ bindingId: binding.bindingId, label: 'Original bot', agentSessionId: 'self' }] })
  expect(f.resolve).not.toHaveBeenCalled()
  await expect(f.api.identities({ agentSessionId: 'another' }, actor)).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  f.state.binding = { ...binding, agentSessionId: 'another' }
  await expect(f.api.request(request, actor)).rejects.toMatchObject({ code: 'CONNECTION_API_IDENTITY_UNAVAILABLE' })
  f.state.binding = { ...binding, executionHostId: 'another-host' }
  await expect(f.api.request(request, actor)).rejects.toMatchObject({ code: 'CONNECTION_API_IDENTITY_UNAVAILABLE' })
  f.state.binding = { ...binding, state: 'paused' }
  await f.connections.service.configure({ operationId: 'pause-automatic-sync', expectedRevision: 0, service: { enabled: false } })
  expect(await f.api.request(request, actor)).toMatchObject({ state: 'responded', response: { status: 200, body: { format: 'json', value: { code: 230002 } } } })
  expect(f.calls).toHaveBeenCalledTimes(1)
  expect(f.calls.mock.calls[0]?.[0]).toMatchObject({ connectionId: binding.connectionId, application: binding.application })
  f.state.binding = { ...binding, state: 'detached' }
  expect(await f.api.inspect({ operationId: request.operationId }, actor)).toMatchObject({ operation: { state: 'responded' } })
  await expect(f.api.request({ ...request, operationId: 'new-detached' }, actor)).rejects.toMatchObject({ code: 'CONNECTION_API_IDENTITY_UNAVAILABLE' })
  expect(f.calls).toHaveBeenCalledTimes(1)
})
it('claims once across concurrent calls, late results, detach and reopen without storing private request bodies', async () => {
  let release!: () => void, reached!: () => void
  const entered = new Promise<void>(resolve => { reached = resolve }), held = new Promise<void>(resolve => { release = resolve })
  const f = await fixture(async () => { reached(); await held; return { status: 201, body: { format: 'json', value: { id: 'native-message' } } } })
  const work = f.api.request(request, actor)
  try {
    await entered
    expect(await f.api.request(request, actor)).toMatchObject({ state: 'unknown' })
    expect(await f.api.inspect({ operationId: request.operationId }, actor)).toMatchObject({ operation: { state: 'unknown' } })
    f.state.binding = { ...binding, state: 'detached' }
  } finally { release() }
  const completed = await work
  expect(completed).toMatchObject({ state: 'responded', response: { status: 201 } })
  expect(f.calls).toHaveBeenCalledTimes(1)
  const rows = JSON.stringify(f.connections.database.prepare('SELECT * FROM connection_api_operation').all())
  for (const privateValue of [credential, 'private-original-body', 'opaque-original-reference']) expect(rows).not.toContain(privateValue)
  f.reopen()
  expect(await f.api.request(request, actor)).toEqual(completed)
  await expect(f.api.request({ ...request, request: { ...request.request, body: 'changed' } }, actor)).rejects.toMatchObject({ code: 'CONNECTION_API_OPERATION_CONFLICT' })
  await expect(f.api.inspect({ operationId: request.operationId }, { actor: { kind: 'user', id: 'another-actor' } })).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  expect(f.calls).toHaveBeenCalledTimes(1)
})
it('removes original and derived credentials, native secret fields and encoded reflection before receipt persistence', async () => {
  const nativeSecret = 'native-webhook-secret/a?b'
  const f = await fixture(async (_config, _credential, _request, context) => {
    context.protect(token)
    return { status: 200, body: { format: 'json', value: { code: 0, id: 'kept-message', app_token: 'public-resource-identifier', token: nativeSecret, encryption_key: 'native-encryption-secret', repeatedEncryption: 'native-encryption-secret', data: { access_token: token, note: credential, url: 'https://chat.example/webhooks/' + nativeSecret, mixed: 'https://chat.example/' + encodeURIComponent(nativeSecret).replace('%2F', '%2f'), double: encodeURIComponent(encodeURIComponent(nativeSecret)).replace('252F', '252f'), encoded: encodeURIComponent(credential), b64: Buffer.from(token).toString('base64') } } } }
  })
  const operation = await f.api.request(request, actor)
  expect(operation).toMatchObject({ state: 'responded', response: { redacted: true, body: { value: { code: 0, id: 'kept-message', app_token: 'public-resource-identifier', token: '[redacted]' } } } })
  const serialized = JSON.stringify([operation, await f.api.inspect({ operationId: request.operationId }, actor), f.connections.database.prepare('SELECT * FROM connection_api_operation').all()])
  for (const secret of [credential, token, nativeSecret, 'native-encryption-secret', Buffer.from(token).toString('base64'), encodeURIComponent(nativeSecret).replace('%2F', '%2f'), encodeURIComponent(encodeURIComponent(nativeSecret)).replace('252F', '252f')]) expect(serialized).not.toContain(secret)
})
it('keeps ambiguous original failures inspect-only and rechecks authority after credential resolution', async () => {
  const f = await fixture(async () => { throw new Error(credential + token) })
  expect(await f.api.request(request, actor)).toMatchObject({ state: 'unknown', code: 'CONNECTION_API_OUTCOME_UNKNOWN' })
  f.reopen()
  expect(await f.api.request(request, actor)).toMatchObject({ state: 'unknown' })
  expect(f.calls).toHaveBeenCalledTimes(1)
  let checks = 0
  await expect(f.api.request({ ...request, operationId: 'revoked-before-admission' }, { ...actor, assertCurrent: () => { if (++checks === 2) throw Object.assign(new Error('Original authority revoked'), { code: 'CONTROL_PERMISSION_DENIED' }) } })).rejects.toMatchObject({ code: 'CONTROL_PERMISSION_DENIED' })
  expect(await f.api.inspect({ operationId: 'revoked-before-admission' }, actor)).toEqual({ operation: null })
  expect(f.calls).toHaveBeenCalledTimes(1)
  await expect(f.api.request({ ...request, operationId: 'wrong-revision', identity: { ...request.identity, connectionRevision: 2 } }, actor)).rejects.toMatchObject({ code: 'CONNECTION_API_IDENTITY_CHANGED' })
  expect((await f.connections.test({ connectionId: binding.connectionId })).observation.authentication.state).toBe('ready')
})

it('isolates discovery failures per binding and source without weakening actor checks', async () => {
  const f = await fixture(), input = { agentSessionId: 'self' }
  const mainCandidates = vi.fn(() => ({ spaceIds: [], incomplete: false }))
  const broken = { ...binding, bindingId: 'broken', connectionId: 'unreadable' }
  const read = f.connections.readConfiguration.bind(f.connections)
  const lookup = vi.spyOn(f.connections, 'readConfiguration').mockImplementation(id => {
    if (id === broken.connectionId) throw Error('one unavailable configuration')
    return read(id)
  })
  const api = new ConnectionApiHost(f.connections, {
    sources: [() => [broken.bindingId, 'also-broken', binding.bindingId]],
    current: id => id === binding.bindingId ? binding : { ...broken, bindingId: id },
    main: { mainCandidates, withMainBot: async () => { throw Error('no Main') } }
  })
  expect(await api.identities(input, actor)).toMatchObject({ identities: [{ bindingId: binding.bindingId }], bindingsUnconfirmed: true })
  expect(lookup.mock.calls.map(([id]) => id)).toEqual([broken.connectionId, binding.connectionId])
  expect(mainCandidates).toHaveBeenCalledTimes(1)
  mainCandidates.mockImplementationOnce(() => { throw Error('index unavailable') })
  expect(await api.identities(input, actor)).toMatchObject({ identities: [{ bindingId: binding.bindingId }], mainUnconfirmed: true })
  await expect(api.identities(input, { ...actor, signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' })
  expect(f.resolve).not.toHaveBeenCalled()
})

it.for([1, 64])('reads one configuration for %i independently owned bindings per discovery', async (bindingCount, { task }) => {
  const f = await fixture(), ids = Array.from({ length: bindingCount }, (_, i) => 'room-' + i)
  const current = vi.fn((bindingId: string): RoomBinding => ({ ...binding, bindingId, externalConversationId: bindingId }))
  const api = new ConnectionApiHost(f.connections, { sources: [() => ids, () => [...ids].reverse()], current })
  const original = f.connections.readConfiguration(binding.connectionId)!.config
  const lookup = vi.spyOn(f.connections, 'readConfiguration')
  const result = await api.identities({ agentSessionId: 'self' }, actor)
  expect(result.identities.map(identity => identity.bindingId)).toEqual(ids)
  expect(current).toHaveBeenCalledTimes(bindingCount)
  expect(lookup).toHaveBeenCalledExactlyOnceWith(binding.connectionId)
  Object.assign(task.meta, { benchmark: { ['bindings-' + bindingCount]: { bindingCount,
    currentReads: current.mock.calls.length, configReads: lookup.mock.calls.length, identityCount: result.identities.length } } })
  await f.connections.configure({ operationId: 'rename', expectedRevision: 1, connection: { ...original, label: 'Renamed' } })
  lookup.mockClear()
  const next = await api.identities({ agentSessionId: 'self' }, actor)
  expect(next.identities.map(i => [i.connectionRevision, i.label])).toEqual(ids.map(() => [2, 'Renamed']))
  expect(lookup).toHaveBeenCalledOnce()
  expect(f.resolve).not.toHaveBeenCalled()
})

it('checks distinct Main roles concurrently under their own locks and returns original candidate order', async ({ task }) => {
  let release!: () => void
  const f = await fixture(), hold = new Promise<void>(resolve => { release = resolve })
  const spaceIds = ['slow', 'ready', 'ready', 'unavailable', 'empty', 'later'], starts: string[] = [], reads: string[] = []
  let active = 0, peakReaders = 0
  const api = new ConnectionApiHost(f.connections, { sources: [], current: () => null, main: {
    mainCandidates: () => ({ spaceIds, incomplete: false }),
    withMainBot: async (space, context, work) => {
      starts.push(space)
      peakReaders = Math.max(peakReaders, ++active)
      let locked = true
      try {
        if (space === 'slow') await hold
        await Promise.resolve()
        if (space === 'unavailable') throw Error('one role unavailable')
        return work(() => {
          if (!locked || context.session?.agentSessionId !== 'self') throw Error('role read outside original scope')
          reads.push(space)
          if (space === 'empty') return null
          return { ...request.identity, bindingId: 'main-' + space, moteSpaceId: space, label: space,
            application: binding.application, executionHostId: 'local', agentSessionId: 'self', adapterId: 'native-chat', api: f.adapter.description }
        })
      } finally { locked = false; active-- }
    }
  } })
  const work = api.identities({ agentSessionId: 'self' }, actor)
  await new Promise<void>(resolve => setImmediate(resolve))
  const beforeRelease = [...reads]
  release()
  const result = await work
  expect(beforeRelease).toEqual(['ready', 'empty', 'later'])
  expect(starts).toEqual([...new Set(spaceIds)])
  expect(peakReaders).toBe(2)
  expect(result.identities.map(i => i.moteSpaceId)).toEqual(['slow', 'ready', 'later'])
  expect(result.mainUnconfirmed).toBe(true)
  Object.assign(task.meta, { benchmark: { 'main-candidates': { candidateCount: spaceIds.length,
    uniqueTargets: new Set(spaceIds).size, roleReads: starts.length, peakReaders, identityCount: result.identities.length } } })
})

it.each(['denied', 'cancelled'])('stops queued Main reads and rejects late role results when %s', async mode => {
  let release!: () => void
  const f = await fixture(), hold = new Promise<void>(resolve => { release = resolve }), controller = new AbortController()
  const started: string[] = [], reads = vi.fn(() => null)
  const problem = mode === 'denied' ? new AgentMuxError('authority revoked', 'CONTROL_PERMISSION_DENIED') : new DOMException('cancelled', 'AbortError')
  const api = new ConnectionApiHost(f.connections, { sources: [], current: () => null, main: {
    mainCandidates: () => ({ spaceIds: ['blocked', 'stop', 'never'], incomplete: false }),
    withMainBot: async (space, _, work) => {
      started.push(space)
      if (space === 'stop') {
        if (mode === 'denied') throw problem
        controller.abort(problem)
      }
      await hold
      return work(reads)
    }
  } })
  const result = api.identities({ agentSessionId: 'self' }, { ...actor, signal: controller.signal })
  const settled = result.then(() => 'unexpected success', error => error)
  try {
    expect(await Promise.race([settled, new Promise(resolve => setImmediate(() => resolve('still waiting')))])).toBe(problem)
  } finally { release(); await settled }
  await new Promise<void>(resolve => setImmediate(resolve))
  expect(started).toEqual(['blocked', 'stop'])
  expect(reads).not.toHaveBeenCalled()
})

it('rechecks the caller before returning even after independent Main observations', async () => {
  const f = await fixture(), problem = new AgentMuxError('revoked', 'CONTROL_PERMISSION_DENIED')
  const assertCurrent = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(problem)
  const api = new ConnectionApiHost(f.connections, { sources: [() => [binding.bindingId]], current: () => binding,
    main: { mainCandidates: () => ({ spaceIds: ['other'], incomplete: true }), withMainBot: async (_, __, work) => work(() => null) } })
  await expect(api.identities({ agentSessionId: 'self' }, { ...actor, assertCurrent })).rejects.toBe(problem)
})

async function meetingFixture(domain = binding.application.domain) {
  const application = {...binding.application,domain}
  const f = await fixture(undefined,application)
  Object.assign(f.adapter,{meetings})
  const identity = {...request.identity,moteSpaceId:'meeting-main'}
  const owner = {application,idType:'open_id' as const,userId:'paired'}
  const state = { active:true, paired:owner }
  const api = new ConnectionApiHost(f.connections,{sources:[],current:()=>null,main:{
    mainCandidates:()=>({spaceIds:['meeting-main'],incomplete:false}), meetingOwner:()=>state.paired,
    withMainBot: async (space, context, work) => work(()=>state.active && context.session?.agentSessionId === 'self'
      ? {...identity,moteSpaceId:space,adapterId:'native-chat',application,label:'Bot',
        api:f.adapter.description,executionHostId:'local',agentSessionId:'self'} : null)
  }})
  return {f,identity,owner,state,api}
}

it.each([
  ['open.feishu.cn','vc.feishu.cn','vc.larksuite.com'],
  ['open.feishu.cn','vc-my.larkoffice.com','vc-sg.larksuite.com'],
  ['open.larksuite.com','vc-sg.larksuite.com','vc.feishu.cn']
])('binds a share link to %s, joins %s once by number and rejects %s',async (domain,host,other) => {
  const {f,identity,api} = await meetingFixture(domain)
  const join = {action:'join' as const,identity,operationId:'by-link'}
  const number = '012345678', direct = 'https://'+host+'/j/'+number
  for (const link of [direct.replace(host,other),direct.replace(host,host+'.example'),direct.replace(host,host+':443'),
    direct.replace('vc','vc.fake'),direct.replace('/j/','/other/../j/'),direct.replace('/j/','/w/'),direct.replace('/j/','/J/'),
    direct+'9',direct+'/extra',direct+'?next='+direct]) {
    await expect(api.meeting({...join,link},actor)).rejects.toMatchObject({code:'INVALID_CONNECTION_API_DATA'})
  }
  expect(f.resolve).not.toHaveBeenCalled()
  expect(f.calls).not.toHaveBeenCalled()
  expect((await api.inspect({operationId:join.operationId},actor)).operation).toBeNull()
  f.calls.mockResolvedValueOnce({status:200,body:{format:'json',value:{code:0,data:{meeting:{id:'981',meeting_no:number}}}}})
  const accepted = await api.meeting({...join,link:direct+'/?from=private-invite#ignored'},actor)
  expect(accepted).toMatchObject({status:'accepted',meetingId:'981'})
  expect(await api.meeting({...join,number},actor)).toEqual(accepted)
  expect(await api.meeting({...join,link:direct},actor)).toEqual(accepted)
  expect(await api.meeting({...join,link:'HTTPS://'+host.toUpperCase()+'/j/'+number},actor)).toEqual(accepted)
  await expect(api.meeting({...join,number:'123456789'},actor)).rejects.toMatchObject({code:'CONNECTION_API_OPERATION_CONFLICT'})
  expect(f.calls).toHaveBeenCalledOnce()
  expect(f.calls.mock.calls[0]![2]).toEqual({method:'POST',path:'/open-apis/vc/v1/bots/join',body:{join_type:1,join_identify:{meeting_no:number}}})
  const rows = JSON.stringify(f.connections.database.prepare('SELECT * FROM connection_api_operation').all())
  for (const value of [host,'private-invite','#ignored']) expect(rows).not.toContain(value)
})

it('joins once, reads only ephemeral events with that exact receipt and leaves the original meeting', async () => {
  const {f,identity,state,api} = await meetingFixture()
  const join = {action:'join' as const,identity,operationId:'meeting-1',number:'123456789'}
  const ok = (data:Record<string,import('@agentmux/core/connections').ConnectionApiJson>) =>
    ({status:200,body:{format:'json' as const,value:{code:0,data}}})
  f.calls.mockResolvedValueOnce(ok({meeting:{id:'778899',meeting_no:'123456789'}}))
    .mockResolvedValueOnce(ok({events:[
      {payload:{activity_event_type:'transcript_received',transcript_received_items:[{sentence_id:'c1',text:'private sentence',speaker:{user_name:'Lin'}}]}},
      {payload:{activity_event_type:'chat_received',chat_received_items:[{content:'private chat'}]}},
      {event_type:'unsupported'}],has_more:true,page_token:'next'}))
    .mockResolvedValueOnce(ok({}))
  await expect(api.meeting({...join,number:'wrong'},actor)).rejects.toBeTruthy()
  expect(f.calls).not.toHaveBeenCalled()
  const accepted = await api.meeting(join,actor)
  expect(accepted).toMatchObject({status:'accepted',meetingId:'778899'})
  expect(await api.meeting(join,actor)).toEqual(accepted)
  expect(f.calls).toHaveBeenCalledOnce()
  expect(f.calls.mock.calls[0]![2]).toEqual({method:'POST',path:'/open-apis/vc/v1/bots/join',body:{join_type:1,join_identify:{meeting_no:'123456789'}}})
  const events = {action:'events' as const,identity,joinOperationId:join.operationId}
  await expect(api.meeting({...events,joinOperationId:'other'},actor)).rejects.toBeTruthy()
  expect(await api.meeting(events,actor)).toMatchObject({status:'page',page:{entries:[
    {kind:'caption',text:'private sentence',id:'c1',author:'Lin'},{kind:'chat',text:'private chat'}],more:true,cursor:'next',partial:true}})
  expect(JSON.stringify(f.connections.database.prepare('SELECT * FROM connection_api_operation').all())).not.toContain('private sentence')
  const leave = {...events,action:'leave' as const,operationId:'leave-1'}
  expect(await api.meeting(leave,actor)).toMatchObject({status:'left'})
  expect(f.calls.mock.calls[2]![2]!.body).toEqual({meeting_id:'778899'})
  state.active = false
  await expect(api.meeting(events,actor)).rejects.toBeTruthy()
  expect(f.calls).toHaveBeenCalledTimes(3)
})

it('waits for a fresh paired invitation only, echoes the original call and never infers success from HTTP', async () => {
  const {api,f,identity} = await meetingFixture()
  const input = {identity,action:'accept' as const,operationId:'accept-1'}
  const pending = api.meeting(input,actor)
  const waiting = vi.spyOn(f.connections.meetingInvitations,'wait')
  await vi.waitFor(()=>expect(waiting).toHaveBeenCalledOnce())
  const raw = {schema:'2.0',header:{app_id:binding.application.appId,create_time:String(Date.now()),event_type:'vc.bot.meeting_invited_v1',event_id:'evt'},
    event:{meeting:{meeting_no:'987654321'},call_id:'invite-1',inviter:{id:'paired'},bot:{id:'our-bot'}}}
  expect(meetingInvite(JSON.stringify(raw),binding.application,'other')).toBeUndefined()
  const invite = meetingInvite(JSON.stringify(raw),binding.application,'our-bot')!
  const deliver = (e:typeof invite) => f.connections.meetingInvitations.receive(identity.connectionId,e)
  deliver({...invite,at:0})
  deliver({...invite,callId:'wrong',inviter:{...invite.inviter,userId:'not-paired'}})
  deliver(invite)
  deliver(invite)
  expect(await pending).toMatchObject({status:'refused',code:230002})
  expect(f.calls).toHaveBeenCalledOnce()
  expect(f.calls.mock.calls[0]![2]!.body).toEqual({join_type:1,join_identify:{meeting_no:'987654321'},call_id:'invite-1'})
  await expect(api.meeting(input,actor)).rejects.toMatchObject({code:'CONNECTION_API_OPERATION_CONFLICT'})
  const abort = new AbortController()
  const cancelled = api.meeting({...input,operationId:'other'},{...actor,signal:abort.signal})
  await vi.waitFor(()=>expect(waiting).toHaveBeenCalledTimes(2))
  abort.abort()
  await expect(cancelled).rejects.toBeTruthy()
  deliver(invite)
  expect(f.calls).toHaveBeenCalledOnce()
})

it('binds each exit to its original join and rejects a receipt or activity from another meeting',async()=>{
  const {api,f,identity} = await meetingFixture()
  const join = {action:'join' as const, identity,operationId:'attempt-1',number:'123456789'}
  const ok = (data:import('@agentmux/core/connections').ConnectionApiJson) =>
    ({status:200,body:{format:'json' as const,value:{code:0,data}}})
  const admitted = ok({meeting:{id:'777',meeting_no:join.number}})
  f.calls.mockResolvedValueOnce(ok({meeting:{id:'888',meeting_no:'987654321'}}))
    .mockResolvedValueOnce(admitted)
    .mockResolvedValueOnce(ok({has_more:false,events:[{payload:{meeting:{id:'998'},activity_event_type:'meeting_ended'}}]}))
    .mockResolvedValueOnce(ok({})).mockResolvedValueOnce(admitted)
  expect(await api.meeting(join,actor)).toMatchObject({status:'unknown'})
  const read = {action:'events' as const,identity,joinOperationId:'attempt-1'}
  await expect(api.meeting(read,actor)).rejects.toMatchObject({code:'MEETING_UNCONFIRMED'})
  await api.meeting({...join,operationId:'attempt-2'},actor)
  expect(await api.meeting({...read,joinOperationId:'attempt-2'},actor)).toMatchObject({status:'unknown'})
  const leave = {action:'leave' as const,identity,joinOperationId:'attempt-2',operationId:'exit-1'}
  expect(await api.meeting(leave,actor)).toMatchObject({status:'left'})
  await api.meeting({...join,operationId:'attempt-3'},actor)
  await expect(api.meeting({...leave,joinOperationId:'attempt-3'},actor)).rejects.toMatchObject({code:'CONNECTION_API_OPERATION_CONFLICT'})
  expect(f.calls).toHaveBeenCalledTimes(5)
})

it('keeps a mismatched journal row untouched and never uses it for meeting access', async()=>{
  const {api,f,identity} = await meetingFixture()
  const request = {identity,action:'join' as const,operationId:'record',number:'123456789'}
  f.calls.mockResolvedValueOnce({status:200,body:{format:'json',value:{code:0,data:{meeting:{id:'777'}}}}})
  expect(await api.meeting(request,actor)).toMatchObject({status:'accepted'})
  const db = f.connections.database
  db.prepare("UPDATE connection_api_operation SET result_json=json_set(result_json,'$.operationId','other') WHERE operation_id='record'").run()
  const read = {identity,action:'events' as const,joinOperationId:'record'}
  await expect(api.meeting(read,actor)).rejects.toMatchObject({code:'CONNECTION_API_RECEIPT_UNAVAILABLE'})
  db.prepare("UPDATE connection_api_operation SET result_json=json_set(result_json,'$.operationId','record'),request_digest='mismatch' WHERE operation_id='record'").run()
  await expect(api.meeting(read,actor)).rejects.toMatchObject({code:'CONNECTION_API_RECEIPT_UNAVAILABLE'})
  expect(f.calls).toHaveBeenCalledOnce()
})
