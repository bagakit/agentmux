import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import { AutomationRuntime } from '@agentmux/automation/runtime'
import { AgentMuxControlServer, type UserContextChannel } from '@agentmux/core'
import { objectCliEnvironment, runCompiledObjectCli } from '../../../packages/core/test/helpers/object-cli-rpc.js'
import { rpcOwnerFixture } from '../../../packages/core/test/helpers/public-rpc-owner.js'
import type { HookDestination } from '../src/automation-hook-runner.js'
import { PersonalChecks } from '../src/context/human/checks.js'
import { fixture, person, ref, source, target } from './helpers/context-heartbeat.js'

it('previews the saved reaction through the compiled CLI and Unix RPC without polling or changing the reopened Host', async () => {
  const registry = await rpcOwnerFixture(['private'])
  vi.stubEnv('HOME', registry.root)
  try {
    // Only the explicit poll below may collect a page. CLI startup time cannot advance the fixture.
    const runtime = new AutomationRuntime()
    const wake = vi.spyOn(runtime, 'wake').mockImplementation(() => {})
    const check = vi.spyOn(PersonalChecks.prototype, 'wake').mockImplementation(() => {})
    const collect = vi.fn<UserContextChannel['collect']>()
    const reactionEvents = vi.fn<NonNullable<UserContextChannel['reactionEvents']>>()
    const dispatch = vi.fn<HookDestination['threads']['dispatch']>()
    const f = fixture(true, source.accountId, undefined, [{
      adapterId:source.adapterId, account:async () => source.accountId, selfSenderId:() => 'native-self',
      capabilities:['automation','history'], automationEvents:['reaction'], collect, reactionEvents
    }], runtime)
    const destination:HookDestination = {
      threads:{ dispatch, validateDestination:vi.fn(), isDispatching:() => false,
        inspectOccurrence:vi.fn(), reconcileOccurrence:vi.fn(), readHistory:vi.fn() },
      resource:async () => ({ path:target.expectedResource.workspacePath })
    }
    f.host.runner.start(destination)
    await f.grant()
    await f.host.owner.call('context.source', {source,enabled:true,continuous:true,retention:'full'}, person)
    const address = {target,...ref}
    await f.host.automationHooks.call('automation.hook', {...address,enabled:true,rule:{
      event:'reaction', destination:{kind:'mote'}, revision:0, debounceMs:30_000, maxWaitMs:60_000,
      prompt:'Review privately.', triage:{followUpMs:0,shortcuts:[{key:'STAR',prompt:'Take notes.'}]}
    }}, person)
    const at = Date.now()
    collect.mockResolvedValueOnce({cursor:'first',more:false,events:[
      {id:'original',kind:'text',at,senderId:'writer',text:'Private original body',automationEvent:'group'}
    ]})
    reactionEvents.mockResolvedValueOnce({cursor:null,more:false,events:[
      {id:'click',parentId:'original',kind:'other',at,senderId:'native-self',text:'',automationEvent:'reaction',automationKey:'STAR'}
    ]})
    await f.host.runner.poll()
    f.reopen()
    f.host.runner.start(destination)
    const history = await f.history()
    expect(history.events).toMatchObject([{execution:{event:'reaction',status:'pending'}}])
    const [receipt] = history.events
    const calls = vi.spyOn(f.host.automationHooks, 'call')
    const server = new AgentMuxControlServer({
      socketPath:join(registry.root,'h.sock'), coreClients:registry.coreClients, automationHooks:f.host.automationHooks
    })
    const db = new DatabaseSync(f.path,{readOnly:true})
    try {
      await server.start()
      wake.mockClear()
      check.mockClear()
      const version = () => db.prepare('PRAGMA data_version').get()
      const before = version()
      const preview = (key:string, agent=false) => runCompiledObjectCli(
        ['--endpoint','unix:'+server.path,'automation','hooks','--input','-'],
        // Keep Node's experimental SQLite warning out of the CLI's JSON error stream.
        objectCliEnvironment(registry.root, {NODE_NO_WARNINGS:'1', ...(agent && {
          AGENTMUX_AGENT_SESSION_ID:registry.credentials.agentSessionId, AGENTMUX_AGENT_CAPABILITY:registry.capability
        })}),
        JSON.stringify({...address,preview:{event:'reaction',key}})
      )
      for (const [key,outcome] of [['STAR','match'],['star','unlisted-key']] as const) {
        const result = await preview(key)
        expect(result.code,result.stdout+result.stderr).toBe(0)
        expect(JSON.parse(result.stdout).result).toMatchObject({hooks:[{...ref,source}],next:null,preview:{
          outcome,ruleEvent:'reaction',latest:{at,key:'STAR',reason:'matched',revision:1,
            receiptId:receipt!.id,sequence:receipt!.through,execution:receipt!.execution}
        }})
        expect(result.stdout+result.stderr).not.toContain('Private original body')
        expect(version(),key).toEqual(before)
      }
      const denied = await preview('STAR',true)
      expect(denied.code).not.toBe(0)
      expect(JSON.parse(denied.stderr).error.code).toBe('CONTROL_PERMISSION_DENIED')
      expect(calls.mock.calls.map(([method,input]) => [method,input])).toEqual(['STAR','star'].map(key =>
        ['automation.hooks',{...address,preview:{event:'reaction',key}}]))
      expect(version()).toEqual(before)
      expect(await f.history()).toEqual(history)
      expect(wake).not.toHaveBeenCalled()
      expect(check).not.toHaveBeenCalled()
      expect(collect).toHaveBeenCalledOnce()
      expect(reactionEvents).toHaveBeenCalledOnce()
      expect(dispatch).not.toHaveBeenCalled()
    } finally {
      db.close()
      await server.stop()
    }
  } finally {
    await registry.close()
  }
}, 60_000)
