import { fixturePath as _hygiene_fixturePath } from "./lib/fixture-values.mjs"
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFile as execFileCallback } from 'node:child_process'
import { promisify } from 'node:util'
import { createRequire } from 'node:module'
import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { AgentMuxFileAgentSessionStore, connectLocalAgentMux } from '../../../packages/core/dist/index.js'
import { AgentMuxSpatialStateStore } from '../../../packages/core/dist/spatial-state.js'
import { runProbeProcess, listProbeProcesses, stopProbeProcesses } from './probe-process.mjs'
import { radixOverlayAliases } from '../../../packages/client-ui/scripts/radix-overlay-aliases.ts'
import { noteParsingAliases } from '../../../packages/client-ui/scripts/note-parsing-aliases.ts'
import { hashTree, hashRuntimeArtifact } from './update-identity.mjs'

const execFile = promisify(execFileCallback)
const desktop = path.resolve(import.meta.dirname, '..')
const root = path.resolve(desktop, '../..')
const fixture = path.join(desktop, 'scripts/fixtures/desktop-focus-navigation')
const evidence = path.resolve(process.argv[2] ?? path.join(root, '.tmp/focus-native-last'))
const diagnosticOnly = process.env.AGENTMUX_FOCUS_PROOF_DIAGNOSTIC === 'delayed-input'
const require = createRequire(path.join(desktop, 'package.json'))
const { build } = await import(pathToFileURL(require.resolve('vite')).href)
const electron = process.env.AGENTMUX_PROOF_ELECTRON_PATH ?? require('electron')
const privateRoot = await fs.realpath(await fs.mkdtemp(_hygiene_fixturePath("tmp/amx-focus-")))
const privateCore = path.join(privateRoot, 'node_modules/@agentmux/core')
const hash = value => createHash('sha256').update(value).digest('hex')
const files = async directory => (await Promise.all((await fs.readdir(directory, { withFileTypes: true })).map(entry => entry.isDirectory()
  ? files(path.join(directory, entry.name)) : [path.join(directory, entry.name)]))).flat()
const workspaceMoveHelper = path.join(desktop, 'resources/bin/agentmux-workspace-move')
const sourceFiles = [workspaceMoveHelper, new URL(import.meta.url).pathname, path.join(desktop, 'scripts/probe-process.mjs'),
  path.join(desktop, 'scripts/update-identity.mjs'),
  path.join(root, 'packages/client-ui/scripts/radix-overlay-aliases.ts'),
  path.join(root, 'packages/client-ui/scripts/note-parsing-aliases.ts'),
  path.join(desktop, 'scripts/fixtures/terminal-wheel/xterm-instrumented.ts'), ...await files(fixture),
  ...await files(path.join(root, 'packages/client-ui/src')), ...await files(path.join(root, 'packages/client-ui/dist')),
  ...await files(path.join(root, 'apps/host/src')), ...await files(path.join(root, 'apps/host/dist')), path.join(desktop, 'test/helpers/client-ui-render.tsx'),
  path.join(root, 'test/fixtures/stored-demand.mjs'),
  ...await files(path.join(desktop, 'src')), ...await files(path.join(root, 'packages/core/src')),
  ...await files(path.join(root, 'packages/core/dist')), ...await files(path.join(root, 'packages/core/vendor/ctxmux')),
  ...await files(path.join(root, 'packages/core/bin')), ...await files(path.join(root, 'packages/layout/src')),
  ...await files(path.join(root, 'packages/demand/src')), ...await files(path.join(root, 'packages/demand/dist')),
  path.join(root, 'packages/layout/package.json'),
  path.join(root, 'packages/demand/package.json'),
  path.join(root, 'packages/core/package.json'), path.join(root, 'packages/core/scripts/build.mjs'),
  path.join(root, 'packages/core/test/fixtures/fake-codex-cli.mjs'), path.join(root, 'pnpm-lock.yaml'), electron]
