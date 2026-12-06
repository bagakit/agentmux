import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { extname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { listProbeProcesses, runProbeProcess, stopProbeProcesses } from './probe-process.mjs'
import { sourceAliases } from './fixtures/launcher-launchpad/vitest.owning.config.mts'

const desktop = resolve(import.meta.dirname, '..'), root = resolve(desktop, '../..')
const fixture = join(desktop, 'scripts/fixtures/focus-project-launcher')
const require = createRequire(join(desktop, 'package.json'))
const { build } = await import(pathToFileURL(require.resolve('vite')).href)
const electron = process.env.AGENTMUX_PROOF_ELECTRON_PATH ?? require('electron')
const flag = process.argv.indexOf('--evidence')
const evidence = resolve(flag < 0 ? '.tmp/focus-project-launcher' : process.argv[flag + 1])
const coreFlag = process.argv.indexOf('--core-package')
const corePackage = resolve(coreFlag < 0 ? join(root, 'packages/core') : process.argv[coreFlag + 1])
const xtermModule = process.env.AGENTMUX_PROOF_XTERM_MODULE
const scenario = process.argv.includes('--mutation-only') ? 'mutation' : process.argv.includes('--baseline-only') ? 'baseline' : 'both'
const retainedLaunchMutant = process.argv.includes('--retained-launch-mutant')
const temporary = await mkdtemp(join(tmpdir(), 'amux-focus-launch-'))
const host = join(root, 'apps/host')
const hostPackage = JSON.parse(await readFile(join(host, 'package.json'), 'utf8'))
const hostAliases = Object.entries(hostPackage.exports).map(([key, value]) => ({
  find: '@agentmux/host' + key.slice(1), replacement: join(host, value.import.replace('./dist/', 'src/').replace(/\.js$/u, '.ts'))
})).sort((left, right) => right.find.length - left.find.length)
const product = join(desktop, 'src/renderer/src/components/FocusProjectLauncher.tsx')
const placement = join(desktop, 'src/renderer/src/lib/focus-project-launcher.ts')
const desktopApi = join(desktop, 'src/renderer/src/lib/api.ts')
const hash = value => createHash('sha256').update(value).digest('hex')
const receipt = { schema: 'agentmux.focus-project-launcher.v1', passed: false, phases: [],
  boundary: 'Actual App, Focus, Launcher, native user document and Main SQLite storage in Electron with real private Core, Provider fixture and spatial store. A private IPC harness injects a refusal, holds replies and exercises an abrupt Desktop exit.' }
await mkdir(evidence, { recursive: true })
let stage = 'prepare'
let server
try {
  if (xtermModule) receipt.xtermModule = { path: xtermModule, sha256: hash(await readFile(xtermModule)) }
  await symlink(join(desktop, 'node_modules'), join(temporary, 'node_modules'))
  const coreEntry = join(corePackage, 'dist/index.js')
  await import(pathToFileURL(coreEntry).href)
  receipt.corePackage = { path: corePackage, entrySha256: hash(await readFile(coreEntry)) }
  stage = 'build-private-main'
  const exports = JSON.parse(await readFile(join(corePackage, 'package.json'), 'utf8')).exports
  await build({ configFile: false, root: fixture, logLevel: 'error', resolve: { alias: hostAliases },
    ssr: { noExternal: ['@agentmux/core'] },
    plugins: [{ name: 'private-core-package', enforce: 'pre', resolveId(id) {
      if (id !== '@agentmux/core' && !id.startsWith('@agentmux/core/')) return
      const target = exports['.' + id.slice('@agentmux/core'.length)]
      if (!target) throw new Error('The exact Core distribution is missing export ' + id)
      return { id: resolve(corePackage, typeof target === 'string' ? target : target.import), external: true }
    } }],
    build: { ssr: join(fixture, 'main.ts'), target: 'node22', outDir: join(temporary, 'main'), emptyOutDir: true,
      rollupOptions: { external: ['electron'], output: { format: 'es', entryFileNames: 'main.mjs' } } } })
  const mutations = ['mutation', 'duplicate-location', 'wrong-pane-preview', 'duplicate-draft-label', 'repeated-location-resolution']
  const variants = retainedLaunchMutant ? ['retained-launch'] : scenario === 'both' ? ['baseline', ...mutations] : scenario === 'mutation' ? mutations : ['baseline']
  for (const [index, variant] of variants.entries()) {
    stage = 'build-' + variant
    // Keep private Unix sockets within the platform path budget for every variant.
    const variantRoot = join(temporary, 'case-' + index)
    for (const workspace of ['alpha', 'beta', 'beta-feature']) {
      await mkdir(join(variantRoot, workspace), { recursive: true })
      await writeFile(join(variantRoot, workspace, 'README.md'), 'Original workface fixture\n')
    }
    const bundle = await build({ configFile: false, root: fixture, base: './', logLevel: 'error', worker: { format: 'es' },
      resolve: { alias: [
        ...(xtermModule ? [{ find: /^@xterm\/xterm$/u, replacement: xtermModule }] : []),
        ...hostAliases, ...sourceAliases
      ] },
      define: { __AGENTMUX_WEB_PREVIEW__: 'false', __TERMINAL_WHEEL_UMD_URL__: '"unused"', 'process.env.NODE_ENV': '"production"' },
      plugins: [{ name: 'private-launcher-ipc-ports', enforce: 'pre', transform(source, id) {
        if (id !== desktopApi) return
        const anchor = 'export const api = __AGENTMUX_WEB_PREVIEW__ ? mockApi : requireDesktopApi()'
        assert.equal(source.split(anchor).length, 2)
        return { code: source.replace(anchor, 'export const api = mockApi'), map: null }
      } }, ...(variant === 'baseline' ? [] : [{
        name: 'mutate-focus-project-launcher', enforce: 'pre',
        transform(source, id) {
          if (variant === 'duplicate-location') {
            if (id !== placement) return
            const anchor = 'if (ordinary || topic || directoryTopic && !zone.projectTopic?.archived) result.set(key, target)'
            assert.equal(source.split(anchor).length, 2)
            const code = source.replace(anchor, 'if (ordinary || topic || !project.collection) result.set(key, target)')
            receipt.loadedLocationMutation = { original: hash(source), changed: hash(code) }
            return { code, map: null }
          }
          if (id !== product) return
          if (variant === 'retained-launch') {
            const anchor = '{target ? <div className="focus-project-launcher__body">'
            assert.equal(source.split(anchor).length, 2)
            const code = source.replace(anchor, '{target && !opened.retained ? <div className="focus-project-launcher__body">')
            receipt.loadedRetainedLaunchMutation = { original: hash(source), changed: hash(code) }
            return { code, map: null }
          }
          if (variant === 'duplicate-draft-label' || variant === 'repeated-location-resolution') {
            const anchor = variant === 'duplicate-draft-label'
              ? "savedPane.count > 1 ? `Saved setup ${++savedPane.seen}` : 'Saved setup'"
              : 'select(target, owner, targets)'
            const replacement = variant === 'duplicate-draft-label' ? "'Saved setup'" : 'select(target, owner)'
            assert.equal(source.split(anchor).length, 2)
            const code = source.replace(anchor, replacement)
            receipt[variant === 'duplicate-draft-label' ? 'loadedDraftLabelMutation' : 'loadedResolutionMutation'] =
              { original: hash(source), changed: hash(code) }
            return { code, map: null }
          }
          if (variant === 'wrong-pane-preview') {
            const anchor = 'groupLeafId(node) === pane || undefined'
            assert.equal(source.split(anchor).length, 2)
            const code = source.replace(anchor, 'false')
            receipt.loadedPaneMutation = { original: hash(source), changed: hash(code) }
            return { code, map: null }
          }
          const anchor = '    update({ ...owner, target, issue: undefined, retained: undefined })'
          assert.equal(source.split(anchor).length, 2)
          const code = source.replace(anchor,
            '    useAppStore.getState().openLauncher({ workspaceId: target.workspaceId, displayWorkspaceId: target.displayWorkspaceId, tabGroupId: target.groupId, zoneId: target.zoneId })\n' + anchor)
          receipt.loadedMutation = { original: hash(source), changed: hash(code) }
          return { code, map: null }
        }
      }]), { name: 'observe-focus-launcher-resolution', enforce: 'pre', transform(source, id) {
        if (id !== placement) return
        const anchor = 'export function focusLauncherTargets(project: FocusLauncherProject): FocusLauncherTarget[] {'
        assert.equal(source.split(anchor).length, 2)
        return { code: source.replace(anchor, anchor + "\n  window.dispatchEvent(new Event('focus-launcher-proof-resolve'))"), map: null }
      } }],
      build: { target: 'esnext', write: false, reportCompressedSize: false } })
    const artifacts = new Map((Array.isArray(bundle) ? bundle : [bundle]).flatMap(result =>
      result.output.map(file => ['/' + file.fileName, file.type === 'asset' ? file.source : file.code])))
    const contentTypes = new Map([['.html', 'text/html'], ['.js', 'text/javascript'], ['.css', 'text/css'],
      ['.svg', 'image/svg+xml'], ['.wasm', 'application/wasm'], ['.png', 'image/png'], ['.woff2', 'font/woff2']])
    assert.ok(artifacts.has('/index.html'))
    server = createServer((request, response) => {
      const pathname = new URL(request.url, 'http://127.0.0.1').pathname, data = artifacts.get(pathname)
      if (data === undefined) { response.writeHead(404).end(); return }
      response.writeHead(200, { 'Content-Type': contentTypes.get(extname(pathname)) ?? 'application/octet-stream' }).end(data)
    })
    await new Promise((accept, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', accept) })
    const page = `http://127.0.0.1:${server.address().port}/index.html`
    if (variant === 'mutation') assert.ok(receipt.loadedMutation, 'The actual production component must load the mutation')
    if (variant === 'duplicate-location') assert.ok(receipt.loadedLocationMutation, 'The actual destination resolver must load the mutation')
    if (variant === 'wrong-pane-preview') assert.ok(receipt.loadedPaneMutation, 'The actual pane preview must load the mutation')
    if (variant === 'duplicate-draft-label') assert.ok(receipt.loadedDraftLabelMutation, 'The actual option renderer must load the draft-label mutation')
    if (variant === 'repeated-location-resolution') assert.ok(receipt.loadedResolutionMutation, 'The actual Launcher opener must load the repeated-resolution mutation')
    const env = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) =>
      name !== 'ELECTRON_RUN_AS_NODE' && !name.startsWith('AGENTMUX_'))),
      AGENTMUX_RUNTIME_DIRECTORY: join(variantRoot, 'runtime'),
      AGENTMUX_STATE_DIRECTORY: join(variantRoot, 'runtime/state'), AGENTMUX_SPATIAL_STATE_STORE: join(variantRoot, 'runtime/state/spatial.json'),
      AGENTMUX_AGENT_SESSION_STORE: join(variantRoot, 'agent-sessions.json'), AGENTMUX_HOST_CONFIGURATION_PATH: join(variantRoot, 'config.json'),
      AGENTMUX_MOTE_CONFIGURATION_PATH: join(variantRoot, 'config.json'), AGENTMUX_CONNECTOR_DIRECTORY: join(variantRoot, 'connectors'),
      AGENTMUX_MESSAGE_QUEUE_PATH: join(variantRoot, 'messages.ndjson'), CODEX_HOME: join(variantRoot, 'codex') }
    if (variant === 'retained-launch') assert.ok(receipt.loadedRetainedLaunchMutation, 'The project Launcher must load the old blocking behavior')
    for (const phase of variant === 'baseline' || variant === 'retained-launch' ? ['seed', 'restore', 'pending'] : [variant]) {
      stage = phase
      const lines = [], phaseRoot = join(variantRoot, 'phase-' + phase)
      await mkdir(phaseRoot)
      const exit = await runProbeProcess(electron, [join(temporary, 'main/main.mjs'), page, variantRoot, phase,
        join(desktop, 'scripts/fixtures/focus-project-history/preload.cjs'), evidence, process.execPath,
        join(root, 'packages/core/test/fixtures/fake-codex-cli.mjs')], {
        temporaryRoot: phaseRoot, cwd: root, env, timeoutMs: phase === 'seed' || phase === 'restore' ? 90_000 : 45_000,
        onLine: line => lines.push(line.slice(0, 1800))
      })
      await writeFile(join(evidence, phase + '.log'), lines.join('\n'))
      const actual = await readFile(join(evidence, phase + '.json'), 'utf8').then(JSON.parse).catch(cause => {
        throw new Error(`${phase} produced no readable receipt (exit ${exit.exitCode}, signal ${exit.exitSignal}, timeout ${exit.timedOut}). ${lines.at(-1) ?? 'No process output'}`, { cause })
      })
      receipt.phases.push({ phase, exit, actual })
      assert.equal(exit.timedOut, false)
      if (phase === 'mutation') {
        assert.equal(exit.exitCode, 1)
        assert.match(actual.failure?.message ?? '', /Opening the virtual Launcher must add zero Tabs/)
        receipt.mutationRejected = true
      } else if (phase === 'duplicate-location') {
        assert.equal(exit.exitCode, 1)
        assert.match(actual.failure?.message ?? '', /Same-directory Zones must not repeat/)
        receipt.locationMutationRejected = true
      } else if (phase === 'wrong-pane-preview') {
        assert.equal(exit.exitCode, 1)
        assert.match(actual.failure?.message ?? '', /Each picture highlights the actual destination pane/)
        receipt.paneMutationRejected = true
      } else if (phase === 'duplicate-draft-label' || phase === 'repeated-location-resolution') {
        assert.equal(exit.exitCode, 1)
        const duplicateLabel = phase === 'duplicate-draft-label'
        assert.match(actual.failure?.message ?? '', duplicateLabel
          ? /Saved setups in one pane have distinct visible labels/
          : /Opening with the confirmed default enumerates project locations once/)
        receipt[duplicateLabel ? 'draftLabelMutationRejected' : 'resolutionMutationRejected'] = true
      } else if (phase === 'restore') {
        assert.equal(actual.passed, true, actual.failure?.message)
        assert.equal(exit.exitSignal, 'SIGKILL', 'The original Desktop must exit before the pending receipt')
      } else if (phase === 'pending' && variant === 'retained-launch') {
        assert.equal(exit.exitCode, 1)
        assert.match(actual.failure?.message ?? '', /A retained creation must leave the new Agent form available/)
        receipt.retainedLaunchMutationRejected = true
      } else assert.equal(exit.exitCode, 0, actual.failure?.message)
    }
    await new Promise((accept, reject) => server.close(error => error ? reject(error) : accept()))
    server = undefined
  }
  const pids = receipt.phases.filter(phase => phase.actual.passed).map(phase => phase.actual.pid)
  assert.equal(new Set(pids).size, pids.length, 'Restart uses distinct Electron processes')
  receipt.passed = true
} catch (error) {
  receipt.failure = { stage, message: error.message, stack: error.stack }
  console.error(error.message)
  process.exitCode = 1
} finally {
  if (server) server.close()
  let remaining = await listProbeProcesses(-1, temporary)
  if (remaining.length) {
    await stopProbeProcesses(-1, temporary)
    remaining = await listProbeProcesses(-1, temporary)
  }
  receipt.cleanup = { remaining, rootRemoved: false }
  if (!remaining.length) { await rm(temporary, { recursive: true, force: true }); receipt.cleanup.rootRemoved = true }
  else process.exitCode = 1
  await writeFile(join(evidence, 'launcher-receipt.json'), JSON.stringify(receipt, null, 2) + '\n')
}
console.log(JSON.stringify({ passed: receipt.passed, receipt: join(evidence, 'launcher-receipt.json'), failure: receipt.failure }))
