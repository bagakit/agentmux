import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createServer } from 'vite'
import { runProbeProcess } from '../../probe-process.mjs'
import { sourceAliases } from '../bookmark-local-link/vitest.owning.config.mts'

const fixture = import.meta.dirname
const desktop = path.resolve(fixture, '../../..')
assert.ok(process.argv[2], 'Pass the screenshot output directory')
const evidence = path.resolve(process.argv[2])
await mkdir(evidence, { recursive: true })
const temporary = await mkdtemp(path.join(tmpdir(), 'amux-focus-titles-'))
let server
try {
  server = await createServer({
    resolve: { alias: sourceAliases },
    root: fixture, configFile: path.join(desktop, 'vite.web.config.ts'), cacheDir: path.join(temporary, 'cache'),
    optimizeDeps: { entries: [path.join(fixture, 'entry.mjs')] },
    server: { host: '127.0.0.1', port: 0, watch: null, hmr: false, fs: { allow: [path.resolve(desktop, '../..')] } }
  })
  await server.listen()
  const require = createRequire(import.meta.url)
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const run = await runProbeProcess(require('electron'), [
    path.join(fixture, 'main.cjs'), new URL('title-layout.html', server.resolvedUrls.local[0]).href, temporary, evidence,
    process.argv.includes('--working-icon-style') ? '--working-icon-style' : '--title-layout'
  ], { cwd: desktop, env, timeoutMs: 120_000, onLine: line => console.error(line) })
  assert.equal(run.exitCode, 0, 'See the Focus result and screenshot in ' + evidence)
  assert.equal(JSON.parse(await readFile(path.join(evidence, 'actual.json'), 'utf8')).passed, true)
} finally {
  await server?.close()
  await rm(temporary, { recursive: true, force: true })
}
