import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { appendFile, copyFile, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { createConnection } from 'node:net'
import { build } from 'esbuild'
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest'
import { parseTerminalFrontendObservation, type AgentTerminalFrontendObservation } from '../src/agent-terminal-frontend.js'
import { prepareCodexManagedLaunch, prepareCodexNativeInput } from '../src/providers/codex-native-input.js'
import { codexFrontendSocketPath, openCodexFrontendControl, observeCodexTerminalFrontend, reconnectCodexTerminalFrontend,
  CODEX_NATIVE_TOKEN_ENV, CODEX_ACTOR_ID_ENV, CODEX_ACTOR_LIFECYCLE_ENV } from '../src/providers/codex-managed-frontend.js'
import type { CodexManagedRunPlan } from '@agentmux/providers/codex/input-protocol'

const cleanups: Array<() => Promise<unknown>> = []
let root: string, worker: string
const sid = '00000000-0000-4000-8000-000000000001'
const mutations: Record<string, [string, string]> = {
  'skip-output-filter': ['let optOutNotificationMethods = plan.optOutNotificationMethods', 'let optOutNotificationMethods = undefined'],
  'reject-optional-filter': ['optOutNotificationMethods = undefined', 'throw error'],
  'keep-stale-preflight-step': ["setInitialization({ ...initialization, failure: { ...initialization.failure, step: initializationStep } })", 'void initializationStep'],
  'deadline-preflight': ["connection.request('account/read', { refreshToken: false }, { retainPending: true })", "connection.request('account/read', { refreshToken: false })"],
  'drop-preflight-retry': ['if (nativeRequested || !live()) return Promise.resolve()', "if (initialization.phase === 'failed' || nativeRequested || !live()) return Promise.resolve()"],
  'exhaust-preflight-retry': ['error.code !== -32603 || !live()', 'error.code !== -32603 || backoff !== PREFLIGHT_RETRY_INITIAL_MS || !live()'],
  'skip-preflight-backoff': ['await delay(backoff * (0.5 + Math.random() * 0.5), undefined, { signal: lifetime.signal })', 'await Promise.resolve()'],
  'repeat-unknown': ['if (nativeRequested || !live()) return Promise.resolve()', 'if (!live()) return Promise.resolve()'],
  'rebind-unowned-birth': ['if (candidate.processId === server.pid) witness = undefined', 'witness = undefined'],
  'retain-missed-birth': ['if (candidate.processId === server.pid) witness = undefined', ''],
  'drop-settled-resume': ['if (plan.resume && error instanceof JSONRPCErrorException && [-32600, -32602].includes(error.code)) nativeRequested = false', 'if (false) nativeRequested = false'],
  'repeat-rejected-start': ['plan.resume && error instanceof JSONRPCErrorException', 'error instanceof JSONRPCErrorException'],
  'repeat-unknown-resume': ['error instanceof JSONRPCErrorException && [-32600, -32602].includes(error.code)', 'error instanceof Error'],
  'accept-old-frontend': ['frontend.frontendId === expectedId', 'true'],
  'carry-input': ["['resume', target.sessionId, ...plan.frontendArgs], frontendId", "['resume', target.sessionId, ...plan.frontendArgs, 'UNAUTHORIZED_INITIAL_INPUT'], frontendId"],
  'ignore-native-policy': ['expected.approvalPolicy !== undefined && prepared.approvalPolicy !== expected.approvalPolicy ||', ''],
  'drop-authentication-blocker': ['if (account?.requiresOpenaiAuth === true && account.account === null) initializationBlocker = {', 'if (false) initializationBlocker = {']
}
const rpcMutations: Record<string, [string, string]> = {
  'deadline-initialize': ['options?.retainPendingInitialization ? { retainPending: true } : undefined', 'undefined']
}
beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'amux-initialization-')))
  const workerDirectory = join(root, 'worker')
  await mkdir(workerDirectory)
  await symlink(new URL('../dist', import.meta.url), join(root, 'dist'), 'dir')
  worker = join(workerDirectory, 'worker.mjs')
  await build({ entryPoints: [new URL('../src/providers/codex-managed-run.ts', import.meta.url).pathname], outfile: worker,
    bundle: true, platform: 'node', format: 'esm', target: 'node24',
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
    plugins: [{ name: 'bounded-observer-clock', setup(builder) {
      builder.onLoad({ filter: /codex-(managed-run|native-rpc)\.ts$/ }, async ({ path }) => {
        const original = await readFile(path, 'utf8')
        // Shorten local clocks without changing the protocol or backoff shape.
        let contents = original.replace('const INITIALIZATION_OBSERVATION_MS = 8_000', 'const INITIALIZATION_OBSERVATION_MS = 1000')
          .replace('const PREFLIGHT_RETRY_INITIAL_MS = 2_000', 'const PREFLIGHT_RETRY_INITIAL_MS = 400')
          .replace('const PREFLIGHT_RETRY_MAX_MS = 30_000', 'const PREFLIGHT_RETRY_MAX_MS = 800')
        const mutation = process.env.AGENTMUX_CODEX_INITIALIZATION_MUTATION
        const change = mutation ? (path.endsWith('codex-managed-run.ts') ? mutations : rpcMutations)[mutation] : undefined
        if (mutation && !mutations[mutation] && !rpcMutations[mutation]) throw new Error('Unknown initialization mutation: ' + mutation)
        if (change) {
          if (contents.split(change[0]).length !== 2) throw new Error('Initialization mutation must match one original implementation site: ' + mutation)
          contents = contents.replace(change[0], change[1])
        }
        if (process.env.AGENTMUX_CODEX_INITIALIZATION_LOADED) await appendFile(process.env.AGENTMUX_CODEX_INITIALIZATION_LOADED,
          JSON.stringify({ path, mutation: change ? mutation : null, originalSHA256: createHash('sha256').update(original).digest('hex'),
            loadedSHA256: createHash('sha256').update(contents).digest('hex') }) + '\n')
        return { loader: 'ts', contents }
      })
    } }] })
})
afterEach(async () => {
  const errors: unknown[] = []
  for (const close of cleanups.splice(0).reverse()) { try { await close() } catch (error) { errors.push(error) } }
  if (errors.length) throw new AggregateError(errors, 'Private initialization cleanup failed')
})
afterAll(async () => { if (root) await rm(root, { recursive: true, force: true }) })
async function rows(path: string): Promise<any[]> { return await readFile(path, 'utf8').then(text => text.trim().split('\n').filter(Boolean).map(line => JSON.parse(line)), () => []) }

