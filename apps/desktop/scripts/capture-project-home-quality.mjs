import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { build } from 'vite'
import { menuRendererSources } from './lib/menu-renderer-sources.mjs'
import { runProbeProcess, listProbeProcesses } from './probe-process.mjs'
import { privatePackageSmokeEnvironment } from './package-smoke-context.mjs'

const root = resolve(import.meta.dirname, '../../..')
const fixture = join(root, 'apps/desktop/scripts/fixtures/project-home-quality')
const evidence = resolve(process.argv[2] ?? join(root, '.tmp/project-home-quality'))
const temporary = await mkdtemp(join(tmpdir(), 'amx-project-home-quality-'))
const compiled = join(temporary, 'renderer')
const require = createRequire(import.meta.url)
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const inputs = {}
const recordInput = async id => {
  const file = id.split('?')[0]
  if (file.startsWith(root + '/') && !file.includes('/node_modules/') && /\.(?:[cm]?[jt]sx?|css|html)$/.test(file)) inputs[relative(root, file)] = hash(await readFile(file))
}
const files = async directory => (await Promise.all((await readdir(directory, { withFileTypes: true })).map(entry =>
  entry.isDirectory() ? files(join(directory, entry.name)) : [join(directory, entry.name)]))).flat()
const receipt = {
  schema: 'agentmux.project-home-quality-receipt.v1',
  passed: false,
  captureOnly: true,
  aestheticReview: 'not-performed',
  inputs,
  frames: [],
  boundary: 'Real desktop renderer, ProjectHomeSurface, Store and pointer input. Controlled Topic, branch list and focus responses. No Git process or execution lifecycle calls.'
}

await mkdir(evidence, { recursive: true })
try {
  await build({
    configFile: false,
    root: fixture,
    base: './',
    logLevel: 'error',
    resolve: { alias: await menuRendererSources(root), dedupe: ['react', 'react-dom'] },
    esbuild: { jsx: 'automatic' },
    worker: { format: 'es' },
    define: { __AGENTMUX_WEB_PREVIEW__: 'true', 'process.env.NODE_ENV': '"production"' },
    plugins: [{
      name: 'project-home-quality-inputs',
      enforce: 'pre',
      async transform(_code, id) { await recordInput(id) },
      async generateBundle() { await Promise.all(this.getWatchFiles().map(recordInput)) }
    }],
    build: { target: 'esnext', outDir: compiled, emptyOutDir: true, minify: false, reportCompressedSize: false }
  })
  await Promise.all([new URL(import.meta.url).pathname, join(fixture, 'main.cjs'), join(fixture, 'project-tree.cjs'), join(fixture, 'entry.mjs')].map(recordInput))
  for (const owner of ['ProjectHomeSurface', 'WorkspaceSidebar', 'ProjectRailRow', 'ProjectOpenTabs', 'ProjectMenu'])
    assert.ok(inputs[`apps/desktop/src/renderer/src/components/${owner}.tsx`])
  assert.ok(inputs['packages/client-ui/src/lib/project-rail-tree.ts'])
  assert.ok(inputs['apps/desktop/src/renderer/src/styles/project-home.css'])
  receipt.compiled = Object.fromEntries(await Promise.all((await files(compiled)).map(async file => [relative(compiled, file), hash(await readFile(file))])))
  const env = privatePackageSmokeEnvironment(process.env, {
    userData: join(temporary, 'user-data'), runtimeRoot: join(temporary, 'runtime'), readyFile: join(temporary, 'ready')
  })
  await Promise.all([env.HOME, env.TMPDIR].map(directory => mkdir(directory, { recursive: true })))
  const logs = []
  receipt.process = await runProbeProcess(require('electron'), [join(fixture, 'main.cjs'), join(compiled, 'index.html'), temporary, evidence], {
    temporaryRoot: temporary,
    cwd: root,
    env,
    timeoutMs: 120000,
    onLine: line => logs.push(line)
  })
  await writeFile(join(evidence, 'process.log'), logs.join('\n'))
  assert.equal(receipt.process.timedOut, false, 'Electron project scenarios must finish before cleanup')
  receipt.actual = JSON.parse(await readFile(join(evidence, 'actual.json')))
  assert.equal(receipt.process.exitCode, 0, receipt.actual.failure?.message)
  assert.equal(receipt.actual.passed, true)
  receipt.frames = receipt.actual.frames
  receipt.passed = true
} catch (error) {
  receipt.failure = { name: error.name, message: error.message, stack: error.stack }
  process.exitCode = 1
} finally {
  try {
    receipt.cleanup = { remaining: await listProbeProcesses(receipt.process?.originalPid ?? -1, temporary) }
    assert.deepEqual(receipt.cleanup.remaining, [], 'Project Home probe left owned processes')
    await rm(temporary, { recursive: true, force: true })
    receipt.cleanup.removed = true
  } catch (error) {
    receipt.cleanup = { ...receipt.cleanup, temporary, error: error.message }
    receipt.passed = false
    process.exitCode = 1
  }
  await writeFile(join(evidence, 'receipt.json'), JSON.stringify(receipt, null, 2))
  console.log(JSON.stringify({ passed: receipt.passed, evidence, failure: receipt.failure?.message ?? receipt.cleanup.error }))
}
