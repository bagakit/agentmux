import { fixturePath } from './helpers/fixture-values.js'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentMuxClient } from '../src/client.js'
import { AgentProviderRegistry, type AgentProviderHookActivationContext } from '../src/agent-provider.js'
import { AgentManagedHookInstaller } from '../src/managed-hook-installer.js'
import { AgentMuxMemoryAgentSessionStore } from '../src/agent-session-store.js'
import { withAppServerNativeRead } from '../src/providers/app-server.js'
import { CODEX_HOOK_SOURCE_PATH } from '@agentmux/providers/codex/launch-hooks'
import { codexManagedHooks, inspectCodexHookActivation } from '../src/providers/codex-hook-services.js'

let root: string, client: AgentMuxClient
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'amx-hook-activation-')))
  vi.stubEnv('HOME', root)
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(root, 'private-claude'))
  vi.stubEnv('AGENTMUX_STATE_DIRECTORY', join(root, 'state'))
  client = new AgentMuxClient({ hookInstaller: new AgentManagedHookInstaller(join(root, 'receipts')), store: new AgentMuxMemoryAgentSessionStore() })
})
afterEach(async () => { await client.dispose(); vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }) })

async function nativeFixture(mode = 'normal') {
  const hooks: Record<string, unknown>[] = []
  for (const [event, groups] of Object.entries(codexManagedHooks())) {
    for (const group of groups) for (const hook of group.hooks) hooks.push({ source: 'sessionFlags', sourcePath: CODEX_HOOK_SOURCE_PATH,
      handlerType: 'command', eventName: event[0]!.toLowerCase() + event.slice(1), command: hook.command,
      matcher: group.matcher ?? null, timeoutSec: hook.timeout, async: false, enabled: true, currentHash: 'synthetic-native-hash', trustStatus: 'trusted' })
  }
  expect(hooks.length).toBeGreaterThan(0)
  const result = { data: [{ cwd: root, hooks, errors: [] as string[], warnings: [] as string[] }] }
  const responses = join(root, 'responses.json'), requests = join(root, 'requests.jsonl'), pids = join(root, 'pids.jsonl'), script = join(root, 'native.mjs')
  await writeFile(responses, JSON.stringify(result))
  await writeFile(script, `
import { appendFileSync, readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
appendFileSync(process.env.HOOK_PIDS, JSON.stringify({pid:process.pid,cwd:process.cwd(),home:process.env.CODEX_HOME,args:process.argv.slice(2)})+'\\n')
const input=createInterface({input:process.stdin})
input.on('line',line=>{
 const call=JSON.parse(line);appendFileSync(process.env.HOOK_REQUESTS,JSON.stringify(call)+'\\n')
 if(call.method==='initialize'&&process.env.HOOK_MODE==='invalid-utf8') process.stdout.write(Buffer.concat([Buffer.from('{"id":'+call.id+',"result":{"userAgent":"'),Buffer.from([255]),Buffer.from('"}}\\n')]))
 else if(call.method==='initialize') process.stdout.write(JSON.stringify({id:call.id,result:{userAgent:'synthetic-private-native'}})+'\\n')
 else if(call.method==='hooks/list') {
  if(process.env.HOOK_MODE==='pending') return
  if(process.env.HOOK_MODE==='stderr-large') process.stderr.write('x'.repeat(4*1024*1024+1))
  if(process.env.HOOK_MODE==='wrong-id') {process.stdout.write(JSON.stringify({id:999,result:{}})+'\\n');return}
  if(process.env.HOOK_MODE==='nonzero') process.exitCode=1
  process.stdout.write(JSON.stringify({id:call.id,result:JSON.parse(readFileSync(process.env.HOOK_RESPONSES,'utf8'))})+'\\n')
 } else if(call.id) process.stdout.write(JSON.stringify({id:call.id,result:{}})+'\\n')
})
`)
  const options = { workspacePath: root, command: '  ' + process.execPath + '  ', args: [script, 'configured-arg'],
    env: { CODEX_HOME: join(root, 'private-codex'), HOOK_MODE: mode, HOOK_RESPONSES: responses, HOOK_REQUESTS: requests, HOOK_PIDS: pids } }
  const calls = async () => (await readFile(requests, 'utf8')).trim().split('\n').map(line => JSON.parse(line)) as {method: string; params?: unknown}[]
  const assertCleanup = async (expectedHookFlags = 9) => {
    const helpers = (await readFile(pids, 'utf8')).trim().split('\n').map(line => JSON.parse(line)) as {pid:number;cwd:string;home:string;args:string[]}[]
    expect(helpers.length).toBeGreaterThan(0)
    for (const helper of helpers) {
      expect(helper).toMatchObject({cwd:root,home:options.env.CODEX_HOME})
      expect(helper.args[0]).toBe('configured-arg')
      expect(helper.args.slice(-6)).toEqual(['-s','read-only','-a','never','app-server','--stdio'])
      expect(helper.args.filter(value => value.startsWith('hooks.'))).toHaveLength(expectedHookFlags)
      await vi.waitFor(() => expect(() => process.kill(helper.pid, 0)).toThrowError(/ESRCH/), {timeout:4000,interval:10})
    }
  }
  return { hooks, result, options, calls, assertCleanup, args: async () => JSON.parse(await readFile(pids,'utf8')).args as string[], update: async () => writeFile(responses, JSON.stringify(result)) }
}