async function fixture(options: { notificationFilter?: 'accepted' | 'rejected'; steer?: false; holdListener?: boolean; worker?: string; launcher?: boolean; accountFailure?: boolean; accountInternalErrors?: number; authRequired?: boolean; readGate?: 'initialize' | 'account/read'; nativeGate?: boolean; nativeError?: boolean;
  settledError?: -32600 | -32602; extraListener?: boolean; postLoad?: boolean; transportClose?: boolean; wrongPolicy?: boolean; wrongTarget?: boolean; malformed?: boolean; resume?: boolean } = {}) {
  const directory = await realpath(await mkdtemp(join(root, 'case-')))
  const executable = join(directory, 'native'), log = join(directory, 'rpc.jsonl'), events = join(directory, 'frontends.jsonl'), heartbeat = join(directory, 'heartbeat.json')
  const fail = join(directory, 'account-failure'), gate = join(directory, 'native-gate'), readGate = join(directory, 'read-gate'), rejected = join(directory, 'native-rejected'), loaded = join(directory, 'loaded.json')
  if (options.accountFailure || options.authRequired) await writeFile(fail, 'private preflight error')
  if (options.nativeGate) await writeFile(gate, 'hold original response')
  const connectionGate = join(directory, 'connection-gate')
  if (options.readGate) await writeFile(readGate, 'hold original read response')
  if (options.holdListener || options.readGate === 'account/read') await writeFile(connectionGate, 'hold connection before the original preflight')
  if (options.settledError) await writeFile(rejected, 'settled original response error')
  await writeFile(executable, `#!/usr/bin/env node
const {createRequire}=require('node:module');const {WebSocketServer}=createRequire(${JSON.stringify(import.meta.url)} )(${JSON.stringify(createRequire(import.meta.url).resolve('ws'))});
const {appendFileSync,existsSync,renameSync,writeFileSync}=require('node:fs');const args=process.argv.slice(2);
require(${JSON.stringify(createRequire(import.meta.url).resolve('./fixtures/codex-launch-protocol.cjs'))})
if(args.includes('--version')){console.log('codex-cli 0.163.0');process.exit(0)}
if(args.includes('app-server')&&${Boolean(options.launcher)}&&!args.includes('--child')){
 const child = require('node:child_process').spawn(process.execPath,[__filename,...args,'--child'],{stdio:'inherit'});
 process.once('SIGTERM',()=>child.kill('SIGTERM'));
 child.once('exit',()=>process.exit(0));
}else if(args.includes('app-server')){
 if(${Boolean(options.holdListener)})while(existsSync(${JSON.stringify(connectionGate)}))Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,50)
 const beat=()=>{
  const path=${JSON.stringify(heartbeat)};
  writeFileSync(path+'.next',JSON.stringify({pid:process.pid,time:Date.now()}));
  renameSync(path+'.next',path);
 };
 beat();setInterval(beat,40);
 let extra, effective, accountReads=0;const server=new WebSocketServer({port:0,host:'127.0.0.1'});
 server.on('connection',(socket,req)=>{if(req.headers.authorization!=='Bearer '+process.env.${CODEX_NATIVE_TOKEN_ENV})process.exit(9);
 socket.on('message',async bytes=>{const r=JSON.parse(String(bytes));appendFileSync(${JSON.stringify(log)},JSON.stringify({...r,receivedAt:performance.now()})+String.fromCharCode(10));if(!Object.hasOwn(r,'id'))return;
 const reply=result=>socket.send(JSON.stringify({jsonrpc:'2.0',id:r.id,result}));
 const error=(code,message)=>socket.send(JSON.stringify({jsonrpc:'2.0',id:r.id,error:{code,message}}));
 if(r.method==='initialize')while(existsSync(${JSON.stringify(connectionGate)}))await new Promise(resolve=>setTimeout(resolve,10));
 if(r.method===${JSON.stringify(options.readGate ?? '')})while(existsSync(${JSON.stringify(readGate)}))await new Promise(resolve=>setTimeout(resolve,10));
 if(r.method==='initialize'){
   if(${options.notificationFilter === 'rejected'}&&r.params.capabilities.optOutNotificationMethods)return error(-32602,'Optional notification filter unavailable');
   if(${Boolean(options.extraListener)}&&!extra){
     extra=require('node:net').createServer(socket=>{socket.destroy();appendFileSync(${JSON.stringify(join(directory, 'unexpected-connection'))},'connected')});
     await new Promise(resolve=>extra.listen(0,'127.0.0.1',resolve));
   }
   return reply({});
 }
 if(r.method==='account/read'){
  if(++accountReads<=${options.accountInternalErrors ?? 0})return error(-32603,'Private workspace routing discovery timed out');
  if(${Boolean(options.authRequired)})return reply({account:existsSync(${JSON.stringify(fail)})?null:{type:'apiKey'},requiresOpenaiAuth:true});
  return existsSync(${JSON.stringify(fail)})?error(-32041,'Private original account routing failure'):reply({account:null,requiresOpenaiAuth:false});
 }
 if(r.method==='thread/start'||r.method==='thread/resume'){
  while(existsSync(${JSON.stringify(gate)}))await new Promise(resolve=>setTimeout(resolve,10));
  if(${Boolean(options.transportClose)})return socket.close();
  if(${Boolean(options.nativeError)})return error(-32603,'Private original native mutation result unconfirmed');
  if(!${Boolean(options.postLoad)}&&existsSync(${JSON.stringify(rejected)}))return error(${options.settledError ?? -32600},'Private original resume rejected');
  if(!effective)writeFileSync(${JSON.stringify(loaded)},JSON.stringify({pid:process.pid,sessionId:'private-native-runtime',params:r.params}));
  effective??={cwd:r.params.cwd,model:r.params.model??'private-model',approvalPolicy:${options.wrongPolicy ? "'on-request'" : "r.params.approvalPolicy??'on-request'"},sandbox:{type:r.params.sandbox==='read-only'?'readOnly':r.params.sandbox==='danger-full-access'?'dangerFullAccess':'workspaceWrite'}};
  if(existsSync(${JSON.stringify(rejected)}))return error(${options.settledError ?? -32600},'Private response hydration rejected after loading');
  if(${Boolean(options.malformed)})return reply({});
  return reply({thread:{id:${JSON.stringify(options.wrongTarget ? 'foreign-thread' : sid)},sessionId:'private-native-runtime',canAcceptDirectInput:true},...effective});
 }
 if(r.method==='thread/read')return reply({thread:{id:${JSON.stringify(sid)},sessionId:'private-native-runtime',status:{type:'idle'},canAcceptDirectInput:true}});
 if(r.method==='turn/start'&&r.params.threadId===${JSON.stringify(sid)})return reply({turn:{id:'accepted-on-original'}});
 error(-32601,'Unexpected private method');});});
}else{appendFileSync(${JSON.stringify(events)},JSON.stringify({pid:process.pid,args})+String.fromCharCode(10));process.exitCode=1;}
`, { mode: 0o700 })
  const token = randomBytes(32).toString('hex'), lifecycleOperationId = 'original-lifecycle', actorId = 'original-actor'
  const plan: CodexManagedRunPlan = { command: executable, timing: true, serverConfig: [], frontendArgs: ['--no-alt-screen'], ...(options.steer === false ? { steer: false } : {}),
    ...(options.notificationFilter ? { optOutNotificationMethods: ['item/agentMessage/delta'] } : {}),
    ...(options.resume ? { resume: { threadId: sid, sandbox: 'read-only', approvalPolicy: 'never', model: 'private-model', cwd: directory } as const }
      : { create: { sandbox: 'read-only', approvalPolicy: 'never', model: 'private-model', cwd: directory } as const }) }
  const child = spawn(process.execPath, [options.worker ?? worker, JSON.stringify(plan)], { cwd: directory, detached: true,
    env: { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, CODEX_HOME: directory,
      [CODEX_NATIVE_TOKEN_ENV]: token, [CODEX_ACTOR_ID_ENV]: actorId, [CODEX_ACTOR_LIFECYCLE_ENV]: lifecycleOperationId }, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.resume(); let stderr = ''; child.stderr.on('data', bytes => { stderr = (stderr + bytes).slice(-8192) })
  const ended = new Promise<void>(resolve => child.once('close', () => resolve()))
  cleanups.push(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM'); const force = setTimeout(() => { try { process.kill(-child.pid!, 'SIGKILL') } catch {} }, 1500)
      try { await ended } finally { clearTimeout(force) }
    }
    await rm(codexFrontendSocketPath(token), { force: true }); await rm(directory, { recursive: true, force: true })
  })
  const context = { processId: child.pid!, nativeActor: { protocolId: 'codex-app-server-v2-0.163', actorId, token, lifecycleOperationId,
    frontendControl: true as const, listenerControl: true as const, initializationControl: true as const, launch: { command: executable, args: [] } },
    nativeHandle: { kind: 'provider' as const, providerId: 'codex', sessionId: sid },
    assertCurrent: async () => { expect(child.exitCode).toBeNull(); expect(child.signalCode).toBeNull() },
    workspacePath: directory, signal: new AbortController().signal }
  let latest: AgentTerminalFrontendObservation | undefined
  // A socket path can exist just before listen is ready. Wait for the actual
  // read-only authenticated observation, rather than treating path creation as readiness.
  let observer: Awaited<ReturnType<typeof observeCodexTerminalFrontend>> | undefined
  await expect.poll(async () => {
    try { observer = await observeCodexTerminalFrontend({ ...context, onFrontend: value => { latest = value }, onUnavailable() {} }); return true }
    catch { return false }
  }, { timeout: 6000 }).toBe(true)
  cleanups.push(async () => observer?.dispose())
  const wait = async (check: (value: AgentTerminalFrontendObservation) => boolean, timeout = 6000) => {
    try { await expect.poll(() => latest !== undefined && check(latest), { timeout }).toBe(true) }
    catch (cause) { throw new Error(JSON.stringify({ latest, stderr, methods: (await rows(log)).map(row => row.method), exitCode: child.exitCode }), { cause }) }
    return latest!
  }
  return { child, ended, context, plan, log, events, heartbeat, fail, gate, readGate, connectionGate, rejected, loaded, directory, executable, wait,
    current: () => latest!, stderr: () => stderr, methods: async () => (await rows(log)).map(row => row.method) }
}

