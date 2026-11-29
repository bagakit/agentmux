import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, rename, rm, symlink } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript'
import { AgentMuxFileAgentSessionStore, defaultAgentMuxControlSocketPath } from '@agentmux/core'
import { SCRATCH_WORKSPACE_ID, scratchTopicStorageRoots } from '@agentmux/host/mote-model'
import { NOTES_WORKSPACE_ID } from '@agentmux/host/notes-library'
import { configuredDesktopAgentMuxHost } from '../src/main/desktop-host.ts'
import { privatePackageSmokeEnvironment } from './package-smoke-context.mjs'

const main = new URL('../src/main/index.ts', import.meta.url)
const entry = new URL('./launch.mjs', main)
const original = await readFile(entry, 'utf8')
const root = await realpath(await mkdtemp(join(tmpdir(), 'amux-private-bootstrap-')))
const userData = join(root, 'profile')
const paths = { home: join(userData, 'home'), appData: join(userData, 'appData'), userData, sessionData: join(userData, 'sessionData') }
const env = privatePackageSmokeEnvironment({}, { userData, runtimeRoot: root, readyFile: join(root, 'ready') })
delete env.AGENTMUX_DESKTOP_EXIT_AFTER_READY
env.AGENTMUX_DESKTOP_RESOURCE_REPORT = join(root, 'report')

// Execute the real ESM entry. Substitute only the Electron API and Main module
// boundary. Capture what a shared module can see at its first evaluation.
let iteration = 0
async function load({ source = original, rejectPath, ready, environment = env } = {}) {
  const id = ++iteration
  const fixture = 'data:text/javascript,' + encodeURIComponent(`
    export const app = { id: ${id}, paths: {}, read: [], entered: false, registered: false,
      isReady() { return ${Boolean(ready)} },
      setPath(name, path) { this.paths[name] = path },
      getPath(name) { this.read.push(name); return name === ${JSON.stringify(rejectPath)} ? 'other' : this.paths[name] }
    }
  `)
  const { app } = await import(fixture)
  const url = new URL('?' + id, entry).href
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (context.parentURL === url) {
        if (name === 'electron') return { shortCircuit: true, url: fixture }
        if (name === './index.js') return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(`
          import { app } from "${fixture}"
          app.entered = { paths: { ...app.paths }, read: [...app.read] }
          await new Promise(resolve => setImmediate(resolve))
          app.registered = true
        `) }
        assert.ok(name.startsWith('node:'), 'Unexpected dependency before Main: ' + name)
      }
      return next(name, context)
    },
    load(name, context, next) {
      return name === url ? { shortCircuit: true, format: 'module', source } : next(name, context)
    }
  })
  const inherited = process.env
  process.env = environment
  try {
    await import(url)
    return { ...app }
  } catch (error) {
    assert.equal(app.entered, false, 'An invalid profile reached Main')
    throw error
  } finally { process.env = inherited; hooks.deregister() }
}

function check(app) {
  assert.deepEqual(app.entered, { paths, read: Object.keys(paths) }, 'Main evaluated before paths were verified')
  assert.equal(app.registered, true, 'Entry resolved before Main finished registering startup handlers')
}

// Exercise the real connector and Core Unix transport on a missing private
// endpoint. Record platform operations instead of ever calling launchctl.
async function disconnectedHost(resource, mutation) {
  const url = new URL('./desktop-host.ts?case=' + ++iteration, main)
  const module = source => 'data:text/javascript,' + encodeURIComponent(source)
  const installed = join(root, 'installed.sock')
  const core = module(`
    import { probeSocketLiveness as probe } from '${import.meta.resolve('@agentmux/core')}'
    export * from '${import.meta.resolve('@agentmux/core')}'
    export const probeSocketLiveness = path => path === ${JSON.stringify(installed)} ? 'alive' : probe(path)
  `)
  const platform = module(`
    export { macosHostService } from '${import.meta.resolve('@agentmux/host/macos-service')}'
    export const calls = [], id = ${iteration}
    export const ensureMacosHostService = async svc => calls.push(['start', svc.socketPath])
    export const reloadReplacedMacosHost = async svc => calls.push(['reload', svc.socketPath])
  `)
  const { calls } = await import(platform)
  const source = await readFile(url, 'utf8')
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (context.parentURL === url.href && name === '@agentmux/host/macos-service') return { shortCircuit: true, url: platform }
      if (context.parentURL === url.href && name === '@agentmux/core') return { shortCircuit: true, url: core }
      return next(name, context)
    },
    load(name, context, next) {
      if (name !== url.href) return next(name, context)
      const input = mutation ? source.replace(...mutation) : source
      const code = ts.transpileModule(input, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext } })
      return { shortCircuit: true, format: 'module', source: code.outputText }
    }
  })
  const inherited = process.env
  process.env = { ...env }
  if (!resource) delete process.env.AGENTMUX_DESKTOP_RESOURCE_REPORT
  try {
    const { configuredDesktopAgentMuxHost, callOriginalDesktopHost, checkInstalledDesktopHost } = await import(url.href)
    const store = new AgentMuxFileAgentSessionStore(env.AGENTMUX_AGENT_SESSION_STORE)
    const socket = join(root, 'control.sock')
    assert.equal(defaultAgentMuxControlSocketPath(), socket)
    const connect = configuredDesktopAgentMuxHost(join(userData, 'agentmux.config.json'), join(userData, 'connectors'), true)
    const client = await connect({ id: 'local', kind: 'local' }, store, { connectOnDemand: true })
    try {
      // Shell changes during the lifetime must not change service ownership.
      delete process.env.AGENTMUX_DESKTOP_RESOURCE_REPORT
      for (let i = 0; i < 2; i++) {
        await assert.rejects(callOriginalDesktopHost(client, 'runtime.owner.identity', {}, { transport: 'unix' }),
          { code: 'CONTROL_UNAVAILABLE' })
      }
      assert.deepEqual(calls, resource ? [] : [['start', socket], ['start', socket]], 'Unexpected Host service registration')
      calls.length = 0
      await checkInstalledDesktopHost(store.path, installed, { path: join(userData, 'agentmux.config.json'),
        connectorDirectory: connect.connectorDirectory, installedHost: { executable: process.execPath } })
      assert.deepEqual(calls, resource ? [] : [['reload', installed]], 'Unexpected installed Host reload')
    } finally { await client.dispose() }
  } finally { hooks.deregister(); process.env = inherited }
}

