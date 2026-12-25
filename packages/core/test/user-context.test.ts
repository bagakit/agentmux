import { expect, it } from 'vitest'
import { agentMuxModuleSkill } from '../src/agentmux-cli-module-skills.js'
import { isUserContextMethod, parseUserContextParams, parseUserContextResult, requiresLocalContextUser, requiresMoteContext } from '../src/context/amux.js'

const ref = { subscriptionId: 'project-1' }
const source = { adapterId:'example',accountId:'alice',channelId:'room' }
const op = { ...ref, operationId:'approve-1' }

it('requires the Mote context caller only for resolution and explicitly enriched pages', () => {
  const address = { ...ref, sequence: 1 }
  const page = { ...ref, after: 0, limit: 20 }
  const enriched = { ...page, withContext: true as const }
  expect(isUserContextMethod('context.resolve')).toBe(true)
  expect(requiresLocalContextUser('context.resolve')).toBe(false)
  expect(parseUserContextParams('context.resolve', address)).toEqual(address)
  expect(parseUserContextParams('context.events', enriched)).toEqual(enriched)
  expect(requiresMoteContext('context.resolve', address)).toBe(true)
  expect(requiresMoteContext('context.events', enriched)).toBe(true)
  expect(requiresMoteContext('context.events', page)).toBe(false)
  expect(requiresMoteContext('context.read', address)).toBe(false)
  expect(requiresMoteContext('context.review', address)).toBe(false)
})

it('rejects malformed Mote context addresses, switches and caller-supplied authority', () => {
  const address = { ...ref, sequence: 1 }
  const invalid = expect.objectContaining({ code: 'INVALID_CONTROL_REQUEST' })
  for (const request of [null, [], ref, { sequence: 1 }, { ...address, subscriptionId: ' ' },
    ...[0, -1, 1.5, '1', Number.MAX_SAFE_INTEGER + 1].map(sequence => ({ ...ref, sequence })),
    { ...address, source }, { ...address, read: 'full' }, { ...address, range: { from: 0, to: 1 } },
    { ...address, withContext: true }, { ...address, agentSessionId: 'main' }])
    expect(() => parseUserContextParams('context.resolve', request)).toThrowError(invalid)
  for (const withContext of [false, undefined, null, 1, 'true', [true], {}])
    expect(() => parseUserContextParams('context.events', { ...ref, withContext })).toThrowError(invalid)
  for (const extra of [{ limit: 21 }, { after: -1 }, { source }, { scope: { read: 'full' } }, { agentSessionId: 'main' }])
    expect(() => parseUserContextParams('context.events', { ...ref, withContext: true, ...extra })).toThrowError(invalid)
  expect(() => parseUserContextParams('context.read', { ...address, withContext: true })).toThrowError(invalid)
})

it('discovers a local user account check with only the selected adapter and its confirmed identity', () => {
  expect(agentMuxModuleSkill('context')).toContain('amux context account')
  expect(requiresLocalContextUser('context.account')).toBe(true)
  const request = { adapterId: 'example' }
  expect(parseUserContextParams('context.account', request)).toEqual(request)
  for (const invalid of [{}, { adapterId: ' ' }, { ...request, ...ref }, { ...request, accountId: '' }, { ...request, token: 'secret' }])
    expect(() => parseUserContextParams('context.account', invalid)).toThrow()
  const identity = { ...request, accountId: 'alice' }
  expect(parseUserContextResult('context.account', identity, request)).toEqual(identity)
  expect(() => parseUserContextResult('context.account', identity, { ...request, accountId: 'bob' })).toThrow()
  expect(requiresLocalContextUser('context.accounts')).toBe(true)
  expect(() => parseUserContextParams('context.accounts', identity)).toThrow()
  const inventory = { ...request, accountIds: ['alice'], custom: false, hasDefault: true }
  for (const extra of [{ accountIds: ['alice', 'alice'] }, { accountIds: [''] }, { token: 'private' }, { custom: true },
    { hasDefault: 1 }, { adapterId: 'different' }])
    expect(() => parseUserContextResult('context.accounts', { ...inventory, ...extra }, request)).toThrow()
  for (const invalid of [request, { ...identity, adapterId: 'other' }, { ...identity, accountId: ' ' }, { ...identity, token: 'secret' }])
    expect(() => parseUserContextResult('context.account', invalid, request)).toThrow()
})