const hashes = async () => Object.fromEntries(await Promise.all(sourceFiles.map(async file => [path.relative(root, file), hash(await fs.readFile(file))])))
const names = ['AGENTMUX_RUNTIME_DIRECTORY', 'AGENTMUX_STATE_DIRECTORY', 'AGENTMUX_SPATIAL_STATE_STORE', 'AGENTMUX_MESSAGE_QUEUE_PATH']
// This private shell loads the fixture Main, not the packaged Desktop out directory.
async function privateShellIdentity() {
  const shell = hash(JSON.stringify({
    executable: hash(await fs.readFile(electron)),
    preload: hash(await fs.readFile(path.join(fixture, 'preload.cjs'))),
    main: await hashTree(privateRoot, ['out/main', 'resources/bin']),
    core: await hashTree(privateCore, ['package.json', 'bin', 'dist'])
  }))
  return { shell, ctxmux: await hashRuntimeArtifact(privateCore, 'vendor/ctxmux') }
}
const previousEnvironment = new Map(names.map(name => [name, process.env[name]]))
const receipt = { schema: 'agentmux.desktop-focus-navigation.native.v1', passed: false, phases: [],
  scope: diagnosticOnly ? 'diagnostic-delayed-input-only' : 'three-ordinary-generations',
  candidate: null, privateRoot, inputs: null, inputsAfter: null, compiled: null, cleanup: null,
  limitations: [
    'Only this invocation owns the private App profile, Control socket, durable Session store and ctxmux daemon.',
    'Ordinary independent Electron generations load the actual App/Store/Mote/caret owners through the production Control bridge.',
    'The first private Electron process stages its own managed Hook interpreter. This checks navigation, not cold interpreter publication latency.',
    'The native Provider executable is the repository fake Codex CLI with authenticated hooks and a real Provider native handle; this does not assert upstream Provider behavior.',
    'A private Files adapter supplies the Host Main reader with the saved MOTE.md for the actual CLI-created Agent. Dialogue history is empty in this fixture.',
    'Renderer API boundaries for config, files and provider discovery are private. Session lifecycle, attachment, bytes, optional warm shells, Scratch resource owner and Demand durability are real.',
    'The empty initial snapshot is one explicit private boundary fault, followed by real canonical reconciliation; no production outage is asserted.',
    'Tab/Region/layout restoration reads the same Core spatial store with filesystem and directory-sync ACK. UI preferences and drafts retain their original Chromium writer; its flush request alone is not a disk ACK.',
    'Screenshots are capture evidence requiring independent human/Agent visual review; capture success does not sign aesthetic acceptance.'
  ] }
