import { expect, it } from 'vitest'
import { agentMuxModuleSkill } from '../src/agentmux-cli-module-skills.js'
import { parseUserContextParams, parseUserContextResult, requiresLocalContextUser } from '../src/context/amux.js'

const ref = { subscriptionId: 'project-1' }
const source = { adapterId:'example',accountId:'alice',channelId:'room' }
const op = { ...ref, operationId:'approve-1' }

it('discovers a local user account check with only the selected adapter and its confirmed identity', () => {
  expect(agentMuxModuleSkill('context')).toContain('amux context account')
  expect(requiresLocalContextUser('context.account')).toBe(true)
  const request = { adapterId: 'example' }
  expect(parseUserContextParams('context.account', request)).toEqual(request)
  for (const invalid of [{}, { adapterId: ' ' }, { ...request, ...ref }, { ...request, accountId: 'alice' }, { ...request, token: 'secret' }])
    expect(() => parseUserContextParams('context.account', invalid)).toThrow()
  const identity = { ...request, accountId: 'alice' }
  expect(parseUserContextResult('context.account', identity, request)).toEqual(identity)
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
