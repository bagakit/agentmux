import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire, isBuiltin } from 'node:module'
import { mkdir, mkdtemp, readFile, writeFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, relative, dirname } from 'node:path'
import { execFileSync } from 'node:child_process'
import { candidateResolve } from '../../candidate-package-resolve.mjs'
import { bundleIdentityRuntime } from '../../../../../packages/identity/scripts/runtime-bundle.mjs'
import { runProbeProcess, listProbeProcesses } from '../../probe-process.mjs'
import { privatePackageSmokeEnvironment } from '../../package-smoke-context.mjs'

const root = resolve(import.meta.dirname, '../../../../..'), fixture = import.meta.dirname
const require = createRequire(join(root, 'apps/desktop/package.json')), { build } = createRequire(require.resolve('vite/package.json'))('esbuild')
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const evidence = join(root, '.artifacts/survey-agent-return/native-runs', crypto.randomUUID())
await mkdir(evidence, { recursive: true })
const receipt = { schema: 'agentmux.survey-agent-return.native.v1', passed: false, evidence, sourceHead: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  boundary: 'Private actual BrowserViewManager + production preload/API + BrowserPresentationStage/capture hook. Exact presentation IPC delegation; not whole App/GUI navigation, OS focus, VNC, compositor or installed application.', sources: {}, loadedSources: {}, compiled: {}, frames: [] }
const inputs = new Map(), logs = []
let temporary
try {
  temporary = await mkdtemp(join(tmpdir(), 'amux-survey-agent-return-'))
  await mkdir(join(temporary, 'node_modules'))
  const browserRequire = createRequire(join(root, 'packages/browser/package.json'))
  await symlink(dirname(browserRequire.resolve('fs-native-extensions/package.json')), join(temporary, 'node_modules/fs-native-extensions'))
  for (const suffix of ['home', 'app-data', 'user-data', 'session-data', 'tmp']) await mkdir(join(temporary, suffix))
  const identity = join(temporary, 'identity.ts')
  await writeFile(identity, `export const identityRuntimeSource=${JSON.stringify((await bundleIdentityRuntime()).source)};`)
  const plugin = (browser, externalDependencies = true) => ({ name: 'current-source', setup(builder) {
    if (browser) builder.onResolve({ filter: /(?:^|\/)api$/ }, args => args.path === '../lib/api' || args.path === './api'
      ? { path: join(fixture, 'presentation-api.ts') } : undefined)
    if (browser) builder.onResolve({ filter: /^\.\.\/store$/ }, args => args.importer.endsWith('/use-service-notices.ts')
      ? { path: join(fixture, 'notice-store.ts') } : undefined)
    builder.onResolve({ filter: /^@agentmux\// }, args => ({ path: args.path === '@agentmux/identity/runtime-source' ? identity : candidateResolve(root, args.path, { source: true, browser,
      onManifest: (path, bytes) => inputs.set(path, sha(bytes)) }) }))
    if (!browser && externalDependencies) builder.onResolve({ filter: /^[^./]/ }, async args => {
      if (args.path === 'electron' || isBuiltin(args.path)) return { path: args.path, external: true }
      if (args.pluginData?.resolvedDependency) return
      const resolved = await builder.resolve(args.path, { importer: args.importer, resolveDir: args.resolveDir,
        kind: args.kind, pluginData: { resolvedDependency: true } })
      return resolved.errors.length ? { errors: resolved.errors } : { path: resolved.path, external: true }
    })
    builder.onLoad({ filter: /\.[cm]?[jt]sx?$/ }, async ({ path }) => {
      if (!path.startsWith(root + '/') || path.includes('/node_modules/')) return
      const bytes = await readFile(path); inputs.set(path, sha(bytes))
      let code = bytes.toString()
      const mutation = process.env.SURVEY_RETURN_MUTATION ? JSON.parse(process.env.SURVEY_RETURN_MUTATION) : null
      if (mutation?.file === relative(root, path)) {
        assert.equal(code.split(mutation.before).length, 2, 'One exact Native bearing mutation anchor required')
        code = code.replace(mutation.before, mutation.after)
      }
      receipt.loadedSources[relative(root, path)] = sha(code)
      return { contents: code, loader: path.endsWith('.tsx') ? 'tsx' : path.endsWith('.ts') ? 'ts' : 'js' }
    })
  } })
  const main = join(temporary, 'main.mjs'), preload = join(temporary, 'preload.cjs'), renderer = join(temporary, 'renderer.js')
  const mainBuild = await build({ entryPoints: [join(fixture, 'main.ts')], outfile: main, bundle: true, platform: 'node', format: 'esm', target: 'node22', external: ['electron'],
    plugins: [plugin(false)], metafile: true, logLevel: 'error', banner: { js: "import{createRequire as _require}from'node:module';const require=_require(import.meta.url);" } })
  const preloadBuild = await build({ entryPoints: [join(root, 'apps/desktop/src/preload/index.ts')], outfile: preload, bundle: true, platform: 'browser', format: 'cjs', target: 'es2022', external: ['electron'], conditions: ['browser'], mainFields: ['browser', 'module', 'main'], plugins: [plugin(true, false)], metafile: true, logLevel: 'error' })
  const rendererBuild = await build({ entryPoints: [join(fixture, 'renderer.tsx')], outfile: renderer, bundle: true, platform: 'browser', format: 'esm', target: 'es2022', jsx: 'automatic',
    define: { __AGENTMUX_WEB_PREVIEW__: 'false', 'process.env.NODE_ENV': '"production"' }, plugins: [plugin(true)], metafile: true, logLevel: 'error' })
  const html = join(temporary, 'index.html')
  await writeFile(html, `<!doctype html><meta charset="utf-8"><style>body{margin:0;color:#eee;background:#151b23;font:14px system-ui}header{height:60px;display:flex;align-items:center;justify-content:space-between;padding:0 24px}main{height:520px;margin:0 24px}.browser-presentation,.browser-stage{width:100%;height:100%;position:relative}.browser-presentation-notice{position:absolute;z-index:2;background:#273645;padding:8px}footer{padding:12px 24px;color:#aab}</style><div id="root"></div><script type="module" src="renderer.js"></script>`)
  receipt.metafiles = { main: mainBuild.metafile, preload: preloadBuild.metafile, renderer: rendererBuild.metafile }
  await writeFile(join(evidence, 'metafiles.json'), JSON.stringify(receipt.metafiles)); delete receipt.metafiles
  for (const file of [main, preload, renderer, html, identity]) receipt.compiled[relative(temporary, file)] = sha(await readFile(file))
  receipt.sources = Object.fromEntries([...inputs].map(([file, hash]) => [relative(root, file), hash]))
  const env = privatePackageSmokeEnvironment(process.env, { userData: join(temporary, 'user-data'), runtimeRoot: temporary, readyFile: join(temporary, 'ready.json') })
  delete env.AGENTMUX_DESKTOP_EXIT_AFTER_READY
  receipt.process = await runProbeProcess(require('electron'), [main, html, temporary, preload, evidence,
    ...process.argv.slice(2).filter(argument => ['--http-only', '--arm-response-race', '--diagnose-physical', '--agent-first'].includes(argument))], { cwd: root, env, temporaryRoot: temporary, timeoutMs: 60000, onLine: line => { logs.push(line); console.error(line) } })
  receipt.native = JSON.parse(await readFile(join(evidence, 'native.json'), 'utf8'))
  receipt.frames = await Promise.all(receipt.native.frames.map(async frame => {
    const bytes = await readFile(join(evidence, frame.file)); return { ...frame, sha256: sha(bytes), bytes: bytes.length }
  }))
  receipt.sourceAfter = Object.fromEntries(await Promise.all([...inputs].map(async ([file]) => [relative(root, file), sha(await readFile(file))])))
  assert.deepEqual(receipt.sourceAfter, receipt.sources, 'Actual loaded Source remains exactly this candidate')
  assert.equal(receipt.process.exitCode, 0, 'Native producer exit'); assert.equal(receipt.native.passed, true, 'Actual original page pixel protocols')
  receipt.passed = true
} catch (error) { receipt.failure = { message: error.message, stack: error.stack, ...(error.probe ? { process: error.probe } : {}) } }
finally {
  await writeFile(join(evidence, 'process.log'), logs.join('\n'))
  if (temporary) {
    const remaining = await listProbeProcesses(-1, temporary); receipt.cleanup = { temporary, remaining, removed: false }
    if (!remaining.length) { await rm(temporary, { recursive: true }); receipt.cleanup.removed = true }
  }
  await writeFile(join(evidence, 'receipt.json'), JSON.stringify(receipt, null, 2))
  console.log(JSON.stringify({ evidence, passed: receipt.passed, failure: receipt.failure, cleanup: receipt.cleanup }))
  if (!receipt.passed) process.exitCode = 1
}
