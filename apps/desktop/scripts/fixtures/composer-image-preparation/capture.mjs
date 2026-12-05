import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { build, preview } from 'vite'
import { menuRendererSources } from '../../lib/menu-renderer-sources.mjs'

const root = resolve(import.meta.dirname, '../../../../..')
const output = resolve(process.argv[2] ?? join(root, '.tmp/composer-image-preparation'))
const privateRoot = await mkdtemp(join(tmpdir(), 'composer-images-'))
const puppeteer = createRequire(join(root, 'packages/browser/package.json'))('puppeteer-core').default
const aliases = [
  ...await menuRendererSources(root),
  { find: /^@agentmux\/identity$/u, replacement: join(root, 'packages/identity/src/index.ts') }
]
const sources = [
  'apps/desktop/src/renderer/src/store.ts',
  'apps/desktop/src/renderer/src/lib/use-composer-attachments.ts',
  'apps/desktop/src/renderer/src/components/AgentSessionComposer.tsx',
  ...['AgentComposer', 'InlineComposer', 'ComposerReferenceNodes', 'ComposerCompletionEditor']
    .map(name => 'packages/client-ui/src/components/' + name + '.tsx'),
  ...['composer-image-preparation', 'composer-pending-insertion', 'composer-insertion', 'composer-document', 'composer-decorations', 'composer-preedit', 'composer-semantic-reference']
    .map(name => 'packages/client-ui/src/lib/' + name + '.ts')
]
const hashes = {}
const base = { configFile: false, root: import.meta.dirname, base: './', logLevel: 'error', worker: { format: 'es' },
  esbuild: { jsx: 'automatic' }, resolve: { alias: aliases, dedupe: ['react', 'react-dom'] },
  define: { __AGENTMUX_WEB_PREVIEW__: 'true', 'process.env.NODE_ENV': '"production"' },
  plugins: [{ name: 'identify-composer-source', enforce: 'pre', transform(code, id) {
    const source = relative(root, id)
    if (sources.includes(source)) hashes[source] = createHash('sha256').update(code).digest('hex')
  } }],
  build: { target: 'esnext', outDir: join(privateRoot, 'site'), emptyOutDir: true, minify: false } }