it.runIf(process.platform === 'darwin').each(['accepted', 'rejected'] as const)(
  'keeps one native start and independent input when the output filter is %s', async notificationFilter => {
    const f = await fixture({ notificationFilter })
    const observed = await f.wait(value => value.initialization?.phase === 'ready' || value.initialization?.phase === 'failed')
    expect(observed.initialization?.phase).toBe('ready')
    const input = await prepareCodexNativeInput(f.context, { providerId: 'codex', nativeSessionId: sid })
    try {
      const calls = await rows(f.log)
      const initialize = calls.filter(row => row.method === 'initialize').map(row => row.params)
      const ordinary = { experimentalApi: true }
      expect(initialize.map(params => [params.clientInfo.name, params.capabilities])).toEqual([
        ['agentmux_managed_initialization', { ...ordinary, optOutNotificationMethods: ['item/agentMessage/delta'] }],
        ...(notificationFilter === 'rejected' ? [['agentmux_managed_initialization', ordinary]] : []),
        ['agentmux_native_input', ordinary]
      ])
      expect(calls.filter(row => row.method === 'thread/start')).toHaveLength(1)
      expect(calls.filter(row => row.method === 'turn/start')).toHaveLength(0)
    } finally { await input.dispose() }
  })

it.runIf(process.platform === 'darwin')('keeps ordinary input on an original actor without targeted steer', async () => {
  const f = await fixture({ steer: false })
  await f.wait(value => value.initialization?.phase === 'ready')
  const target = { providerId: 'codex', nativeSessionId: sid }
  await expect(prepareCodexNativeInput(f.context, { ...target, expectedTurnId: 'target' }))
    .rejects.toMatchObject({ code: 'AGENT_NATIVE_INPUT_UNAVAILABLE' })
  const input = await prepareCodexNativeInput(f.context, target)
  try {
    await expect(input.send('one question', { ...input.plan, clientCorrelation: 'original' }))
      .resolves.toMatchObject({ outcome: 'admitted', turnId: 'accepted-on-original' })
  } finally { await input.dispose() }
  expect((await f.methods()).filter(method => method.startsWith('turn/'))).toEqual(['turn/start'])
})

