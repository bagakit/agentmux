import { spawn, execFile, type ChildProcess } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { expect, it } from 'vitest'
import { connectAgentMuxRpc } from '../src/public-rpc-client.js'
import { connectHostedAgentMux } from '../src/hosted-client.js'

const exec = promisify(execFile)
async function until<T>(read: () => Promise<T>, accept: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + 15_000
  for (;;) {
    const value = await read()
    if (accept(value)) return value
    if (Date.now() >= deadline) throw new Error('Original private Runtime observation did not complete')
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}
async function stop(child: ChildProcess): Promise<void> {
  if (child.exitCode === null && child.signalCode === null) { const done = once(child, 'exit'); child.kill('SIGTERM'); await done }
}

it('compiled Core owns SDK activation and public client/CLI reconnect to two original Runs after owner restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'amx-sdk-public-')), runtime = join(root, 'runtime'), state = join(root, 'state')
  await mkdir(runtime, { mode: 0o700 }); await mkdir(state, { mode: 0o700 })
  const nativePids = join(root, 'native-pids'), preload = join(root, 'observe-spawn.cjs')
  // This observes only children created by this isolated Core. SDK spawn/stdio and all
  // public protocol calls remain real; the PID is retained solely for fixture cleanup.
  await writeFile(nativePids, '')
  await writeFile(preload, `const cp=require('node:child_process'),fs=require('node:fs'),original=cp.spawn;cp.spawn=function(...args){const child=original.apply(this,args);if(String(args[0]).endsWith('/ctxmuxd'))fs.appendFileSync(${JSON.stringify(nativePids)},String(child.pid)+'\\n');return child};require('node:module').syncBuiltinESMExports();`)
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('AGENTMUX_') && !key.startsWith('CTXMUX_'))),
    AGENTMUX_RUNTIME_DIRECTORY: runtime, AGENTMUX_STATE_DIRECTORY: state,
    AGENTMUX_AGENT_SESSION_STORE: join(state, 'sessions.json'), AGENTMUX_MESSAGE_QUEUE_PATH: join(state, 'messages.ndjson') }
  const cli = resolve(import.meta.dirname, '../dist/headless-runtime-cli.js')
  const owners: ChildProcess[] = [], clients: Array<{ dispose(): Promise<void> }> = []
  const launch = async () => {
    const owner = spawn(process.execPath, ['--require', preload, cli, 'serve'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    owners.push(owner)
    return await new Promise<{ socketPath: string; owner: { runtimeId: string; ownerInstanceId: string } }>((yes, no) => {
      let stdout = '', stderr = ''
      const timer = setTimeout(() => no(new Error(`Private Core startup did not finish: ${stderr}`)), 20_000)
      owner.stderr!.on('data', data => { stderr += String(data) })
      owner.stdout!.on('data', data => { stdout += String(data); if (!stdout.includes('\n')) return; clearTimeout(timer); try { yes(JSON.parse(stdout.slice(0, stdout.indexOf('\n')))) } catch (error) { no(error) } })
      owner.once('error', error => { clearTimeout(timer); no(error) })
      owner.once('exit', code => { clearTimeout(timer); no(new Error(`Private Core exited ${code}: ${stderr}`)) })
    })
  }
  try {
    const first = await launch()
    const status = async (socket: string) => JSON.parse((await exec(process.execPath, [cli, '--endpoint', `unix:${socket}`, 'status'], { env, timeout: 10_000 })).stdout).result.owner
    const before = await until(() => status(first.socketPath), owner => owner.ctxmux !== null)
    expect(before.runtimeId).toBe(first.owner.runtimeId)
    expect((await readFile(nativePids, 'utf8')).trim().split('\n')).toHaveLength(1)
    const open = async (socket: string) => {
      const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: socket } }); clients.push(rpc)
      const client = await connectHostedAgentMux({ rpc }); clients.push(client); return client
    }
    const client = await open(first.socketPath)
    const runs = []
    for (let index = 0; index < 2; index++) {
      const run = await client.createTerminal({ workspacePath: root, command: process.execPath,
        args: ['-e', 'process.stdin.setRawMode(true);process.stdin.on("data",d=>process.stdout.write("echo:"+d));console.log("original-ready");setInterval(()=>{},1000)'] })
      runs.push(run)
      await until(async () => (await client.readRunReplay(run)).replay.map(chunk => chunk.data).join(''), value => value.includes('original-ready'))
    }
    await stop(owners[0]!)
    const second = await launch(), after = await until(() => status(second.socketPath), owner => owner.ctxmux !== null)
    expect(after.runtimeId).toBe(before.runtimeId)
    expect(after.ownerInstanceId).not.toBe(before.ownerInstanceId)
    expect(after.ctxmux).toEqual(before.ctxmux)
    expect((await readFile(nativePids, 'utf8')).trim().split('\n')).toHaveLength(1)
    const reopened = await open(second.socketPath), listed = await reopened.listRuns()
    for (const [index, run] of runs.entries()) {
      expect(listed).toContainEqual(expect.objectContaining({ runId: run.runId, pid: run.pid, state: 'running' }))
      const text = `original-input-${index}`
      const ack = await reopened.writeTerminal({ runId: run.runId }, {
        ownerInstanceId: after.ctxmux.instanceId, operationId: `input-${index}`, expectedByte: 0, data: text
      })
      expect(ack).toMatchObject({ runId: run.runId, acceptedThroughByte: Buffer.byteLength(text) })
      await until(async () => (await reopened.readRunReplay(run)).replay.map(chunk => chunk.data).join(''), value => value.includes('echo:' + text))
      await reopened.stopTerminal({ runId: run.runId })
    }
    expect((await status(second.socketPath)).ctxmux).toEqual(before.ctxmux)
  } finally {
    for (const client of clients.reverse()) await client.dispose()
    for (const owner of owners.reverse()) await stop(owner)
    for (const pid of (await readFile(nativePids, 'utf8')).trim().split('\n').filter(Boolean).map(Number)) {
      try { process.kill(pid, 'SIGTERM') } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error }
    }
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  }
}, 60_000)

