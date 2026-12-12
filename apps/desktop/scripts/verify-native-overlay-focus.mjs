import { browserSourceBuild } from '../../../packages/browser/scripts/source-build.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFile, writeFile, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'

const root = process.cwd(), require = createRequire(resolve('apps/desktop/package.json'))
const { build } = browserSourceBuild(createRequire(require.resolve('vite'))('esbuild'))
const sourcePath = resolve('apps/desktop/src/main/native-overlay-surfaces.ts'), source = await readFile(sourcePath, 'utf8')
// Background paint and input receipts do not qualify system focus. Keep the
// last foreground result and its focus mutation independent of this narrower run.
const background = process.argv.includes('--background')
const out = resolve(background ? '.tmp/native/overlay-focus' : '.tmp/native-overlay-focus'), work = await mkdtemp(join(tmpdir(), 'agentmux-overlay-focus-'))
await mkdir(out, { recursive: true })
for (const name of ['receipt.json', 'source.json', 'projection-focus-mutant.json', 'missing-wheel-mutant.json', 'frozen-frame-mutant.json', 'silent-preload-mutant.json', 'missing-preload.json', 'restored-source.json']) await rm(join(out, name), { force: true })
const core = JSON.parse(await readFile('packages/core/package.json', 'utf8'))
const alias = Object.fromEntries(Object.entries(core.exports).filter(([, value]) => value.import).map(([key, value]) => [
  key === '.' ? '@agentmux/core' : '@agentmux/core/' + key.slice(2), resolve('packages/core', value.import.replace('./dist/', './src/'))
]))
const base = { bundle: true, logLevel: 'silent', alias, absWorkingDir: root }
const proofInputs = ['apps/desktop/electron.vite.config.ts', 'apps/desktop/scripts/verify-native-overlay-focus.mjs', 'apps/desktop/scripts/fixtures/native-overlay-focus/main.ts', 'apps/desktop/scripts/fixtures/native-overlay-focus/renderer.tsx', 'apps/desktop/scripts/fixtures/browser-input-history-native/renderer.tsx', 'apps/desktop/src/preload/index.ts', 'apps/desktop/src/preload/native-overlay-wheel.ts', 'apps/desktop/src/shared/native-overlay.ts', 'apps/desktop/src/renderer/src/styles/browser.css', 'apps/desktop/src/renderer/src/styles/agent.css', 'apps/desktop/src/renderer/src/components/BrowserAddressInput.tsx', 'apps/desktop/src/renderer/src/components/BrowserAddressList.tsx', 'apps/desktop/src/renderer/src/components/WindowOverlayHost.tsx', 'apps/desktop/src/renderer/src/hooks/useNativeOverlayChrome.ts', 'apps/desktop/src/renderer/src/lib/native-overlay-regions.ts']
const evidence = { background, sourceSha256: createHash('sha256').update(source).digest('hex'), proofInputs: Object.fromEntries(await Promise.all(proofInputs.map(async path => [path, createHash('sha256').update(await readFile(path)).digest('hex')]))), mutations: [], privateProcesses: [], userAppOperations: [] }
async function run(label, mutant) {
  const compiled = join(work, label); await mkdir(compiled, { recursive: true })
  const plugins = mutant ? [{ name: label, setup(build) {
    build.onLoad({ filter: /native-overlay-surfaces\.ts$/ }, async args => {
      assert.equal(args.path, sourcePath)
      assert.equal(source.split(mutant.from).length, 2, 'Mutation target must be nonempty and unique')
      return { contents: source.replace(mutant.from, mutant.to), loader: 'ts', resolveDir: resolve('apps/desktop/src/main') }
    })
  } }] : []
  await build({ ...base, plugins, platform: 'node', format: 'esm', external: ['electron'],
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
    entryPoints: ['apps/desktop/scripts/fixtures/native-overlay-focus/main.ts'], outfile: join(compiled, 'main.mjs') })
  await build({ ...base, platform: 'browser', format: 'esm', define: { __AGENTMUX_WEB_PREVIEW__: 'false', 'process.env.NODE_ENV': '"production"' },
    // This native fixture never enters the web-preview close transport or its lazy editor graph.
    plugins: [{ name: 'native-overlay-boundary', setup(bundler) {
      bundler.onResolve({ filter: /^\.\.\/store$/ }, args => args.kind === 'dynamic-import' &&
        args.importer === resolve('apps/desktop/src/renderer/src/lib/preview-workbench-close.ts') ? { external: true } : undefined)
    } }],
    entryPoints: ['apps/desktop/scripts/fixtures/native-overlay-focus/renderer.tsx'], outfile: join(compiled, 'renderer.js') })
  await writeFile(join(compiled, 'index.html'), '<!doctype html><link rel="stylesheet" href="renderer.css"><div id="root"></div><script type="module" src="renderer.js"></script>')
  const env = { ...process.env, AGENTMUX_OVERLAY_FOCUS_ROOT: compiled, AGENTMUX_OVERLAY_BACKGROUND: background ? '1' : '0', AGENTMUX_OVERLAY_MISSING_PRELOAD: ['missing-preload', 'silent-preload-mutant'].includes(label) ? '1' : '0' }; delete env.ELECTRON_RUN_AS_NODE
  const result = await new Promise((done, reject) => {
    const child = spawn(require('electron'), [join(compiled, 'main.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] }); let output = ''
    evidence.privateProcesses.push({ label, pid: child.pid })
    for (const stream of [child.stdout, child.stderr]) stream.on('data', bytes => { output += bytes })
    const timer = setTimeout(() => { child.kill('SIGKILL') }, 30000)
    child.on('error', error => { clearTimeout(timer); reject(error) })
    child.on('close', (code, signal) => { clearTimeout(timer); done({ code, signal, output }) })
  })
  await writeFile(join(out, label + '.log'), result.output)
  assert.equal(result.signal, null, label + ' interrupted: ' + result.output)
  const receipt = JSON.parse(await readFile(join(compiled, 'receipt.json'), 'utf8'))
  await writeFile(join(out, label + '.json'), JSON.stringify(receipt, null, 2))
  if (mutant) {
    assert.equal(result.code, 1, label + ' must fail its native proof')
    assert.match(receipt.failure?.message ?? '', mutant.failure)
    assert.equal(receipt.passed, false); evidence.mutations.push({ label, assertion: receipt.failure.message, result: 'RED' })
  } else {
    assert.equal(result.code, 0, result.output + '\n' + JSON.stringify(receipt.failure)); assert.equal(receipt.passed, true)
    assert.ok(receipt.cases.length >= (background ? 5 : 6), 'All native cases must execute')
  }
  console.log(label + ': ' + (mutant ? 'expected RED' : 'GREEN'))
}
try {
  // Use the shipping sandbox configuration for the window and its native projection.
  const desktop = resolve('apps/desktop')
  const { resolveConfig } = await import(require.resolve('electron-vite'))
  const { build: buildPreload } = await import(require.resolve('vite'))
  const { config } = await resolveConfig({ root: desktop, configFile: join(desktop, 'electron.vite.config.ts') }, 'build', 'production')
  const preload = config.preload, { rollupOptions } = preload.build
  const input = Object.fromEntries(['index', 'native-overlay-wheel'].map(name => [name, rollupOptions.input[name]]))
  await buildPreload({ ...preload, logLevel: 'error', build: { ...preload.build, outDir: join(work, 'preload'), rollupOptions: { ...rollupOptions, input } } })
  await run('source')
  if (process.argv.includes('--mutations')) {
    // The document may finish navigating offscreen. Exercise a real focus transfer on attachment.
    if (!background) await run('projection-focus-mutant', { from: 'projection.interactive = true', to: 'projection.interactive = true; projection.view.webContents.focus()',
      failure: /History projection must preserve native Renderer focus/ })
    await run('missing-wheel-mutant', { from: 'this.forwardWheel(owner, wheel)', to: 'void wheel',
      failure: /Wheel over the projection must scroll the original history list/ })
    await run('frozen-frame-mutant', { from: 'this.window.webContents.beginFrameSubscription(false, image => {', to: 'this.window.webContents.beginFrameSubscription(false, image => { return;',
      failure: /Native history pixels must match the visible original row/ })
    await run('restored-source')
  }
  // Remove only this probe's private output to exercise an actual Electron preload error.
  await rm(join(work, 'preload/native-overlay-wheel.cjs'))
  if (process.argv.includes('--mutations')) await run('silent-preload-mutant', {
    from: 'owner.wheelUnavailable = true', to: 'return', failure: /Wheel preload failure must reach the original warning surface/
  })
  await run('missing-preload')
  await writeFile(join(out, 'receipt.json'), JSON.stringify({ ...evidence, passed: true }, null, 2))
} finally { await rm(work, { recursive: true, force: true, maxRetries: 3 }) }