it.runIf(process.platform === 'darwin')('keeps the original startup pending until its late listener appears without a manual retry', async () => {
  const f = await fixture({ holdListener: true })
  const before = await f.wait(value => value.initialization?.phase === 'unknown' && value.initialization.failure?.step === 'connection', 15000)
  // Exercise a live process whose listener appears beyond the former discovery cutoff.
  await new Promise(resolve => setTimeout(resolve, 10500))
  expect(f.child.exitCode).toBeNull()
  expect(await f.methods()).toEqual([])
  expect(f.current().initialization?.phase).toBe('unknown')
  await rm(f.connectionGate)
  const ready = await f.wait(value => value.initialization?.phase === 'ready' && value.state === 'detached', 15000)
  expect(ready.initialization?.lifecycleOperationId).toBe(before.initialization?.lifecycleOperationId)
  expect(ready.initialization?.native).toEqual({ state: 'confirmed', sessionId: sid })
  const methods = await f.methods()
  expect(methods.filter(method => method === 'initialize')).toHaveLength(1)
  expect(methods.filter(method => method === 'thread/start')).toHaveLength(1)
  expect(methods).not.toContain('turn/start')
}, 45000)

it.runIf(process.platform === 'darwin')('continues independent original startups through repeated settled account errors with bounded retry pacing', async () => {
  const [f, resumed, healthy] = await Promise.all([fixture({ accountInternalErrors: 5 }), fixture({ accountInternalErrors: 3, resume: true }), fixture()])
  const preparing = await f.wait(value => value.initialization?.failure?.code === -32603)
  expect(preparing.initialization).toMatchObject({ phase: 'preparing', native: { state: 'not-created' },
    failure: { step: 'preflight', message: 'Private workspace routing discovery timed out' } })
  const before = JSON.parse(await readFile(f.heartbeat, 'utf8'))
  const checks = Promise.all(['first-check', 'second-check'].map(operationId =>
    reconnectCodexTerminalFrontend(f.context, { operationId, expectedFrontendId: preparing.frontendId,
      target: { kind: 'initialization', lifecycleOperationId: 'original-lifecycle' } })))
  await healthy.wait(value => value.initialization?.phase === 'ready')
  expect(await healthy.methods()).toContain('thread/start')
  for (const observation of await checks) {
    expect(observation.initialization).toEqual(preparing.initialization)
  }
  const observations = await Promise.all([f, resumed].map(actor => actor.wait(value => value.initialization?.phase === 'ready')))
  for (const observation of observations) {
    expect(observation.initialization).toEqual({ lifecycleOperationId: 'original-lifecycle', phase: 'ready',
      native: { state: 'confirmed', sessionId: sid } })
  }
  expect(JSON.parse(await readFile(f.heartbeat, 'utf8')).pid).toBe(before.pid)
  for (const [actor, count, mutation] of [[f, 6, 'thread/start'], [resumed, 4, 'thread/resume']] as const) {
    // Bootstrap carries configuration. The later TUI join only names the loaded object.
    const requests = (await rows(actor.log)).filter(row => ['initialize', 'account/read', 'thread/start'].includes(row.method) ||
      row.method === 'thread/resume' && Object.hasOwn(row.params, 'cwd'))
    expect(requests.map(row => row.method)).toEqual(['initialize', ...Array(count).fill('account/read'), mutation])
    const reads = requests.slice(1, -1)
    for (const [index, request] of reads.entries()) {
      expect(request.params).toEqual({ refreshToken: false })
      if (index) expect(request.receivedAt - reads[index - 1].receivedAt).toBeGreaterThanOrEqual(index === 1 ? 180 : 380)
    }
  }
})

it.runIf(process.platform === 'darwin')('ends the original startup during repeated preflight failures without creating a thread', async () => {
  const f = await fixture({ accountInternalErrors: 100 })
  await f.wait(value => value.initialization?.phase === 'preparing' && value.initialization.failure?.code === -32603)
  expect(f.child.kill('SIGTERM')).toBe(true)
  await f.ended
  expect(new Set(await f.methods())).toEqual(new Set(['initialize', 'initialized', 'account/read']))
  expect(await rows(f.events)).toHaveLength(0)
})

