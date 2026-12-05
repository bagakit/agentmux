import { afterEach, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { createMoteInputFixture } from './helpers/mote-input-owner.js'
import { createHostContent } from '../../../apps/host/src/content-owner.js'
import { createHostMoteMainReader } from '../../../apps/host/src/mote-dialogue.js'
import { createHostUserContext } from '../../../apps/host/src/user-context-host.js'
import { createHostMoteMembership } from '../../../apps/host/src/mote-membership.js'
import { AgentMuxNotesStorage } from '../src/notes-storage.js'
import { AgentMuxControlServer } from '../src/public-rpc-server.js'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { objectCliEnvironment, runCompiledObjectCli } from './helpers/object-cli-rpc.js'
import { motePresenceSourceId } from '../src/mote/preferences.js'
import { agentMuxModuleSkill } from '../src/agentmux-cli-module-skills.js'
import { parseUserContextParams, parseUserContextResult, type UserContextChannel } from '../src/user-context.js'
import type { ContinuousProgressLoop } from '../src/continuous-progress-scheduler.js'

const closes: Array<() => unknown> = []
afterEach(async () => { for (const close of closes.splice(0).reverse()) await close() })
const ref = { subscriptionId: 'project-1' }
const source = { adapterId:'example',accountId:'alice',channelId:'room' }
const op = { ...ref, operationId:'approve-1' }

it('real local CLI, authenticated Main, original role and schedule occurrence use the same subscription and action receipt',async () => {
  const f = await createMoteInputFixture()
  closes.push(f.close)
  const target = { spaceId:f.graph.spaces[0]!.spaceId,zoneId:f.graph.bindings[0]!.zoneId,
    expectedResource:{ hostId:'local',workspaceId:'__scratch__',workspacePath:join(f.root,'scratch') } }
  const configurationPath = join(f.root,'configuration.json')
  const content = createHostContent({ configurationPath, spatial:f.spatial, storage:new AgentMuxNotesStorage(join(f.root,'notes-location.json'),join(f.root,'notes')) })
  const main = createHostMoteMainReader({configurationPath, spatial:f.spatial,files:content.files!})
  const original = await main.readCurrentMoteMain(target)
  const collect = vi.fn<UserContextChannel['collect']>().mockResolvedValue({events:[{ id:'external',kind:'text',senderId:'person',at:100,text:'new fact' }],more:false,cursor:'1'})
  const send = vi.fn<UserContextChannel['send']>(async (_source,_approval,current) => { await current(); return {messageId:'platform'} })
  const member = createHostMoteMembership(f.spatial)
  let external = false
  const context = createHostUserContext({path:join(f.root,'user-context.sqlite'),configurationPath,main,channels:[{adapterId:'example',collect,send}],
    services:async () => ({assertOwnAgent:async (home,caller) => {
      if (external || !await member(home,{hostId:caller.agentHostId!,agentSessionId:caller.actor.id})) throw new Error('external audience')
    }}) })
  closes.push(()=>context.close())
  const server = new AgentMuxControlServer({socketPath:join(f.root,'context.sock'),coreClients:f.coreClients,userContext:context.owner})
  await server.start(); closes.push(()=>server.stop())
  const endpoint = {transport:'unix' as const,path:server.path}
  const rpc = await connectAgentMuxRpc({ endpoint })
  closes.push(()=>rpc.dispose())
  const asMain = await connectAgentMuxRpc({ endpoint,credentials:{agentSessionId:'primary',capability:f.capability} })
  closes.push(()=>asMain.dispose())
  const cli = async (action:string,input:unknown,agent=false) => {
    const env = objectCliEnvironment(f.root,agent ? { AGENTMUX_AGENT_SESSION_ID:'primary',AGENTMUX_AGENT_CAPABILITY:f.capability } : {})
    const r = await runCompiledObjectCli(['--endpoint','unix:'+server.path,'context',action,'--input','-'],env,JSON.stringify(input),30000)
    expect(r.code,r.stdout+r.stderr).toBe(0)
    return JSON.parse(r.stdout).result
  }
  const grant = { ...ref,target,source,userId:'local' as const }
  await expect(asMain.call('context.subscribe',grant)).rejects.toThrow()
  expect((await cli('subscribe',grant)).source).toEqual(source)
  const managedSource = {sourceId:motePresenceSourceId(original.identity!),revision:original.roleRevision!}
  const loop = { managedSource,status:'active',agentSessionId:'primary',hostId:'local',lastOutcome:'sent',
    lastInputRef:{managedSource,inputKey:{agentSessionId:'primary',submissionId:'tick-1'}} } as ContinuousProgressLoop
  await context.heartbeat(target,{ ...loop,lastOutcome:'unknown' })
  await context.heartbeat(target,{ ...loop,agentSessionId:'stranger' })
  expect(collect).not.toHaveBeenCalled()
  await context.heartbeat(target,loop)
  await context.heartbeat(target,loop)
  expect(collect).toHaveBeenCalledTimes(1)
  const page = await cli('events',ref,true)
  expect(page.events).toMatchObject([{id:'external',text:'new fact'}])
  const read = { ...ref,sequence:page.events[0].sequence }
  expect((await asMain.call('context.read',read)).source).toEqual(source)
  expect((await asMain.call('context.review',read)).pending).toBe(false)
  external = true
  await expect(asMain.call('context.events',ref)).rejects.toThrow()
  external = false
  const approval = {...op,source,text:'reply'}
  await expect(asMain.call('context.approve',approval)).rejects.toThrow()
  await rpc.call('context.approve',approval)
  expect((await cli('send',op,true)).messageId).toBe('platform')
  expect((await asMain.call('context.send',op)).status).toBe('sent')
  expect(send).toHaveBeenCalledTimes(1)
  await rpc.call('context.revoke',ref)
  await expect(asMain.call('context.events',ref)).rejects.toThrow()
  expect((await rpc.call('context.inspect',op)).messageId).toBe('platform')
},90000)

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
