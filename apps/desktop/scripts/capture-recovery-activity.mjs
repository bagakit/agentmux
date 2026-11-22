import { createHash } from 'node:crypto'
import { build } from 'vite'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { aliases, desktopRequire, root } from './fixtures/settings-resource-library/environment.mjs'
import { runProbeProcess } from './probe-process.mjs'

const fixture = resolve(import.meta.dirname, 'fixtures/recovery-activity')
const evidence = resolve(root, process.argv[2] ?? '.local/recovery-activity-review')
const temporaryRoot = await mkdtemp(join(tmpdir(), 'amux-recovery-review-'))
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
const frames = ['recovery-activity.png', 'original-operation.png', 'narrow-activity.png', 'narrow-operation.png', 'host-unavailable.png', 'observed-outcomes.png', 'historical-continuation.png']
const sources = {}
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
try {
  await mkdir(evidence, { recursive: true })
  const site = join(temporaryRoot, 'site')
  await build({ configFile: false, root: fixture, base: './', logLevel: 'error', resolve: { alias: aliases },
    define: { __AGENTMUX_WEB_PREVIEW__: 'true', 'process.env.NODE_ENV': '"production"' }, esbuild: { jsx: 'automatic' },
    worker: { format: 'es' }, plugins: [{ name: 'recovery-activity-capture-inputs', enforce: 'pre', transform(source, id) {
      if (id.includes('?') || !id.startsWith(root + '/')) return
      if (id.startsWith(fixture + '/') || /\/settings\/(?:RecoveryActivity|recovery-activity|modules\/continuity)/.test(id)) {
        sources[relative(root, id)] = sha256(source)
      }
    } }], build: { outDir: site } })
  const result = await runProbeProcess(desktopRequire('electron'), [resolve(fixture, 'capture.cjs'),
    pathToFileURL(join(site, 'index.html')).href, join(temporaryRoot, 'profile'), evidence], {
    cwd: root, env, timeoutMs: 30_000, temporaryRoot, onLine: line => process.stderr.write(line + '\n')
  })
  if (result.exitCode !== 0) throw Error('Recovery activity capture failed')
  const screenshots = await Promise.all(frames.map(async file => ({ file, sha256: sha256(await readFile(join(evidence, file))) })))
  await writeFile(join(evidence, 'receipt.json'), JSON.stringify({ captureOnly: true, aestheticReview: 'not-performed',
    sources, screenshots }, null, 2))
  process.stdout.write(join(evidence, 'receipt.json') + '\n')
} finally {
  await rm(temporaryRoot, { recursive: true, force: true })
}
