import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { resolve, relative, extname, join, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { candidateResolve } from '../../candidate-package-resolve.mjs'
import { runProbeProcess, stopProbeProcesses } from '../../probe-process.mjs'

const fixture = import.meta.dirname
const root = resolve(fixture, '../../../../..')
const require = createRequire(join(root, 'apps/desktop/package.json'))
const { build } = require('vite')
const evidence = resolve(process.argv[3] ?? '.tmp/context-loaded-prose')
const frame = resolve(process.argv[2] ?? join(evidence, 'frame.json'))
const temporary = await mkdtemp(join(tmpdir(), 'amux-context-loaded-prose-'))
const compiled = join(temporary, 'compiled')
const hash = value => createHash('sha256').update(value).digest('hex')
const modules = new Map()
const receipt = { captureOnly: true, aestheticReview: 'not-performed', boundary: 'Actual Desktop SessionPane using a private Core-produced conversation frame. Electron does not start a Provider, Run or installed App.', passed: false, frames: [], sources: {}, processes: [] }
let server
try {
  await mkdir(evidence, { recursive: true })
  receipt.inputSHA256 = hash(await readFile(frame))
  await build({
    configFile: false, root: fixture, base: './', logLevel: 'error', esbuild: { jsx: 'automatic' },
    resolve: { conditions: ['browser', 'module', 'production', 'import', 'default'] },
    define: { __AGENTMUX_WEB_PREVIEW__: 'true', 'process.env.NODE_ENV': '"production"' },
    build: { outDir: compiled, emptyOutDir: true, target: 'esnext' }, worker: { format: 'es' },
    plugins: [{ name: 'actual-context-loaded-source', enforce: 'pre',
      resolveId(specifier) {
        if (!specifier.startsWith('@agentmux/')) return
        if (modules.has(specifier)) return modules.get(specifier)
        const module = candidateResolve(root, specifier, { browser: true, source: !specifier.startsWith('@agentmux/terminal-semantics'),
          onManifest: (file, contents) => { receipt.sources[relative(root, file)] = hash(contents) } })
        modules.set(specifier, module)
        return module
      },
      transform(code, id) {
        if (id.startsWith(root + sep) && !id.includes('/node_modules/') && !id.includes('?') && /\.[cm]?[jt]sx?$/u.test(id)) receipt.sources[relative(root, id)] = hash(code)
      },
      async generateBundle() {
        for (const file of this.getWatchFiles()) if (file.startsWith(root + sep) && !file.includes('/node_modules/') && file.endsWith('.css')) {
          receipt.sources[relative(root, file)] = hash(await readFile(file))
        }
      }
    }]
  })
  for (const name of ['SessionPane', 'ActivityView', 'AgentSessionComposer', 'AgentContextUsage']) {
    assert.ok(receipt.sources[`apps/desktop/src/renderer/src/components/${name}.tsx`], `Actual product source loaded: ${name}`)
  }
  await copyFile(frame, join(compiled, 'frame.json'))
  const mimes = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.html': 'text/html', '.woff2': 'font/woff2' }
  server = createServer(async (request, response) => {
    try {
      const name = new URL(request.url, 'http://private.test').pathname
      const file = resolve(compiled, name === '/' ? 'index.html' : name.slice(1))
      assert.ok(file.startsWith(compiled + sep))
      const bytes = await readFile(file)
      response.writeHead(200, { 'Content-Type': mimes[extname(file)] ?? 'application/octet-stream' }); response.end(bytes)
    } catch { response.writeHead(404); response.end() }
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  for (const motion of ['normal', 'reduce']) {
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
    const processReceipt = await runProbeProcess(require('electron'), [join(fixture, 'main.cjs'), `http://127.0.0.1:${server.address().port}/`, temporary, evidence, motion],
      { temporaryRoot: temporary, cwd: root, env, timeoutMs: 75000, onLine: line => console.error(line) })
    receipt.processes.push(processReceipt)
    assert.equal(processReceipt.exitConfirmed, true)
    assert.equal(processReceipt.timedOut, false)
    assert.equal(processReceipt.exitCode, 0, JSON.stringify(processReceipt))
    const actual = JSON.parse(await readFile(join(evidence, motion + '.json'), 'utf8'))
    assert.equal(actual.passed, true)
    for (const file of actual.frames) receipt.frames.push({ file, sha256: hash(await readFile(join(evidence, file))) })
  }
  receipt.passed = true
} catch (error) {
  receipt.failure = String(error.stack)
  process.exitCode = 1
} finally {
  if (server) await new Promise(done => server.close(done))
  for (const probe of receipt.processes) await stopProbeProcesses(probe.originalPid, temporary)
  await rm(temporary, { recursive: true, force: true })
  await writeFile(join(evidence, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n')
  await writeFile(join(evidence, 'review.md'), '# Context detail visual review\n\n' + receipt.boundary + '\n\n' +
    receipt.frames.map(({ file }) => '- [' + file + '](' + file + ')').join('\n') + '\n')
  console.log(JSON.stringify({ passed: receipt.passed, failure: receipt.failure, receipt: join(evidence, 'receipt.json') }))
}