// Exercise the Main ready writer with owner values deliberately different from
// the launch environment. The harness must see an unexpected mount or a rebind.
async function readyReceipt() {
  const tree = ts.createSourceFile('index.ts', await readFile(main, 'utf8'), ts.ScriptTarget.Latest, true)
  const writers = []
  function collect(node) {
    if (ts.isIfStatement(node) && node.expression.getText(tree) === 'process.env.AGENTMUX_DESKTOP_READY_FILE'
        && !node.elseStatement) writers.push(node.getText(tree))
    ts.forEachChild(node, collect)
  }
  collect(tree)
  assert.equal(writers.length, 1)
  const code = ts.transpileModule(writers[0], { compilerOptions: { target: ts.ScriptTarget.ESNext } }).outputText
  const observed = { home: '/observed/h', appData: '/observed/a', userData: '/observed/u', sessionData: '/observed/s' }
  const config = '/source/config', connectors = '/source/connections', store = '/source/sessions'
  const scratch = '/original/scratch', notes = '/mounted/notes'
  const initialConfig = { workspaces: [
    { id: SCRATCH_WORKSPACE_ID, hostId: 'local', path: scratch }, { id: NOTES_WORKSPACE_ID, hostId: 'local', path: notes }
  ] }
  const files = new Map()
  const io = {
    process: { pid: 77, env }, app: { getPath: key => observed[key], getVersion: () => '1' },
    SCRATCH_WORKSPACE_ID, NOTES_WORKSPACE_ID, initialConfig, scratchTopicStorageRoots,
    configStore: { filePath: config }, sessionStore: { path: store }, connectHost: configuredDesktopAgentMuxHost(config, connectors),
    writeFile: (path, bytes) => files.set(path, bytes), rename: (path, target) => files.set(target, files.get(path))
  }
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
  const write = new AsyncFunction(...Object.keys(io), code)
  await write(...Object.values(io))
  const read = () => JSON.parse(files.get(env.AGENTMUX_DESKTOP_READY_FILE))
  assert.deepEqual(read().isolation, { pid: 77, paths: observed, store, config, connectors,
    scratch, notes, motes: '/original/motes', topics: '/original/topics' })
  io.process.env = { AGENTMUX_DESKTOP_READY_FILE: env.AGENTMUX_DESKTOP_READY_FILE }
  await write(...Object.values(io))
  assert.equal('isolation' in read(), false)
}

try {
  for (const directory of Object.values(paths)) await mkdir(directory, { recursive: true })
  check(await load())
  const ordinary = await load({ environment: {} })
  assert.deepEqual(ordinary.entered, { paths: {}, read: [] })
  assert.equal(ordinary.registered, true)
  for (const rejectPath of Object.keys(paths)) await assert.rejects(load({ rejectPath }), new RegExp('path mismatch: ' + rejectPath))
  for (const key of ['HOME', 'AGENTMUX_DESKTOP_USER_DATA', 'AGENTMUX_AGENT_SESSION_STORE']) {
    await assert.rejects(load({ environment: { ...env, [key]: root } }), /original profile/)
  }
  for (const key of ['AGENTMUX_RUNTIME_DIRECTORY', 'AGENTMUX_STATE_DIRECTORY']) {
    await assert.rejects(load({ environment: { ...env, [key]: undefined } }), /original profile/)
  }
  await assert.rejects(load({ ready: true }), /before app ready/)
  for (const change of ["import './index.js'", "void import('./index.js')"]) {
    const source = original.replace("await import('./index.js')", change)
    const mutant = await load({ source })
    assert.throws(() => check(mutant), /Main evaluated before|Entry resolved before/)
  }
  for (const name of Object.keys(paths)) {
    const source = original.replace('app.setPath(name, path)', `if (name !== '${name}') app.setPath(name, path)`)
    await assert.rejects(load({ source }), new RegExp('path mismatch: ' + name))
  }
  await readyReceipt()
  await disconnectedHost(false)
  await disconnectedHost(true)
  await assert.rejects(disconnectedHost(true, ['if (externalResourceHost) return', '']), /Unexpected Host service registration/)
  await assert.rejects(disconnectedHost(true, ['!externalResourceHost && configuration', 'configuration']), /Unexpected installed Host reload/)
  await rename(paths.sessionData, join(root, 'other'))
  await symlink(join(root, 'other'), paths.sessionData)
  await assert.rejects(load(), /redirected: sessionData/)
} finally { await rm(root, { recursive: true }) }
console.log('Private bootstrap verified before Main, in the ready receipt and after Unix Host loss. Registration and reload mutations rejected.')