it('rejects caller authority fields, malformed paging, fabricated receipts and changed channel approvals',() => {
  expect(agentMuxModuleSkill('context')).toContain('amux context approve')
  expect(()=>parseUserContextParams('context.subscribe',{...ref,userId:'someone'})).toThrow()
  expect(()=>parseUserContextParams('context.events',{...ref,limit:21})).toThrow()
  expect(()=>parseUserContextParams('context.send',{...op,text:'substitute'})).toThrow()
  expect(()=>parseUserContextParams('context.events',{...ref,agentSessionId:'main'})).toThrow()
  const approval = {...op,source,text:'reply'}
  expect(()=>parseUserContextResult('context.approve',{...approval,source:{...source,channelId:'changed'},status:'approved',messageId:null},approval)).toThrow()
  expect(()=>parseUserContextResult('context.send',{...approval,status:'sent',messageId:null},op)).toThrow()
})

it('allows reopening an unfinished window without accepting a caller-selected platform cursor', () => {
  expect(parseUserContextParams('context.sync', { ...ref, restartWindow: true })).toEqual({ ...ref, restartWindow: true })
  expect(() => parseUserContextParams('context.sync', { ...ref, restartWindow: 'true' })).toThrow()
  expect(() => parseUserContextParams('context.sync', { ...ref, cursor: 'other' })).toThrow()
})

it('pins the original item, scope and exact disclosure separately from a send',()=>{
  const target={spaceId:'mote',zoneId:'home',expectedResource:{hostId:'local',workspaceId:'a',workspacePath:'/a'}}
  const grant={...ref,userId:'local' as const,target,source,scope:{read:'summary' as const,range:{from:10,to:30}}}
  expect(parseUserContextParams('context.subscribe',grant)).toEqual(grant)
  for (const expectedRetention of ['metadata', 'full']) {
    const guarded = { ...grant, expectedRetention }
    expect(parseUserContextParams('context.subscribe', guarded)).toEqual(guarded)
  }
  for (const expectedRetention of ['summary', null, true])
    expect(() => parseUserContextParams('context.subscribe', { ...grant, expectedRetention })).toThrow()
  for (const scope of [{read:'send'},{read:'summary',range:{from:30,to:10}},{read:'full',approve:true}])
    expect(()=>parseUserContextParams('context.subscribe',{...grant,scope})).toThrow()
  const sub={...grant,active:true,pending:false,reviewed:0,collectedAt:null,more:false,issue:null}
  expect(()=>parseUserContextResult('context.subscribe',{...sub,scope:{read:'full'}},grant)).toThrow()
  const event={id:'x',at:20,kind:'text',senderId:'a',text:'s',sequence:1,truncated:false}
  for (const invalid of [{...event,resources:['secret']},{...event,at:30},{...event,updatedAt:20,updatedAtUs:43000}])
    expect(()=>parseUserContextResult('context.events',{subscription:sub,events:[invalid],next:null},ref)).toThrow()
  const approval={...op,source,text:'confirmed',origin:{subscriptionId:'elsewhere',sequence:2}}
  const receipt={...approval,status:'disclosed',messageId:null}
  expect(agentMuxModuleSkill('context')).toContain('amux context disclose')
  expect(requiresLocalContextUser('context.disclose')).toBe(true)
  expect(parseUserContextResult('context.disclose',receipt,approval)).toEqual(receipt)
  for(const origin of [undefined,{...ref,sequence:1},{subscriptionId:'elsewhere',sequence:0}])
    expect(()=>parseUserContextParams('context.disclose',{...approval,origin})).toThrow()
  expect(()=>parseUserContextResult('context.approve',{...receipt,origin:{...approval.origin,sequence:9}},approval)).toThrow()
})

it('binds each scan receipt to its subscription, stream and delivered page', () => {
  const stream = 'personal-trajectory'
  const request = { ...ref,stream }
  const receipt = { ...request,after:0,deliveryRevision:0,through:5,count:2,version:'a'.repeat(64) }
  expect(requiresMoteContext('context.scan',request)).toBe(true)
  expect(requiresMoteContext('context.commit-scan',receipt)).toBe(true)
  expect(parseUserContextParams('context.scan',request)).toEqual(request)
  expect(parseUserContextParams('context.commit-scan',receipt)).toEqual(receipt)
  for (const extra of [{source},{after:-1},{stream:''},{stream:'S'},{stream:'x'.repeat(65)},{limit:21},{target:'other'}])
    expect(()=>parseUserContextParams('context.scan',{...request,...extra})).toThrow()
  for (const extra of [{count:0},{count:21},{through:0},{after:6},{version:'bad'},{deliveryRevision:-1},{source}])
    expect(()=>parseUserContextParams('context.commit-scan',{...receipt,...extra})).toThrow()
  const ack = {...request,through:5}
  expect(parseUserContextResult('context.commit-scan',ack,receipt)).toEqual(ack)
  for (const extra of [{stream:'other'},{through:4},{subscriptionId:'changed'}])
    expect(()=>parseUserContextResult('context.commit-scan',{...ack,...extra},receipt)).toThrow()
})