it('compiled public Core keeps a real listener usable when its exact receipt publication fails', async () => {
  const root = await mkdtemp(join(tmpdir(), 'amx-receipt-public-')), nativePids = join(root, 'native-pids')
  const observe = join(root, 'observe-spawn.cjs')
  await writeFile(nativePids, '')
  await writeFile(observe, `const cp=require('node:child_process'),fs=require('node:fs'),original=cp.spawn;cp.spawn=function(...args){const child=original.apply(this,args);if(String(args[0]).endsWith('/ctxmuxd'))fs.appendFileSync(${JSON.stringify(nativePids)},String(child.pid)+'\\n');return child};require('node:module').syncBuiltinESMExports();`)
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('AGENTMUX_') && !key.startsWith('CTXMUX_'))),
    AGENTMUX_RUNTIME_DIRECTORY: join(root, 'runtime'), AGENTMUX_STATE_DIRECTORY: join(root, 'state') }
  const program = `import {stat} from 'node:fs/promises';
    const core=await import(${JSON.stringify(resolve(import.meta.dirname, '../dist/index.js'))});
    const sdk=await import(${JSON.stringify(resolve(import.meta.dirname, '../node_modules/@ctxmux/sdk/dist/index.js'))});
    const client=await core.connectLocalAgentMux();
    try {
      const runtime=await new sdk.CtxmuxClient({socketPath:core.defaultCtxmuxSocketPath()}).runtimeInfo();
      const receipt=core.ctxmuxOwnerReceiptPath(core.defaultCtxmuxSocketPath(),runtime,core.CTXMUX_MANIFEST_SHA256);
      console.log(JSON.stringify({identity:client.runtimeIdentity(),runs:await client.listRuns(),blocked:(await stat(receipt)).isDirectory()}));
    } finally {await client.dispose()}`
  try {
    const result = await exec(process.execPath, ['--require', observe, '--import',
      resolve(import.meta.dirname, 'fixtures/ctxmux-owner-receipt-failure.mjs'), '--input-type=module', '-e', program], { env, timeout: 20_000 })
    expect(JSON.parse(result.stdout)).toMatchObject({ identity: { ownership: 'unverified' }, runs: [], blocked: true })
    expect((await readFile(nativePids, 'utf8')).trim().split('\n')).toHaveLength(1)
  } finally {
    for (const pid of (await readFile(nativePids, 'utf8')).trim().split('\n').filter(Boolean).map(Number)) {
      try { process.kill(pid, 'SIGTERM') } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error }
    }
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  }
}, 30_000)

it('shares one cold launch across Core processes before the original listener exists', async () => {
  const root = await mkdtemp(join(tmpdir(), 'amx-cold-peer-'))
  const children = join(root, 'children'), ready = join(root, 'reader'), release = join(root, 'release')
  await writeFile(children, '')
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('AGENTMUX_') && !key.startsWith('CTXMUX_'))),
    AGENTMUX_RUNTIME_DIRECTORY: join(root, 'runtime'), AGENTMUX_STATE_DIRECTORY: join(root, 'state') }
  // Keep the original SDK stdio and PID, delaying only the first daemon's exec.
  // A second launch would race for the same durable directory.
  const start = (first: boolean) => exec(process.execPath, ['--input-type=module', '-e', `
    import cp from 'node:child_process'
    import fs from 'node:fs'
    import { syncBuiltinESMExports } from 'node:module'
    const spawn = cp.spawn
    cp.spawn = (file, args, options) => {
      if (!file.endsWith('/ctxmuxd')) return spawn(file, args, options)
      if (!${first}) throw new Error('Second process attempted an independent activation')
      const child = spawn('sh', ['-c', 'while [ ! -e "$1" ]; do sleep 0.02; done; shift; exec "$@"', 'cold',
        ${JSON.stringify(release)}, file, ...args], options)
      fs.appendFileSync(${JSON.stringify(children)}, String(child.pid) + '\\n')
      return child
    }
    syncBuiltinESMExports()
    const core = await import(${JSON.stringify(resolve(import.meta.dirname, '../dist/index.js'))})
    if (!${first}) fs.writeFileSync(${JSON.stringify(ready)}, 'reader')
    const client = await core.connectLocalAgentMux()
    try { console.log(JSON.stringify(client.runtimeIdentity())) }
    finally { await client.dispose() }
  `], { env, timeout: 15_000 }).then(({ stdout }) => JSON.parse(stdout), error => ({ error: error.message }))
  let original: ReturnType<typeof start> | undefined, reader: ReturnType<typeof start> | undefined
  try {
    original = start(true)
    await until(() => readFile(children, 'utf8'), text => !!text)
    reader = start(false)
    await until(() => readFile(ready, 'utf8').catch(() => ''), Boolean)
    await new Promise(resolve => setTimeout(resolve, 600))
    await writeFile(release, '')
    const [a, b] = await Promise.all([original, reader])
    expect(a).toMatchObject({ ownership: 'owned', instanceId: expect.any(String) })
    expect(b).toMatchObject({ instanceId: a.instanceId })
  } finally {
    await writeFile(release, '')
    await Promise.all([original, reader])
    for (const pid of (await readFile(children, 'utf8')).trim().split('\n').filter(Boolean).map(Number)) {
      try { process.kill(pid, 'SIGTERM') } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error }
    }
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
  }
}, 40_000)