let client
await fs.mkdir(evidence, { recursive: true })
const privateEnvironment = () => {
  process.env.AGENTMUX_RUNTIME_DIRECTORY = path.join(privateRoot, 'runtime')
  process.env.AGENTMUX_STATE_DIRECTORY = path.join(privateRoot, 'runtime', 'state')
  process.env.AGENTMUX_SPATIAL_STATE_STORE = path.join(privateRoot, 'runtime', 'state', 'spatial-state.json')
  process.env.AGENTMUX_MESSAGE_QUEUE_PATH = path.join(privateRoot, 'messages.ndjson')
}
try {
  const privateMoveHelper = path.join(privateRoot, 'resources/bin/agentmux-workspace-move')
  const env = Object.fromEntries(['PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'TMPDIR', 'SHELL', 'USER', 'LOGNAME']
    .filter(name => process.env[name] !== undefined).map(name => [name, process.env[name]]))
  Object.assign(env, {
    HOME: path.join(privateRoot, 'home'), XDG_CACHE_HOME: path.join(privateRoot, 'cache'),
    XDG_CONFIG_HOME: path.join(privateRoot, 'home/.config'), XDG_DATA_HOME: path.join(privateRoot, 'home/.local/share'),
    AGENTMUX_WORKSPACE_MOVE_HELPER: privateMoveHelper, CODEX_HOME: path.join(privateRoot, 'codex-private'),
    AGENTMUX_RUNTIME_DIRECTORY: path.join(privateRoot, 'runtime'),
    AGENTMUX_STATE_DIRECTORY: path.join(privateRoot, 'runtime', 'state'),
    AGENTMUX_SPATIAL_STATE_STORE: path.join(privateRoot, 'runtime', 'state', 'spatial-state.json'),
    AGENTMUX_MESSAGE_QUEUE_PATH: path.join(privateRoot, 'messages.ndjson'),
    ...(diagnosticOnly ? { AGENTMUX_FOCUS_PROOF_DIAGNOSTIC: 'delayed-input' } : {})
  })
  const git = (...args) => execFile('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd: root, env, maxBuffer: 32 * 1024 * 1024 })
  const [commit, tree, diff] = await Promise.all([
    git('rev-parse', 'HEAD'),
    git('rev-parse', 'HEAD^{tree}'),
    git('diff', '--binary', 'HEAD')])
  receipt.candidate = { commit: commit.stdout.trim(), tree: tree.stdout.trim(), diffSha256: hash(diff.stdout) }
  receipt.inputs = await hashes()
  // ScratchTopics resolves the native helper from the compiled Desktop Main location.
  await fs.mkdir(path.dirname(privateMoveHelper), { recursive: true })
  await fs.copyFile(workspaceMoveHelper, privateMoveHelper)
  assert.equal(hash(await fs.readFile(privateMoveHelper)), receipt.inputs[path.relative(root, workspaceMoveHelper)])
  for (const directory of ['repo', 'target', 'empty', 'scratch', 'home', 'appData', 'userData', 'sessionData', 'cache']) await fs.mkdir(path.join(privateRoot, directory))
  await git('init', '-b', 'main', path.join(privateRoot, 'repo'))
  await fs.writeFile(path.join(privateRoot, 'repo/input.txt'), 'Private focus proof source\n')
  await git('-C', path.join(privateRoot, 'repo'), 'add', 'input.txt')
  await git('-C', path.join(privateRoot, 'repo'), '-c', 'user.name=Private proof', '-c', 'user.email=proof@invalid', 'commit', '--no-verify', '-m', 'Private input')
  await git('-C', path.join(privateRoot, 'repo'), 'worktree', 'add', '-b', 'side', path.join(privateRoot, 'repo-side'))
  await fs.mkdir(path.join(privateRoot, 'node_modules/@agentmux'), { recursive: true })
  await fs.mkdir(privateCore)
  // A compiled candidate is immutable for all ordinary processes and public CLI calls.
  // Source SHA remains checked before/after; a peer build cannot replace this loaded artifact.
  for (const name of ['package.json', 'dist', 'bin', 'vendor']) await fs.cp(path.join(root, 'packages/core', name), path.join(privateCore, name), { recursive: true })
  await fs.symlink(path.join(root, 'packages/core/node_modules'), path.join(privateCore, 'node_modules'))
  // The bundled Host uses a dynamic native require from the private Main.
  await fs.symlink(path.join(root, 'apps/host/node_modules/fs-native-extensions'), path.join(privateRoot, 'node_modules/fs-native-extensions'))
  await fs.symlink(path.join(root, 'packages/demand'), path.join(privateRoot, 'node_modules/@agentmux/demand'))
  await fs.copyFile(path.join(root, 'packages/core/test/fixtures/fake-codex-cli.mjs'), path.join(privateRoot, 'fake-codex-cli.mjs'))
  await build({ configFile: false, root: fixture, base: './', logLevel: 'error',
    define: { __AGENTMUX_WEB_PREVIEW__: 'true', 'process.env.NODE_ENV': '"production"', __TERMINAL_WHEEL_UMD_URL__: '"unused"' },
    resolve: { dedupe: ['react', 'react-dom'], alias: [
      { find: /^@xterm\/xterm$/, replacement: path.join(desktop, 'scripts/fixtures/terminal-wheel/xterm-instrumented.ts') },
      ...Object.entries({ ...radixOverlayAliases, ...noteParsingAliases }).map(([find, replacement]) => ({ find, replacement }))
    ] },
    worker: { format: 'es' },
    build: { target: 'esnext', minify: false, reportCompressedSize: false, outDir: path.join(privateRoot, 'renderer'), emptyOutDir: true } })
  await build({ configFile: false, root: fixture, logLevel: 'error', ssr: { noExternal: true },
    build: { ssr: path.join(fixture, 'main.ts'), target: 'node22', outDir: path.join(privateRoot, 'out/main'), emptyOutDir: true,
      rollupOptions: { external: ['electron', '@agentmux/core', '@agentmux/demand', /^@agentmux\/core\//],
        output: { format: 'es', entryFileNames: 'main.mjs' } } } })
  await fs.copyFile(path.join(fixture, 'bootstrap.cjs'), path.join(privateRoot, 'out/main/bootstrap.cjs'))
  receipt.compiled = Object.fromEntries(await Promise.all([...await files(path.join(privateRoot, 'renderer')), ...await files(path.join(privateRoot, 'out/main'))]
    .map(async file => [path.relative(privateRoot, file), hash(await fs.readFile(file))])))
  receipt.coreArtifact = Object.fromEntries(await Promise.all([path.join(privateCore, 'package.json'), ...await files(path.join(privateCore, 'dist')), ...await files(path.join(privateCore, 'bin')), ...await files(path.join(privateCore, 'vendor'))]
    .map(async file => [path.relative(privateCore, file), hash(await fs.readFile(file))])))
  for (const [file, digest] of Object.entries(receipt.coreArtifact)) assert.equal(digest, receipt.inputs[path.join('packages/core', file)], `Loaded Core candidate: ${file}`)
  receipt.updateIdentity = await privateShellIdentity()
  const rendererFiles = Object.fromEntries(Object.entries(receipt.compiled).filter(([file]) => file.startsWith('renderer/')).map(([file, digest]) => [file.slice('renderer/'.length), digest]))
  const rendererId = hash(JSON.stringify({ identity: receipt.updateIdentity, files: Object.entries(rendererFiles).sort() }))
  receipt.rendererRelease = { id: rendererId, identity: receipt.updateIdentity, files: rendererFiles }
  receipt.privateEnvironment = Object.fromEntries(names.map(name => [name, env[name]]))
  const spatialState = new AgentMuxSpatialStateStore(env.AGENTMUX_SPATIAL_STATE_STORE)
  for (const phase of diagnosticOnly ? ['seed'] : ['seed', 'restore', 'empty-restore']) {
    const phaseRoot = path.join(privateRoot, `phase-${phase}`)
    await fs.mkdir(phaseRoot)
    const stderr = []
    const exit = await runProbeProcess(electron, [path.join(privateRoot, 'out/main/bootstrap.cjs'), path.join(privateRoot, 'renderer/index.html'),
      privateRoot, phase, path.join(fixture, 'preload.cjs'), evidence, process.execPath, path.join(privateCore, 'bin/amux'),
      receipt.candidate.commit, receipt.candidate.tree, rendererId, JSON.stringify(receipt.updateIdentity), phaseRoot],
      { temporaryRoot: phaseRoot, cwd: root, env, timeoutMs: phase === 'seed' ? 600000 : 180000,
        onLine: line => { stderr.push(line.slice(0, 2000)); process.stderr.write(`${phase}: ${line.slice(0, 400)}\n`) } })
    const entry = { phase, exit, stderr }; receipt.phases.push(entry)
    await fs.writeFile(path.join(evidence, `${phase}-stderr.log`), stderr.join('\n'))
    const native = await fs.readFile(path.join(evidence, `${phase}.json`), 'utf8').then(JSON.parse).catch(error => ({
      passed: false, failure: { name: error.name, message: `No native phase receipt; see preserved ${phase}-stderr.log: ${error.message}` } }))
    entry.native = native
    assert.equal(exit.timedOut, false, `${phase} watchdog fired`)
    assert.equal(exit.exitCode, 0, native.failure?.message)
    assert.equal(native.passed, true)
    const independentSpatial = await spatialState.read()
    assert.ok(independentSpatial && independentSpatial.graph.tabs.length > 0 && independentSpatial.graph.regions.length > 0, 'The driver reads a nonempty original Core spatial document after the ordinary App exits')
    assert.deepEqual(independentSpatial, native.spatialState, 'Independent driver and ordinary App read the same exact durable Core revision and graph')
    entry.spatialState = independentSpatial
    privateEnvironment()
    client ??= await connectLocalAgentMux({ store: new AgentMuxFileAgentSessionStore(path.join(privateRoot, 'agent-sessions.json')) })
    receipt.runtimeIdentity = client.runtimeIdentity()
    const current = (await client.listRuns()).filter(one => one.state === 'running').map(one => ({ runId: one.runId, pid: one.pid,
      kind: one.kind, agentSessionId: one.agentSessionId, workspacePath: one.workspacePath })).sort((a, b) => a.runId.localeCompare(b.runId))
    assert.ok(current.length >= 4, 'All four private Agent Runs survive; optional warm owners are not excluded')
    if (phase === 'seed') {
      const setup = native.steps.find(one => one.name === 'authorized-initial-setup')?.facts
      assert.ok(setup, 'The initial public Agent setup receipt is present')
      const agents = ['source', 'target', 'mote', 'topic'].map(key => setup[key].agent)
      assert.equal(new Set(agents.map(one => one.agentSessionId)).size, 4, 'Four distinct Agent SIDs were actually created')
      for (const one of agents) {
        const running = current.find(run => run.runId === one.runId)
        assert.ok(running && Number.isSafeInteger(running.pid) && running.pid > 0, 'Each created Agent has a live observed Run PID')
        assert.equal(running.kind, 'agent'); assert.equal(running.agentSessionId, one.agentSessionId); assert.equal(running.workspacePath, one.cwd)
      }
      assert.deepEqual(native.persisted.map(one => ({ agentSessionId: one.agentSessionId, runId: one.run.runId,
        workspacePath: one.workspacePath,
        creation: { createOperationId: one.creation.createOperationId, initialPrompt: one.creation.initialPrompt } })).sort((a, b) => a.agentSessionId.localeCompare(b.agentSessionId)),
        agents.map(one => ({ agentSessionId: one.agentSessionId, runId: one.runId, workspacePath: one.cwd,
          creation: { createOperationId: one.createOperationId, initialPrompt: one.initialPrompt } })).sort((a, b) => a.agentSessionId.localeCompare(b.agentSessionId)),
      'The nonempty durable Session store matches the four actual public setup receipts')
      for (const one of native.persisted) {
        const handle = one.nativeHandle
        assert.equal(handle?.kind, 'provider', 'Each original durable Session has its acquired native handle')
        assert.equal(handle.sessionId, 'native-' + one.agentSessionId)
        assert.equal(handle.transcriptPath, path.join(privateRoot, 'codex-private/sessions', 'rollout-' + one.agentSessionId + '.jsonl'))
        const metadata = JSON.parse((await fs.readFile(handle.transcriptPath, 'utf8')).split('\n', 1)[0])
        assert.equal(metadata.payload.id, handle.sessionId)
        assert.equal(metadata.payload.cwd, one.workspacePath)
      }
      receipt.originalRuns = current; receipt.originalSessions = native.persisted
    }
    else {
      assert.deepEqual(current, receipt.originalRuns, 'Ordinary restart neither replaces healthy Runs nor creates optional shells')
      assert.deepEqual(native.persisted, receipt.originalSessions, 'SID/native handle/creation/cwd survive independently')
      receipt.survivingRuns = current
    }
  }
  if (!diagnosticOnly) assert.equal(new Set(receipt.phases.map(one => one.native.pid)).size, 3, 'Independent ordinary App processes are observed')
  receipt.inputsAfter = await hashes()
  assert.deepEqual(receipt.inputsAfter, receipt.inputs, 'Source or compiled Core input changed during verification')
  receipt.updateIdentityAfter = await privateShellIdentity()
  assert.deepEqual(receipt.updateIdentityAfter, receipt.updateIdentity, 'Loaded private shell/ctxmux identity changed during verification')
  if (diagnosticOnly) receipt.diagnosticPassed = true
  else receipt.passed = true
} catch (error) { receipt.failure = { name: error.name, message: error.message, stack: error.stack } }
finally {
  const errors = []
  try { receipt.inputsAfter ??= await hashes(); receipt.sourceUnchanged = JSON.stringify(receipt.inputsAfter) === JSON.stringify(receipt.inputs) }
  catch (error) { receipt.sourceObservationFailure = error.message }
  try {
    const existingPrivateRuntime = await fs.stat(path.join(privateRoot, 'runtime', 'ctxmux.sock')).then(one => one.isSocket()).catch(() => false)
    if (!client && existingPrivateRuntime) {
      privateEnvironment()
      client = await connectLocalAgentMux({ store: new AgentMuxFileAgentSessionStore(path.join(privateRoot, 'agent-sessions.json')) })
    }
    if (client) {
      try {
        // Each managed Run belongs to its Agent. Use the last durable pairing,
        // including any replacement created by Restart in the previous process.
        const store = new AgentMuxFileAgentSessionStore(path.join(privateRoot, 'agent-sessions.json'))
        const running = new Set((await client.listRuns()).filter(run => run.state === 'running').map(run => run.runId))
        for (const session of await store.load()) {
          if (running.has(session.run.runId)) await client.stopAgent(session.agentSessionId, session.run)
        }
      } finally { await client.dispose() }
    }
  } catch (error) { errors.push(error.message) }
  try { await stopProbeProcesses(process.pid + 1_000_000_000, privateRoot) } catch (error) { errors.push(error.message) }
  receipt.cleanup = { errors, remaining: null, temporaryRootRemoved: false }
  try {
    receipt.cleanup.remaining = await listProbeProcesses(-1, privateRoot)
    if (receipt.cleanup.remaining.length === 0) {
      await fs.rm(privateRoot, { recursive: true, force: true })
      receipt.cleanup.temporaryRootRemoved = true
    }
  } catch (error) { errors.push(error.message) }
  for (const [name, value] of previousEnvironment) { if (value === undefined) delete process.env[name]; else process.env[name] = value }
  await fs.writeFile(path.join(evidence, 'receipt.json'), JSON.stringify(receipt, null, 2))
}
assert.deepEqual(receipt.cleanup.errors, [])
assert.deepEqual(receipt.cleanup.remaining, [])
assert.equal(receipt.cleanup.temporaryRootRemoved, true)
assert.equal(diagnosticOnly ? receipt.diagnosticPassed : receipt.passed, true, receipt.failure?.message)
console.log(JSON.stringify({ passed: receipt.passed, diagnosticPassed: receipt.diagnosticPassed, scope: receipt.scope,
  candidate: receipt.candidate, phases: receipt.phases.map(one => ({ phase: one.phase, pid: one.native.pid })), survivingRuns: receipt.survivingRuns, cleanup: receipt.cleanup }))