it.runIf(process.platform === 'darwin').each(['initialize', 'account/read'] as const)('keeps the original slow %s response beyond ten seconds and automatically continues without a second request', async method => {
  const f = await fixture({ readGate: method })
  await f.wait(value => value.initialization?.phase === 'unknown' && value.initialization.failure?.step === 'connection')
  if (method === 'account/read') await rm(f.connectionGate)
  await expect.poll(() => f.methods(), { timeout: 6000 }).toContain(method)
  const step = method === 'initialize' ? 'connection' : 'preflight'
  const original = await f.wait(value => value.initialization?.phase === 'unknown' && value.initialization.failure?.step === step)
  const before = JSON.parse(await readFile(f.heartbeat, 'utf8'))
  expect(original.initialization?.native).toEqual({ state: 'not-created' })
  // Real wall time exceeds the former RPC deadline; only the observer clock is shortened.
  await new Promise(resolve => setTimeout(resolve, 10_600))
  expect(f.current().initialization?.phase).toBe('unknown')
  const observed = await reconnectCodexTerminalFrontend(f.context, { operationId: 'same-slow-read', expectedFrontendId: original.frontendId,
    target: { kind: 'initialization', lifecycleOperationId: 'original-lifecycle' } })
  expect(observed.initialization?.phase).toBe('unknown')
  expect((await f.methods()).filter(value => value === method)).toHaveLength(1)
  expect((await f.methods()).filter(value => value === 'thread/start')).toHaveLength(0)
  expect(await rows(f.events)).toHaveLength(0)
  await rm(f.readGate)
  // No reconnect/retry after releasing the response: the original actor receives it.
  const ready = await f.wait(value => value.initialization?.phase === 'ready' && value.state === 'detached')
  expect(ready.initialization?.native).toEqual({ state: 'confirmed', sessionId: sid })
  expect(ready.initialization?.lifecycleOperationId).toBe(original.initialization?.lifecycleOperationId)
  expect((await f.methods()).filter(value => value === 'initialize')).toHaveLength(1)
  expect((await f.methods()).filter(value => value === 'account/read')).toHaveLength(1)
  expect((await f.methods()).filter(value => value === 'thread/start')).toHaveLength(1)
  expect((await f.methods()).some(value => ['turn/start', 'turn/steer', 'thread/queue/add'].includes(value))).toBe(false)
  expect(JSON.parse(await readFile(f.heartbeat, 'utf8')).pid).toBe(before.pid)
  expect(f.child.exitCode).toBeNull()
}, 30_000)

it.runIf(process.platform === 'darwin')('retains the original running backend after account failure and retries its exact initialization without any Prompt or duplicate native creation', async () => {
  const f = await fixture({ accountFailure: true })
  const original = await f.wait(value => value.initialization?.phase === 'failed')
  expect(original.state).toBe('starting'); expect(original.exitCode).toBeUndefined()
  expect(original.initialization).toMatchObject({ lifecycleOperationId: 'original-lifecycle', native: { state: 'not-created' },
    failure: { step: 'preflight', code: -32041, message: 'Private original account routing failure' } })
  expect((await f.methods()).filter(method => method === 'thread/start')).toHaveLength(0)
  const before = JSON.parse(await readFile(f.heartbeat, 'utf8'))
  const request = { operationId: 'continue-original', expectedFrontendId: original.frontendId,
    target: { kind: 'initialization' as const, lifecycleOperationId: 'original-lifecycle' } }
  expect((await reconnectCodexTerminalFrontend(f.context, request)).initialization?.phase).toBe('failed')
  await rm(f.fail)
  expect((await reconnectCodexTerminalFrontend(f.context, request)).initialization).toMatchObject({ phase: 'ready', native: { state: 'confirmed', sessionId: sid } })
  await f.wait(value => value.state === 'detached')
  await expect.poll(async () => JSON.parse(await readFile(f.heartbeat, 'utf8')).time).not.toBe(before.time)
  expect(JSON.parse(await readFile(f.heartbeat, 'utf8')).pid).toBe(before.pid); expect(f.child.exitCode).toBeNull()
  await reconnectCodexTerminalFrontend(f.context, request)
  expect((await f.methods()).filter(method => method === 'thread/start')).toHaveLength(1)
  expect((await rows(f.events)).map(row => row.args.slice(4))).toEqual([['--cd', f.directory, 'resume', sid, '--no-alt-screen']])
  expect((await f.methods()).some(method => ['turn/start', 'turn/steer', 'thread/queue/add'].includes(method))).toBe(false)
})

it.runIf(process.platform === 'darwin')('reports a native authentication prerequisite and retries the original initialization without any Prompt or duplicate thread', async () => {
  // The installed native GetAccountResponse schema permits account:null before
  // authentication and the tagged {type:'apiKey'} Account after it. Neither is
  // inferred from a native error message or terminal presentation.
  const f = await fixture({ authRequired: true })
  const original = await f.wait(value => value.initialization?.phase === 'failed')
  expect(original.state).toBe('starting'); expect(original.backendState).toBe('running')
  expect(original.initialization).toMatchObject({ lifecycleOperationId: 'original-lifecycle', phase: 'failed',
    native: { state: 'not-created' }, failure: { step: 'preflight' },
    blocker: { state: 'pending', reason: 'authentication', source: 'native-protocol', scope: 'prerequisite' } })
  expect(parseTerminalFrontendObservation(original).initialization?.blocker).toEqual(original.initialization?.blocker)
  expect((await f.methods()).filter(method => method === 'thread/start')).toHaveLength(0)
  expect(await rows(f.events)).toHaveLength(0)
  const backend = JSON.parse(await readFile(f.heartbeat, 'utf8'))
  const request = { operationId: 'continue-original-authentication', expectedFrontendId: original.frontendId,
    target: { kind: 'initialization' as const, lifecycleOperationId: 'original-lifecycle' } }
  expect((await reconnectCodexTerminalFrontend(f.context, request)).initialization?.blocker).toEqual(original.initialization?.blocker)
  await rm(f.fail)
  const ready = await reconnectCodexTerminalFrontend(f.context, request)
  expect(ready.initialization).toEqual({ lifecycleOperationId: 'original-lifecycle', phase: 'ready', native: { state: 'confirmed', sessionId: sid } })
  await f.wait(value => value.state === 'detached')
  await reconnectCodexTerminalFrontend(f.context, request)
  expect((await f.methods()).filter(method => method === 'account/read')).toHaveLength(3)
  expect((await f.methods()).filter(method => method === 'thread/start')).toHaveLength(1)
  expect((await f.methods()).some(method => ['turn/start', 'turn/steer', 'thread/queue/add'].includes(method))).toBe(false)
  expect((await rows(f.events)).map(row => row.args.slice(4))).toEqual([['--cd', f.directory, 'resume', sid, '--no-alt-screen']])
  expect(JSON.parse(await readFile(f.heartbeat, 'utf8')).pid).toBe(backend.pid)
  expect(f.child.exitCode).toBeNull(); expect(f.child.signalCode).toBeNull()
})

