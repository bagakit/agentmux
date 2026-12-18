import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { build } from 'vite'
import { browserSourceAliases } from '../../../../../packages/browser/scripts/source-build.mjs'
import { menuRendererSources } from '../../lib/menu-renderer-sources.mjs'
import { privatePackageSmokeEnvironment } from '../../package-smoke-context.mjs'
import { listProbeProcesses, runProbeProcess } from '../../probe-process.mjs'

const fixture = import.meta.dirname
const root = resolve(fixture, '../../../../..')
assert.ok(process.argv[2] === '--evidence' && process.argv.length === 4, 'Use --evidence <private capture directory>')
const evidence = resolve(process.argv[3])
await mkdir(evidence)
const temporary = await mkdtemp(join(tmpdir(), 'amux-focus-goals-'))
const compiled = join(temporary, 'renderer')
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const receipt = { passed: false, captureOnly: true, aestheticReview: 'not-performed', inputs: {}, compiled: {},
  boundary: 'Production Focus and Agent information with preview session transport and synthetic Goal records. No live Agent or installed application.' }
const logs = []
try {
  const demand = JSON.parse(await readFile(join(root, 'packages/demand/package.json'), 'utf8'))
  const aliases = Object.entries(demand.exports).map(([key, target]) => ({
    find: '@agentmux/demand' + key.slice(1), replacement: join(root, 'packages/demand', target.import.replace('./dist/', './').replace(/\.js$/, '.ts'))
  })).sort((left, right) => right.find.length - left.find.length)
  await build({
    root: fixture, base: './', configFile: false, cacheDir: join(temporary, 'cache'), logLevel: 'error',
    resolve: { alias: [...aliases, ...Object.entries(browserSourceAliases()).map(([find, replacement]) => ({ find, replacement })),
      ...await menuRendererSources(root)], dedupe: ['react', 'react-dom'] },
    esbuild: { jsx: 'automatic' }, worker: { format: 'es' }, define: { __AGENTMUX_WEB_PREVIEW__: 'true' },
    build: { target: 'esnext', outDir: compiled, minify: false, reportCompressedSize: false },
    plugins: [{ name: 'focus-goal-candidate', enforce: 'pre', transform(code, id) {
      if (id.startsWith(root + '/') && !id.includes('/node_modules/') && /\.(tsx?|css|mjs)$/.test(id)) receipt.inputs[relative(root, id)] = hash(code)
    }, async generateBundle(_options, bundle) {
      for (const file of this.getWatchFiles()) {
        if (file.startsWith(root + '/') && file.endsWith('.css') && !file.includes('/node_modules/')) receipt.inputs[relative(root, file)] = hash(await readFile(file))
      }
      for (const [name, asset] of Object.entries(bundle)) receipt.compiled[name] = hash(asset.type === 'chunk' ? asset.code : asset.source)
    } }]
  })
  for (const name of ['lib/focus-goal-links.ts', 'components/FocusGoalLinks.tsx', 'components/GlobalFocusSurface.tsx',
    'components/AgentInformationReader.tsx', 'components/AgentInformationDetails.tsx', 'styles/focus.css']) {
    const file = `apps/desktop/src/renderer/src/${name}`
    assert.equal(receipt.inputs[file], hash(await readFile(join(root, file))), file)
  }
  for (const name of ['goals', 'relations']) assert.ok(receipt.inputs[`packages/demand/src/${name}.ts`])
  for (const name of ['capture.mjs', 'index.html', 'main.cjs']) receipt.inputs[relative(root, join(fixture, name))] = hash(await readFile(join(fixture, name)))
  const env = privatePackageSmokeEnvironment(process.env, {
    userData: join(temporary, 'profile'), runtimeRoot: join(temporary, 'runtime'), readyFile: join(temporary, 'ready')
  })
  await Promise.all([env.HOME, env.TMPDIR].map(directory => mkdir(directory, { recursive: true })))
  const electron = createRequire(import.meta.url)('electron')
  if (process.platform === 'darwin') {
    const commands = execFileSync('/bin/ps', ['-axo', 'comm='], { encoding: 'utf8' })
    assert.ok(!/Electron\.app\/Contents\/MacOS\/Electron$/m.test(commands), 'Another Electron process is active')
  }
  receipt.startedAt = new Date().toISOString()
  receipt.process = await runProbeProcess(electron, [join(fixture, 'main.cjs'), join(compiled, 'index.html'), temporary, evidence], {
    cwd: root, env, timeoutMs: 90000, onLine: line => logs.push(line)
  })
  receipt.exitedAt = new Date().toISOString()
  receipt.actual = JSON.parse(await readFile(join(evidence, 'actual.json'), 'utf8'))
  assert.equal(receipt.process.exitCode, 0, receipt.actual.failure)
  assert.equal(receipt.actual.frames.length, 4)
  receipt.passed = true
} catch (error) {
  receipt.failure = error.stack
  console.error(error)
  process.exitCode = 1
} finally {
  receipt.remaining = await listProbeProcesses(receipt.process?.originalPid ?? -1, temporary)
  if (!receipt.remaining.length) await rm(temporary, { recursive: true })
  else { receipt.temporary = temporary; receipt.passed = false; process.exitCode = 1 }
  await writeFile(join(evidence, 'process.log'), logs.join('\n'))
  await writeFile(join(evidence, 'receipt.json'), JSON.stringify(receipt, null, 2))
  console.log(JSON.stringify({ evidence, passed: receipt.passed, remaining: receipt.remaining }))
}