describe('native Hook activation through public scoped Core API', () => {
  it('keeps explicit environment unsets while inspecting the actual next launch flags', async () => {
    vi.stubEnv('CODEX_HOME', '/private/inherited-unrelated-codex')
    const provider = new AgentProviderRegistry().get('codex')
    let observed: AgentProviderHookActivationContext | undefined
    const other = new AgentMuxClient({ providers: [{ ...provider, inspectHookActivation: async context => {
      observed = context
      return { active: true, code: 'PRIVATE_NATIVE_CURRENT', action: null }
    } }], store: new AgentMuxMemoryAgentSessionStore() })
    try {
      expect(await other.inspectManagedHooks('codex', { workspacePath: root, env: { CODEX_HOME: undefined } }))
        .toMatchObject({ status: 'installed', code: 'PRIVATE_NATIVE_CURRENT', targets: [] })
      expect(observed).toBeDefined()
      expect(Object.hasOwn(observed!.env, 'CODEX_HOME')).toBe(true)
      expect(observed!.env.CODEX_HOME).toBeUndefined()
      expect(observed!.args).toContain('--dangerously-bypass-hook-trust')
      expect(observed!.args.filter(value => value.startsWith('hooks.'))).toHaveLength(9)
    } finally { await other.dispose(); vi.unstubAllEnvs() }
  })

  it('confirms exact generated source, event, command, matcher and timeout through a private read-only native helper', async () => {
    const fixture = await nativeFixture()
    const controls = [vi.spyOn(client, 'connect'), vi.spyOn(client, 'createAgent'), vi.spyOn(client, 'stopAgent')]
    const result = await client.inspectManagedHooks('codex', fixture.options)
    expect(result).toMatchObject({ status: 'installed', code: 'HOOK_NATIVE_CURRENT_AND_TRUSTED', workspacePath: root,
      targets: [] })
    expect((await fixture.calls()).map(call=>call.method)).toEqual(['initialize','initialized','hooks/list'])
    expect((await fixture.calls())[2]!.params).toEqual({cwds:[root]})
    for (const control of controls) expect(control).not.toHaveBeenCalled()
    await fixture.assertCleanup()
  })

  it.each([
    ['--sandbox', 'read-only', '--ask-for-approval', 'never'],
    ['--sandbox=danger-full-access', '--ask-for-approval=on-request'],
    ['-s', 'workspace-write', '-a', 'on-request'],
    ['-sread-only', '-a=never', '-s=danger-full-access', '-aon-request'],
    ['--yolo', '--approve-for-me', '--dangerously-bypass-approvals-and-sandbox'],
    ['-c', 'sandbox_mode="danger-full-access"', '--config=approval_policy="on-request"']
  ].map(policy => ({ policy })))('keeps the private reader read-only for $policy without changing the Executor', async ({ policy }) => {
    const f = await nativeFixture()
    const original = ['--model', '--sandbox', '-c', 'model="--yolo"', '--profile', '-anever', '--cd', '--']
    const args = [...f.options.args, ...policy, ...original]
    const inspected = await client.inspectManagedHooks('codex', { ...f.options, args: Object.freeze(args) })
    expect(inspected).toMatchObject({ status: 'installed', code: 'HOOK_NATIVE_CURRENT_AND_TRUSTED' })
    const launch = new AgentProviderRegistry().get('codex').buildLaunch({ workspacePath: root, prompt: '', args: original, env: {} })
    expect(await f.args()).toEqual(['configured-arg', ...launch.args,
      '-c', 'sandbox_mode="read-only"', '-c', 'approval_policy="never"', '-s', 'read-only', '-a', 'never', 'app-server', '--stdio'])
    expect(args).toEqual([...f.options.args, ...policy, ...original])
    await f.assertCleanup()
  })

  it('retains the literal argument footer outside the private reader options', async () => {
    const f = await nativeFixture()
    const footer = ['--', '--sandbox', 'workspace-write', '-aon-request', '--yolo']
    await withAppServerNativeRead({ ...f.options, command: process.execPath, args: [...f.options.args, '-sread-only', ...footer],
      signal: new AbortController().signal }, 'history', async () => {})
    expect(await f.args()).toEqual(['configured-arg', '-c', 'sandbox_mode="read-only"', '-c', 'approval_policy="never"',
      '-s', 'read-only', '-a', 'never', 'app-server', '--stdio', ...footer])
  })

  it.each(['sourcePath','source','handlerType','eventName','command','matcher','timeoutSec','async','omitted','duplicate'] as const)('rejects native %s mismatch instead of counting enabled unrelated Hooks as installed', async field => {
    const fixture = await nativeFixture()
    if (field === 'omitted') fixture.hooks.pop()
    else if (field === 'duplicate') fixture.hooks.push({...fixture.hooks[0]})
    else fixture.hooks[0]![field] = field === 'timeoutSec' ? 999 : field === 'async' ? true : 'foreign-native-value'
    await fixture.update()
    const result = await client.inspectManagedHooks('codex', fixture.options)
    expect(result).toMatchObject({status:'partial',code:'HOOK_NATIVE_DEFINITIONS_UNCONFIRMED'})
    expect(result.targets).toEqual([])
    expect(JSON.stringify(result)).not.toContain('foreign-native-value')
    await fixture.assertCleanup()
  })

  it.each(['untrusted','stale','disabled','feature-off','invalid-enabled','invalid-hash','errors','wrong-cwd'] as const)('honestly exposes native %s while retaining current disk facts', async mode => {
    const fixture = await nativeFixture()
    if(mode==='untrusted'||mode==='stale') fixture.hooks[0]!.trustStatus=mode
    if(mode==='disabled') fixture.hooks[0]!.enabled=false
    if(mode==='feature-off') fixture.hooks.splice(0)
    if(mode==='invalid-enabled') fixture.hooks[0]!.enabled='true'
    if(mode==='invalid-hash') fixture.hooks[0]!.currentHash=''
    if(mode==='errors') fixture.result.data[0]!.errors.push('private-native-secret')
    if(mode==='wrong-cwd') fixture.result.data[0]!.cwd=fixturePath("other-private-scope")
    await fixture.update()
    const result=await client.inspectManagedHooks('codex',fixture.options)
    expect(result.status).toBe(mode==='untrusted'?'installed':mode.startsWith('invalid')||mode==='errors'||mode==='wrong-cwd'?'error':'partial')
    expect(result.code).toBe(mode==='untrusted'?'HOOK_NATIVE_CURRENT_AND_TRUSTED':mode==='stale'?'HOOK_NATIVE_TRUST_UNCONFIRMED':mode==='disabled'?'HOOK_NATIVE_DISABLED'
      :mode==='feature-off'?'HOOK_NATIVE_DEFINITIONS_UNCONFIRMED':'HOOK_ACTIVATION_CHECK_FAILED')
    expect(result.targets).toEqual([])
    expect(JSON.stringify(result)).not.toContain('private-native-secret')
    await fixture.assertCleanup()
  })

  it('requires an actual bypass flag before accepting untrusted session declarations', async () => {
    const fixture = await nativeFixture()
    for (const hook of fixture.hooks) hook.trustStatus = 'untrusted'
    await fixture.update()
    expect(await inspectCodexHookActivation({ ...fixture.options, command: process.execPath,
      signal: new AbortController().signal }))
      .toMatchObject({ active: false, code: 'HOOK_NATIVE_TRUST_UNCONFIRMED' })
    await fixture.assertCleanup()
  })

  it.each(['invalid-utf8','stderr-large','wrong-id','nonzero'])('isolates %s read failure and reaps only its helper',async mode=>{
    const fixture=await nativeFixture(mode)
    expect(await client.inspectManagedHooks('codex',fixture.options)).toMatchObject({status:'error',code:'HOOK_ACTIVATION_CHECK_FAILED'})
    await fixture.assertCleanup()
  })

  it('runs one private native check per concurrent launch scope and observes changes on the next check', async () => {
    const fixture = await nativeFixture()
    const inspect = () => client.inspectManagedHooks('codex', fixture.options)
    const reads = [inspect(), inspect(), inspect(), inspect()]
    const unrelated = client.inspectManagedHooks('codex', { ...fixture.options, env: { ...fixture.options.env, HOOK_MODE: 'wrong-id' } })
    expect((await Promise.all([...reads, unrelated])).map(result => result.code)).toEqual([
      ...Array(4).fill('HOOK_NATIVE_CURRENT_AND_TRUSTED'), 'HOOK_ACTIVATION_CHECK_FAILED'
    ])
    expect((await fixture.calls()).filter(call => call.method === 'hooks/list')).toHaveLength(2)
    fixture.hooks[0]!.enabled = false
    await fixture.update()
    expect(await inspect()).toMatchObject({ status: 'partial', code: 'HOOK_NATIVE_DISABLED' })
    expect((await fixture.calls()).filter(call => call.method === 'hooks/list')).toHaveLength(3)
    await fixture.assertCleanup()
  })

  it('keeps original launch arguments independent even when the environment matches', async () => {
    const fixture = await nativeFixture()
    const inspect = (profile: string) => client.inspectManagedHooks('codex', {
      ...fixture.options, args: [...fixture.options.args, '--profile', profile]
    })
    const results = await Promise.all([inspect('a'), inspect('b'), inspect('a')])
    expect(results.map(result => result.status)).toEqual(['installed', 'installed', 'installed'])
    expect((await fixture.calls()).filter(call => call.method === 'hooks/list')).toHaveLength(2)
    await fixture.assertCleanup()
  })

  it('shares read admission and disconnect cancellation without touching Agent lifecycle',async()=>{
    const fixture=await nativeFixture('pending')
    const inspect = (scope: string) => client.inspectManagedHooks('codex', {
      ...fixture.options, env: { ...fixture.options.env, HOOK_SCOPE: scope }
    })
    const reads = [inspect('a'), inspect('a'), inspect('b'), inspect('c'), inspect('d')]
    await vi.waitFor(async () => expect((await fixture.calls()).filter(call => call.method === 'hooks/list')).toHaveLength(4))
    // A later inspection must not join a check that already read its launch settings.
    expect(await inspect('a')).toMatchObject({ status: 'error', code: 'AGENT_HOOK_READ_BUSY' })
    client.disconnect()
    expect((await Promise.all(reads)).map(result => result.code)).toEqual(Array(5).fill('AGENT_HOOK_READ_CANCELLED'))
    await fixture.assertCleanup()
    await client.dispose()
    expect(await client.inspectManagedHooks('codex',fixture.options)).toMatchObject({status:'error',code:'AGENT_HOOK_READ_CANCELLED'})
  })

  it('shares a runtime method allowlist which cannot send a thread or trust mutation',async()=>{
    const fixture=await nativeFixture()
    await expect(withAppServerNativeRead({...fixture.options,command:process.execPath,signal:new AbortController().signal},'hooks', request=>
      request('turn/start' as 'hooks/list',{}))).rejects.toMatchObject({code:'INVALID_AGENT_HOOK_RESPONSE'})
    expect((await fixture.calls()).map(call=>call.method)).toEqual(['initialize','initialized'])
    await fixture.assertCleanup(0)
  })

  it('bounds a Provider which ignores cancellation, retains its live slots and recovers admission only after real settlement', async () => {
    vi.useFakeTimers()
    const completions: Array<(value: {active:boolean;code:string;action:null}) => void> = []
    const base = new AgentProviderRegistry().get('claude')
    const activation = vi.fn((_context: AgentProviderHookActivationContext) => new Promise<{active:boolean;code:string;action:null}>(resolve => completions.push(resolve)))
    const installer = new AgentManagedHookInstaller(join(root,'receipts'))
    const other = new AgentMuxClient({ providers:[{...base,inspectHookActivation:activation}],hookInstaller:installer,store:new AgentMuxMemoryAgentSessionStore() })
    await installer.ensure((new AgentProviderRegistry().get('claude').planManagedHooks?.({ workspacePath: root, env: {} }) ?? null)!)
    const controls = [vi.spyOn(other,'connect'),vi.spyOn(other,'createAgent'),vi.spyOn(other,'stopAgent')]
    try {
      const reads = [0,1,2,3].map(()=>other.inspectManagedHooks('claude',{workspacePath:root}))
      let returned = false
      const completed = Promise.all(reads).then(results => { returned = true; return results })
      await vi.waitFor(()=>expect(activation).toHaveBeenCalledTimes(4))
      await vi.advanceTimersByTimeAsync(10_000)
      expect(returned).toBe(true)
      expect((await completed).map(result=>[result.status,result.code])).toEqual([
        ['error','AGENT_HOOK_READ_TIMEOUT'],['error','AGENT_HOOK_READ_TIMEOUT'],['error','AGENT_HOOK_READ_TIMEOUT'],['error','AGENT_HOOK_READ_TIMEOUT']
      ])
      let blockedReturned = false
      const blocked = other.inspectManagedHooks('claude',{workspacePath:root}).then(result => { blockedReturned = true; return result })
      await vi.waitFor(() => expect(blockedReturned || activation.mock.calls.length > 4).toBe(true))
      await vi.advanceTimersByTimeAsync(10_000)
      expect(await blocked).toMatchObject({status:'error',code:'AGENT_HOOK_READ_BUSY'})
      expect(activation).toHaveBeenCalledTimes(4)
      completions[0]!({active:true,code:'PRIVATE_CURRENT',action:null})
      await Promise.resolve()
      const fresh = other.inspectManagedHooks('claude',{workspacePath:root})
      await vi.waitFor(()=>expect(activation).toHaveBeenCalledTimes(5))
      completions[4]!({active:true,code:'PRIVATE_CURRENT',action:null})
      expect(await fresh).toMatchObject({status:'installed',code:'PRIVATE_CURRENT'})
      for (const control of controls) expect(control).not.toHaveBeenCalled()
    } finally {
      for (const complete of completions) complete({active:true,code:'PRIVATE_CURRENT',action:null})
      await other.dispose();vi.useRealTimers()
    }
  })

  it.each([['claude','disableAllHooks'],['droid','hooksDisabled']] as const)('reads %s native disabled flag from the same scoped target',async(providerId,key)=>{
    const env=providerId==='droid'?{FACTORY_HOME_OVERRIDE:root}:{}
    const plan=(new AgentProviderRegistry().get(providerId).planManagedHooks?.({ workspacePath: root, env: env }) ?? null)!
    await new AgentManagedHookInstaller(join(root,'receipts')).ensure(plan)
    const path=providerId==='claude'?join(root,'.claude','settings.json'):plan.mutations[0]!.path
    if(providerId==='claude'){await mkdir(join(root,'.claude'),{recursive:true});await writeFile(path,'{}')}
    const parsed=JSON.parse(await readFile(path,'utf8'))
    parsed[key]=true;await writeFile(path,JSON.stringify(parsed))
    expect(await client.inspectManagedHooks(providerId,{workspacePath:root,env})).toMatchObject({status:'partial',code:'HOOK_CONFIGURATION_DISABLED'})
    parsed[key]=false;await writeFile(path,JSON.stringify(parsed))
    expect(await client.inspectManagedHooks(providerId,{workspacePath:root,env})).toMatchObject({status:'installed'})
    parsed[key]='true';await writeFile(path,JSON.stringify(parsed))
    expect(await client.inspectManagedHooks(providerId,{workspacePath:root,env})).toMatchObject({status:'error'})
  })
})