it.runIf(process.platform === 'darwin').each([false, true])('keeps one original native request pending through reader timeouts and accepts its late exact response without resending (resume=%s)', async resume => {
  const f = await fixture({ nativeGate: true, resume }), method = resume ? 'thread/resume' : 'thread/start'
  await expect.poll(() => f.methods(), { timeout: 6000 }).toContain(method)
  const original = f.current()
  const request = { operationId: 'observe-original', expectedFrontendId: original.frontendId,
    target: { kind: 'initialization' as const, lifecycleOperationId: 'original-lifecycle' } }
  const observed = await reconnectCodexTerminalFrontend(f.context, request)
  expect(observed.initialization?.phase).toBe('unknown')
  expect(observed.initialization?.native.state).toBe('unknown')
  expect(observed.initialization?.failure?.step).toBe('native-session')
  expect((await f.methods()).filter(value => value === method)).toHaveLength(1)
  expect(await rows(f.events)).toHaveLength(0)
  await rm(f.gate)
  await f.wait(value => value.initialization?.phase === 'ready' && value.state === 'detached')
  expect((await reconnectCodexTerminalFrontend(f.context, request)).initialization?.native).toEqual({ state: 'confirmed', sessionId: sid })
  expect((await f.methods()).filter(value => value === method)).toHaveLength(resume ? 2 : 1)
  expect(await rows(f.events)).toHaveLength(1)
})

it.runIf(process.platform === 'darwin').each([
  { resume: false, nativeError: true }, { resume: true, nativeError: true },
  { resume: false, transportClose: true }, { resume: true, transportClose: true },
  { resume: false, settledError: -32600 as const }, { resume: false, settledError: -32602 as const }
])('does not repeat native creation or an unknown native result: %j', async options => {
  const f = await fixture(options), code = options.nativeError ? -32603 : options.transportClose ? 0 : options.settledError
  const original = await f.wait(value => value.initialization?.phase === 'unknown' && value.initialization.failure?.code === code)
  expect(original.initialization?.failure).toMatchObject({ step: 'native-session', code })
  for (const operationId of ['original-reader', 'another-reader']) await reconnectCodexTerminalFrontend(f.context, {
    operationId, expectedFrontendId: original.frontendId, target: { kind: 'initialization', lifecycleOperationId: 'original-lifecycle' }
  })
  expect((await f.methods()).filter(method => method === (options.resume ? 'thread/resume' : 'thread/start'))).toHaveLength(1)
  expect(await rows(f.events)).toHaveLength(0); expect(f.child.exitCode).toBeNull()
})

it.runIf(process.platform === 'darwin').each([{ wrongPolicy: true }, { wrongPolicy: true, resume: true }, { wrongTarget: true, resume: true }, { malformed: true, resume: true }])('requires exact native identity and configuration before starting a TUI: %j', async options => {
  const f = await fixture(options)
  const original = await f.wait(value => value.initialization?.phase === 'unknown' && value.initialization.failure?.message.includes('effective configuration') === true)
  expect(original.initialization?.failure?.message).toContain('effective configuration')
  await reconnectCodexTerminalFrontend(f.context, { operationId: 'check-invalid-original-response', expectedFrontendId: original.frontendId,
    target: { kind: 'initialization', lifecycleOperationId: 'original-lifecycle' } })
  expect((await f.methods()).filter(method => method === (options.resume ? 'thread/resume' : 'thread/start'))).toHaveLength(1)
  expect(await rows(f.events)).toHaveLength(0); expect(f.child.exitCode).toBeNull()
})

it.runIf(process.platform === 'darwin').each([
  { settledError: -32600 as const, postLoad: false }, { settledError: -32602 as const, postLoad: false },
  { settledError: -32600 as const, postLoad: true }, { settledError: -32602 as const, postLoad: true }
])('continues only a settled original resume on the same backend and exact object: %j', async options => {
  const f = await fixture({ ...options, resume: true })
  const original = await f.wait(value => value.initialization?.phase === 'failed')
  expect(original.initialization).toMatchObject({ native: { state: 'unknown' }, failure: { step: 'native-session', code: options.settledError } })
  const backend = JSON.parse(await readFile(f.heartbeat, 'utf8')), loadedBefore = options.postLoad ? await readFile(f.loaded, 'utf8') : undefined
  // Passive observations cannot reissue the settled request.
  const observer = await observeCodexTerminalFrontend({ ...f.context, onFrontend() {}, onUnavailable() {} })
  observer.dispose()
  expect((await f.methods()).filter(method => method === 'thread/resume')).toHaveLength(1)
  expect(await rows(f.events)).toHaveLength(0)
  await rm(f.rejected)
  const request = { operationId: 'continue-original-resume', expectedFrontendId: original.frontendId,
    target: { kind: 'initialization' as const, lifecycleOperationId: 'original-lifecycle' } }
  expect((await reconnectCodexTerminalFrontend(f.context, request)).initialization).toMatchObject({ phase: 'ready', native: { state: 'confirmed', sessionId: sid } })
  await f.wait(value => value.state === 'detached')
  await reconnectCodexTerminalFrontend(f.context, request)
  const native = (await rows(f.log)).filter(row => row.method === 'thread/resume' && row.params.cwd !== undefined)
  expect(native).toHaveLength(2); expect(native[1].params).toEqual(native[0].params)
  expect(native[1].params).toEqual({ ...f.plan.resume, excludeTurns: true, config: { 'features.runtime_metrics': true } })
  expect(JSON.parse(await readFile(f.heartbeat, 'utf8')).pid).toBe(backend.pid)
  if (loadedBefore) expect(await readFile(f.loaded, 'utf8')).toBe(loadedBefore)
  expect((await rows(f.events)).map(row => row.args.slice(4))).toEqual([['--cd', f.directory, 'resume', sid, '--no-alt-screen']])
  expect((await f.methods()).some(method => ['thread/start', 'turn/start', 'turn/steer', 'thread/queue/add'].includes(method))).toBe(false)
  expect(f.child.exitCode).toBeNull()
})