let browser, server
try {
  await mkdir(output, { recursive: true })
  await build(base)
  server = await preview({ ...base, preview: { host: '127.0.0.1', port: 0 } })
  browser = await puppeteer.launch({ executablePath: process.env.CHROME_BIN ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    userDataDir: join(privateRoot, 'profile'), headless: true })
  const inputs = await Promise.all(['focus-workframe', 'survey-prism', 'recall-fold'].map(async name => (await readFile(join(root, 'docs/assets/readme/art-' + name + '.webp'))).toString('base64')))
  const receipt = { hashes, scenes: [], simulated: ['selected preview Session', 'native image save, upload receipt and read', 'submission admission'] }
  for (const [scene, width, reduced] of [['wide', 1040, false], ['narrow', 412, false], ['reduced', 650, true]]) {
    const page = await browser.newPage()
    page.on('pageerror', error => console.error(String(error)))
    await page.setViewport({ width, height: 540, deviceScaleFactor: 2 })
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }])
    await page.goto(server.resolvedUrls.local[0], { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => window.imagePreparationScene && document.querySelector('.tiptap[contenteditable=true]'))
    await page.waitForFunction(() => document.body.innerText.includes('Which references should I compare?')).catch(async error => {
      throw new Error('Private conversation failed to present its original reading page: ' + await page.evaluate(() => document.body.innerText), { cause: error })
    })
    assert.ok(!await page.evaluate(() => document.body.innerText.includes('Conversation reading interrupted')))
    await page.evaluate(inputs => window.imagePreparationScene.paste(inputs), inputs)
    const selector = '.composer-image-preparation'
    await page.waitForFunction(selector => document.querySelectorAll(selector + '[data-preview]').length === 3, {}, selector)
    const snap = async suffix => {
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      await page.screenshot({ path: join(output, scene + '-' + suffix + '.png') })
      await (await page.$('.composer')).screenshot({ path: join(output, scene + '-' + suffix + '-input.png') })
    }
    await snap('preparing')
    const frame = await page.evaluate(async () => {
      window.imagePreparationScene.finish(1)
      await new Promise(requestAnimationFrame)
      const tile = document.querySelectorAll('.composer-image-preparation')[1]
      void tile.offsetWidth
      const animations = tile.getAnimations({ subtree: true })
      for (const animation of animations) { animation.pause(); animation.currentTime = 70 }
      return { state: tile.dataset.state, animations: animations.map(a => a.effect.getTiming().duration), opacity: getComputedStyle(tile.querySelector('img')).opacity }
    })
    assert.equal(frame.state, 'ready')
    if (reduced) assert.deepEqual(frame.animations, [])
    else assert.ok(frame.animations.length && Number(frame.opacity) > .65 && Number(frame.opacity) < 1, JSON.stringify(frame))
    await snap('second-ready-frame')
    await page.evaluate(() => document.getAnimations().forEach(animation => animation.play()))
    await page.focus('button[aria-label="Cancel Recall.webp"]')
    const glyphs = await page.evaluate(() => {
      const tiles = [...document.querySelectorAll('.composer-image-preparation')]
      const glyph = svg => {
        const use = svg.querySelector('use'), symbol = document.getElementById(use.getAttribute('href').slice(1))
        const box = use.getBBox(), bounds = svg.getBoundingClientRect()
        return { name: svg.dataset.semanticIcon, shapes: symbol?.childElementCount ?? 0, drawn: box.width > 0 && box.height > 0,
          width: bounds.width, color: getComputedStyle(svg).color }
      }
      return { status: tiles.map(tile => glyph(tile.querySelector('.composer-image-preparation__state svg'))),
        cancel: glyph(document.activeElement.querySelector('svg')), cancelOpacity: getComputedStyle(document.activeElement).opacity }
    })
    assert.deepEqual(glyphs.status.map(glyph => glyph.name), ['status.waiting', 'status.saved', 'status.waiting'])
    assert.equal(glyphs.cancel.name, 'action.close')
    assert.equal(glyphs.cancelOpacity, '1')
    assert.ok([...glyphs.status, glyphs.cancel].every(glyph => glyph.drawn && glyph.width > 0 && glyph.shapes > 0))
    await snap('cancel-focus')
    await page.evaluate(() => {
      document.querySelector('button[aria-label="Cancel Recall.webp"]').click()
      window.imagePreparationScene.finish(0)
    })
    await page.waitForFunction(() => !document.querySelector('.composer-image-preparation') && [...document.querySelectorAll('.composer-image img')].filter(i => i.naturalWidth).length === 2)
    await snap('finished')
    receipt.scenes.push({ scene, width, reduced, frame, glyphs, facts: await page.evaluate(() => window.imagePreparationScene.facts()) })
    // Check the browser's actual insertion point, not just the editor's reported selection.
    await page.evaluate(() => {
      const editor = document.querySelector('.tiptap').editor
      editor.view.focus()
      const first = editor.state.doc.firstChild.firstChild
      editor.commands.setTextSelection(1 + first.nodeSize)
    })
    await page.keyboard.down('Shift')
    await page.keyboard.press('Enter')
    await page.keyboard.up('Shift')
    await page.keyboard.type('Compare: ')
    const lines = await page.evaluate(() => Array.from(document.querySelectorAll('.tiptap p'), line => ({
      prefix: line.firstChild?.textContent, images: line.querySelectorAll('.composer-image').length
    })))
    assert.equal(lines.length, 2)
    assert.equal(lines[0].images, 0)
    assert.equal(lines[1].prefix, 'Compare: ')
    assert.equal(lines[1].images, 2)
    await snap('newline')
    const pasteAt = async selection => {
      await page.evaluate(() => window.imagePreparationScene.reset())
      await page.waitForFunction(() => document.querySelector('.tiptap').textContent === 'Compare these references.')
      await page.evaluate((image, selection) => window.imagePreparationScene.paste([image], selection), inputs[0], selection)
      await page.waitForFunction(() => window.imagePreparationScene.facts().saves.length === 1 && document.querySelector('.composer-image-preparation[data-preview]'))
    }
    await pasteAt({ from: 9, to: 15 })
    await page.keyboard.down('Shift')
    await page.keyboard.press('Enter')
    await page.keyboard.up('Shift')
    await page.keyboard.type('both ')
    await snap('selection')
    await page.evaluate(() => window.imagePreparationScene.finish(0))
    await page.waitForFunction(() => !document.querySelector('.composer-image-preparation') && document.querySelector('.tiptap .composer-image img')?.naturalWidth)
    await page.keyboard.type('new ')
    assert.deepEqual(await page.evaluate(() => Array.from(document.querySelectorAll('.tiptap p'), line =>
      [line.querySelectorAll('.composer-image').length, line.textContent.trim()])), [[1, 'Compare'], [0, 'both new references.']])
    await snap('selection-saved')
    await pasteAt(1)
    await page.keyboard.press('ArrowUp')
    await page.waitForFunction(() => document.querySelector('.tiptap').textContent.trim() === 'Previous question about the design')
    assert.equal(await page.evaluate(() => window.imagePreparationScene.facts().draft), 'Compare these references.')
    await page.evaluate(() => window.imagePreparationScene.finish(0))
    await page.waitForFunction(() => !document.querySelector('.composer-paste-progress')?.textContent)
    assert.equal(await page.evaluate(() => document.querySelector('.tiptap').textContent.trim()), 'Previous question about the design')
    assert.match(await page.evaluate(() => window.imagePreparationScene.facts().draft), /reference-0\.webp.*Compare these references\./)
    await snap('history')
    await page.keyboard.press('ArrowDown')
    await page.waitForFunction(() => document.querySelector('.tiptap .composer-image img')?.naturalWidth)
    assert.equal(await page.evaluate(() => document.querySelector('.tiptap').textContent.trim()), 'Compare these references.')
    await snap('restored')
    await page.evaluate(() => document.querySelector('.tiptap').editor.commands.undo())
    assert.equal(await page.evaluate(() => window.imagePreparationScene.facts().draft), 'Compare these references.')
    // A focused native button synthesizes another click for each repeated Enter keydown.
    await page.focus('.tiptap')
    await page.keyboard.press('ArrowUp')
    await page.waitForFunction(() => document.querySelector('.tiptap').textContent.trim() === 'Previous question about the design')
    await page.focus('.composer-send[aria-label="Send"]')
    await page.keyboard.down('Enter')
    await page.waitForFunction(() => document.querySelector('.tiptap').textContent.trim() === 'Compare these references.')
    await page.keyboard.down('Enter')
    await page.keyboard.up('Enter')
    assert.deepEqual(await page.evaluate(() => window.imagePreparationScene.facts().submissions), ['Previous question about the design'])
    await page.close()
  }
  // Vite folds this imported stylesheet into its parent before the source transform hook.
  const css = 'packages/client-ui/src/styles/composer-editor.css'
  hashes[css] = createHash('sha256').update(await readFile(join(root, css))).digest('hex')
  for (const source of sources) {
    assert.equal(hashes[source], createHash('sha256').update(await readFile(join(root, source))).digest('hex'), source)
  }
  await writeFile(join(output, 'receipt.json'), JSON.stringify(receipt, null, 2))
} finally {
  await browser?.close()
  await server?.close()
  await rm(privateRoot, { recursive: true, force: true })
}
