import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { resolveConfig } from 'electron-vite'
import { build } from 'vite'
import { runProbeProcess, stopProbeProcesses } from './probe-process.mjs'

const desktop = resolve(import.meta.dirname, '..')
const { config: { renderer } } = await resolveConfig({ root: desktop, logLevel: 'error' }, 'build', 'production')
const input = join(renderer.root, 'src/styles/index.css')
const temporary = await mkdtemp(join(tmpdir(), 'agentmux-viewport-media-'))
const icon = join(temporary, 'witness.svg')
// Add cascade witnesses to the real sheet so the control and candidate use the
// same selector order, import graph, URL rewriting and browser.
const witness = `
  .probe { color: red; --gap: 7px; padding: 3px; margin-left: 9px; width: 110px; height: 30px; }
  .probe::before { content: 'wide'; }
  .probe > i { padding: var(--gap); }
  @media (max-width: 960px) { .probe { width: 83px; color: green !important; --gap: 9px; } }
  @media (max-width: 900px) {
    .probe { width: var(--missing, 47px); --gap: 12px; color: blue !important; padding: 12px 13px; margin-left: var(--missing); }
    .probe::before { content: 'compact'; }
  }
  @media (pointer: coarse), (max-height: 720px) { .probe { height: 41px; background-image: url('${relative(dirname(input), icon)}'); } }
  @supports (display: flex) { @media (min-width: 621px) and (height < 721px) { .probe:first-child { padding-right: 6px; } } }
  @media (min-width: 300px) { @keyframes sample { to { opacity: .5; } } .probe { animation-name: sample; } }
  .probe { padding-left: 5px; color: orange; }
`
let receipt
try {
  await writeFile(icon, '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>')
  for (const [name, css] of [['control', undefined], ['desktop', renderer.css]]) {
    const { output } = await build({
      root: renderer.root, base: './', configFile: false, logLevel: 'error', css, resolve: renderer.resolve,
      plugins: [{ name: 'cascade-probes', enforce: 'pre', transform(source, id) {
        if (id === input) return source + witness
      } }],
      build: { write: false, cssMinify: false, assetsInlineLimit: 0, assetsDir: '', rollupOptions: { input } }
    })
    const sheets = output.filter(asset => asset.fileName.endsWith('.css'))
    assert.equal(sheets.length, 1)
    await writeFile(join(temporary, name + '.css'), sheets[0].source)
    for (const asset of output) if (asset.type === 'asset' && !sheets.includes(asset))
      await writeFile(join(temporary, asset.fileName), asset.source)
    await writeFile(join(temporary, name + '.html'), `<!DOCTYPE html><link rel="stylesheet" href="${name}.css">
      <div class="probe"><i>item</i></div><div class="host-edit-grid"></div><div style="display:grid;grid-template-columns:repeat(64, 8px)">${'<div><span>body</span></div>'.repeat(1024)}</div>`)
  }
  receipt = await runProbeProcess(createRequire(import.meta.url)('electron'),
    [join(import.meta.dirname, 'fixtures/viewport-media/main.cjs'), temporary], {
      onLine: line => console.error(line), cwd: desktop, env: { HOME: temporary, TMPDIR: temporary, PATH: process.env.PATH }, timeoutMs: 180_000
    })
  assert.equal(receipt.exitCode, 0)
  assert.ok(receipt.exitConfirmed && !receipt.timedOut)
} catch (error) {
  receipt ??= error.probe
  throw error
} finally {
  if (receipt?.exitConfirmed !== false) {
    if (receipt?.originalPid) await stopProbeProcesses(receipt.originalPid, temporary)
    await rm(temporary, { recursive: true, force: true })
  }
}