it.runIf(process.platform === 'darwin')('resumes the original native object before TUI attachment and fences wrong generations and changed duplicate requests', async () => {
  const f = await fixture({ resume: true }), original = await f.wait(value => value.state === 'detached')
  const native = (await rows(f.log)).filter(row => row.method === 'thread/resume' && row.params.cwd !== undefined)
  expect(native).toHaveLength(1); expect(native[0].params).toMatchObject({ threadId: sid, cwd: f.directory, sandbox: 'read-only', approvalPolicy: 'never', model: 'private-model' })
  expect((await f.methods()).filter(method => method === 'thread/start')).toHaveLength(0)
  await expect(reconnectCodexTerminalFrontend(f.context, { operationId: 'wrong-generation', expectedFrontendId: 'foreign-generation',
    target: { kind: 'native-session', nativeSessionId: sid } })).rejects.toThrow('generation changed')
  const request = { operationId: 'original-reconnect', expectedFrontendId: original.frontendId, target: { kind: 'native-session' as const, nativeSessionId: sid } }
  const result = await reconnectCodexTerminalFrontend(f.context, request)
  expect(await reconnectCodexTerminalFrontend(f.context, request)).toEqual(result)
  await expect(reconnectCodexTerminalFrontend(f.context, { ...request, target: { kind: 'native-session', nativeSessionId: 'another-thread' } })).rejects.toMatchObject({ code: 'AGENT_TERMINAL_FRONTEND_UNCONFIRMED' })
  await expect.poll(async () => (await rows(f.events)).length).toBe(2)
  expect((await rows(f.events)).map(row => row.args.slice(4))).toEqual([['--cd', f.directory, 'resume', sid, '--no-alt-screen'], ['--cd', f.directory, 'resume', sid, '--no-alt-screen']])
  const prejoins = (await rows(f.log)).filter(row => row.method === 'thread/resume' && row.params.cwd === undefined)
  expect(prejoins.length).toBeGreaterThan(0)
  for (const row of prejoins) expect(row.params).toEqual({ threadId: sid, excludeTurns: true })
  expect(f.child.exitCode).toBeNull()
})

it.runIf(process.platform === 'darwin')('freezes an exact post-launch plan without carrying input, while retaining unsupported profile argv as the original CLI capability', async () => {
  const f = await fixture({ accountFailure: true })
  const original = { command: f.executable, args: ['--model', 'private-model', '-C', '.', '--sandbox', 'read-only', '-a', 'never', '--no-alt-screen', '--', 'ORIGINAL_INITIAL_PROMPT'], env: {} }
  const prepared = await prepareCodexManagedLaunch(original, 'another-original-lifecycle', {
    kind: 'create', workspacePath: f.directory, invocationArgs: original.args.slice(0, -2), prompt: 'ORIGINAL_INITIAL_PROMPT'
  })
  expect(prepared.promptDelivery).toBe('post-launch'); expect(prepared.nativeActor?.initializationControl).toBe(true)
  expect(prepared.nativeActor?.launch).toEqual({ command: original.command, args: original.args })
  const plan = JSON.parse(prepared.plan.args.at(-1)!)
  expect(plan.create).toEqual({ model: 'private-model', cwd: '.', sandbox: 'read-only', approvalPolicy: 'never' })
  expect(JSON.stringify(plan)).not.toContain('ORIGINAL_INITIAL_PROMPT'); expect(plan.args).toBeUndefined()
  const unsupported = { ...original, args: ['--profile', 'original-profile', '--', 'ORIGINAL_INITIAL_PROMPT'] }
  expect(await prepareCodexManagedLaunch(unsupported, 'profile-original', {
    kind: 'create', workspacePath: f.directory, invocationArgs: unsupported.args.slice(0, -2), prompt: 'ORIGINAL_INITIAL_PROMPT'
  })).toEqual({ plan: unsupported })
})

async function missedBirthFixture(launcher: boolean) {
  // Only this worker loses its kernel reader. Keep the client and real endpoint checks intact.
  const dir = await mkdtemp(join(root, 'listener-')), isolated = join(dir, 'worker', 'worker.mjs')
  await mkdir(join(dir, 'worker')); await copyFile(worker, isolated)
  const dist = join(dir, 'dist'), calls = join(dir, 'reads'), blocked = join(dir, 'blocked')
  await mkdir(dist); await writeFile(blocked, '')
  await writeFile(join(dist, 'native-socket-peer-darwin'), `#!/usr/bin/env node
const fs = require('node:fs')
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2)) + String.fromCharCode(10))
if (fs.existsSync(${JSON.stringify(blocked)})) process.exit(1)
const helper = require('node:child_process').spawnSync(${JSON.stringify(join(root, 'dist', 'native-socket-peer-darwin'))}, process.argv.slice(2), {stdio:'inherit'})
process.exit(helper.status ?? 1)
`, { mode: 0o700 })
  const f = await fixture({ worker: isolated, launcher, resume: true, extraListener: true })
  await f.wait(frontend => frontend.state === 'detached')
  const startup = await f.methods()
  expect(startup).toContain('thread/resume')
  const owner = JSON.parse(await readFile(f.heartbeat, 'utf8')).pid
  const prepare = () => prepareCodexNativeInput(f.context, { providerId: 'codex', nativeSessionId: sid })
  await expect(prepare()).rejects.toMatchObject({ code: 'AGENT_NATIVE_INPUT_UNAVAILABLE',
    detail: JSON.stringify({ nativeInputObservation: 'listener' }) })
  expect(await f.methods()).not.toContain('turn/start')
  await rm(blocked)
  return { f, calls, prepare, owner, startup }
}

