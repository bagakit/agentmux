import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { createServer } from 'vite'
import { runProbeProcess } from './probe-process.mjs'

const root = resolve(import.meta.dirname, '../../..')
const fixture = join(import.meta.dirname, 'fixtures/structured-reading')
const require = createRequire(import.meta.url)
const evidence = resolve(root, process.env.AMUX_STRUCTURED_READING_CAPTURE ?? '.tmp/structured-reading/capture')
const profile = await mkdtemp(join(tmpdir(), 'amux-structured-reading-'))
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const loaded = new Map()
await mkdir(evidence, { recursive: true })
const server = await createServer({
  configFile: join(fixture, 'vite.config.mts'),
  server: { host: '127.0.0.1', port: 0, fs: { allow: [root] } },
  plugins: [{ name: 'structured-reading-visual-source-receipt', enforce: 'pre', transform(source, id) {
    const file = id.split('?')[0]
    if (file.startsWith(root + '/') && !file.includes('/node_modules/'))
      loaded.set(relative(root, file), { sourceSha256: hash(readFileSync(file)), transformedSha256: hash(source) })
  } }],
})
const receipt = { passed: false, captureOnly: true, aestheticReview: 'not-performed', boundary: 'Private Electron running the original Desktop FileSurface and structured parser Worker. Controlled source-owner update and deferred actual worker delivery.' }
try {
  await server.listen()
  const address = server.httpServer.address()
  const lines = []
  const electron = process.env.AMUX_STRUCTURED_READING_ELECTRON ?? require('electron')
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  receipt.process = await runProbeProcess(electron, [join(fixture, 'main.cjs'), 'http://127.0.0.1:' + address.port, profile, evidence], {
    temporaryRoot: profile, cwd: root, env, timeoutMs: 60_000, onLine: line => lines.push(line),
  })
  await writeFile(join(evidence, 'renderer.log'), lines.join('\n'))
  receipt.renderer = JSON.parse(await readFile(join(evidence, 'renderer.json'), 'utf8'))
  receipt.loadedSources = Object.fromEntries(loaded)
  for (const file of ['apps/desktop/src/renderer/src/components/FileSurfaceView.tsx', 'packages/editor-extensions/src/ui/StructuredDataPreview.tsx',
    'packages/editor-extensions/src/engines/data-structured.worker.ts']) {
    assert.equal(receipt.loadedSources[file]?.sourceSha256, hash(await readFile(join(root, file))), 'Actual Renderer loaded ' + file)
  }
  assert.equal(receipt.process.exitCode, 0, receipt.renderer.error?.message)
  assert.equal(receipt.renderer.passed, true)
  receipt.frames = Object.fromEntries(await Promise.all(receipt.renderer.frames.map(async file => [file, hash(await readFile(join(evidence, file)))])))
  receipt.passed = true
} catch (error) {
  receipt.error = { message: error.message, stack: error.stack, causes: error.errors?.map(cause => cause.message) }
} finally {
  await server.close()
  if (!receipt.process || receipt.process.exitConfirmed) {
    await rm(profile, { recursive: true, force: true })
    receipt.profileRemoved = true
  }
  await writeFile(join(evidence, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n')
  console.log(join(evidence, 'receipt.json'))
}
if (!receipt.passed) {
  console.error(receipt.error)
  process.exitCode = 1
}