it.runIf(process.platform === 'darwin')('never replaces a missed birth observation with an unowned launcher descendant PID', async () => {
  const { f, calls, prepare } = await missedBirthFixture(true)
  await expect(prepare()).rejects.toMatchObject({ code: 'AGENT_NATIVE_INPUT_UNAVAILABLE' })
  expect(await rows(calls)).toHaveLength(1)
  expect(await f.methods()).not.toContain('turn/start')
})

it.runIf(process.platform === 'darwin')('recovers the exact resumed input listener after a missed birth observation without repeating startup', async () => {
  const { f, calls, prepare, owner, startup } = await missedBirthFixture(false)
  const before = (await rows(calls)).length
  const inputs = await Promise.all([prepare(), prepare()])
  try {
    const input = inputs[0]!
    await expect(input.send('one question', { ...input.plan, clientCorrelation: 'one-original' }))
      .resolves.toEqual({ outcome: 'admitted', turnId: 'accepted-on-original' })
    await inputs[1]!.assertCurrent()
    const probes = await rows(calls)
    expect(probes).toHaveLength(before + 1)
    for (const args of probes) expect(args).toEqual(['--process-identity', String(owner)])
    const later = (await f.methods()).slice(startup.length)
    expect(later.filter(method => method.startsWith('turn/') || method === 'thread/queue/add' ||
      method === 'thread/resume' || method === 'thread/start')).toEqual(['turn/start'])
    await expect(readFile(join(f.directory, 'unexpected-connection'))).rejects.toMatchObject({ code: 'ENOENT' })
  } finally { for (const input of inputs) await input.dispose() }
})

it.runIf(process.platform === 'darwin')('rejoins the original managed frontend while an independent loopback listener is present', async () => {
  const f = await fixture({ resume: true, extraListener: true })
  const detached = await f.wait(frontend => frontend.state === 'detached', 30000)
  const recovered = await reconnectCodexTerminalFrontend(f.context, { operationId: 'same-backend', expectedFrontendId: detached.frontendId,
    target: { kind: 'native-session', nativeSessionId: sid } })
  expect(recovered.frontendId).not.toBe(detached.frontendId)
  expect((await rows(f.log)).some(packet => packet.method === 'thread/resume')).toBe(true)
  await expect(readFile(join(f.directory, 'unexpected-connection'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('validates initialization source identity, native confirmation and original failure fields', () => {
  const base = { frontendId: 'original-frontend', state: 'starting', backendState: 'running', source: 'managed-process', observedAt: 1,
    initialization: { lifecycleOperationId: 'original-lifecycle', phase: 'failed', native: { state: 'not-created' }, failure: { step: 'preflight', code: -32041, message: 'Original raw native reason' } } }
  expect(parseTerminalFrontendObservation(base)).toEqual(base)
  for (const initialization of [{ ...base.initialization, lifecycleOperationId: '' }, { ...base.initialization, phase: 'ready' },
    { ...base.initialization, native: { state: 'not-created', sessionId: 'guessed' } },
    { ...base.initialization, failure: { step: 'guessed', message: 'same diagnostic text' } }]) {
    expect(() => parseTerminalFrontendObservation({ ...base, initialization })).toThrow('initialization observation is invalid')
  }
})

it('keeps the original frozen actor native-session wire at the actual low-level control server and requires an explicit initialization capability', async () => {
  const token = randomBytes(32).toString('hex'), packets: any[] = []
  const frontend: AgentTerminalFrontendObservation = { frontendId: 'original-frontend', state: 'attached', backendState: 'running', source: 'managed-process', observedAt: 1 }
  const server = await openCodexFrontendControl(token, { actorId: 'original-actor', lifecycleOperationId: 'original-lifecycle', processId: process.pid }, {
    current: () => frontend, reconnect: async request => { packets.push(request); return frontend }
  })
  cleanups.push(() => server.close())
  const context = { processId: process.pid, nativeActor: { protocolId: 'codex-app-server-v2-0.163', actorId: 'original-actor', token,
    lifecycleOperationId: 'original-lifecycle', frontendControl: true as const, launch: { command: 'private', args: [] } },
    assertCurrent: async () => {}, workspacePath: root, signal: new AbortController().signal }
  // Wire compatibility only: an already running actor consumes this exact legacy
  // packet. Provider prejoin is exercised by the real detached actor tests above.
  const socket = createConnection(codexFrontendSocketPath(token)); await once(socket, 'connect')
  const received = once(socket, 'data')
  const wire = { method: 'reconnect', token, actorId: context.nativeActor.actorId, lifecycleOperationId: context.nativeActor.lifecycleOperationId,
    processId: context.processId, operationId: 'original', expectedFrontendId: 'original-frontend', nativeSessionId: sid }
  socket.end(JSON.stringify(wire) + '\n')
  expect(JSON.parse(String((await received)[0])).frontend).toEqual(frontend)
  expect(wire).not.toHaveProperty('target'); expect(wire).not.toHaveProperty('initializationOperationId')
  expect(packets).toEqual([{ operationId: 'original', expectedFrontendId: 'original-frontend', target: { kind: 'native-session', nativeSessionId: sid } }])
  await expect(reconnectCodexTerminalFrontend(context, { operationId: 'unsupported', expectedFrontendId: 'original-frontend',
    target: { kind: 'initialization', lifecycleOperationId: 'original-lifecycle' } })).rejects.toThrow('did not declare')
  expect(packets).toHaveLength(1)
})
