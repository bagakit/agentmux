import { browserSourceBuild } from '../../../packages/browser/scripts/source-build.mjs'
import { fixturePath as _reshape_fixturePath } from "./lib/fixture-values.mjs"
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { readFile, readdir, writeFile, mkdir, mkdtemp, rm, copyFile, symlink } from 'node:fs/promises'
import { join, resolve, dirname } from 'node:path'
import { radixOverlayAliases } from '../../../packages/client-ui/scripts/radix-overlay-aliases.ts'

const args = process.argv.slice(2)
assert.ok(args.every(arg => ['--mutations', '--visual', '--visual-pilot', '--editor', '--model', '--outputs', '--original-handoff'].includes(arg)), 'Unsupported screenshot proof option')
assert.ok(!args.includes('--visual-pilot') || !args.includes('--mutations'), 'Visual pilot collects candidate images without claiming mutation acceptance')
assert.ok(!args.includes('--outputs') || !args.some(arg => ['--visual-pilot', '--model'].includes(arg)), 'Output acceptance has its own explicit consumer boundary')
if (args.includes('--model')) {
  const code = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [resolvePath('apps/desktop/scripts/verify-browser-screenshot-model.mjs'), ...args.filter(arg => arg !== '--model')], { stdio: 'inherit' })
    child.once('error', reject); child.once('exit', code => resolve(code))
  })
  process.exit(code ?? 1)
}
function resolvePath(path) { return resolve(path) }
const fixture = resolve('apps/desktop/scripts/fixtures/browser-screenshot-workface')
const require = createRequire(resolve('apps/desktop/package.json'))
const { build } = browserSourceBuild(createRequire(require.resolve('vite'))('esbuild'))
await mkdir(resolve('.local/browser-screenshot-workface'), { recursive: true })
const out = process.env.AGENTMUX_SCREENSHOT_PROOF_OUT ? resolve(process.env.AGENTMUX_SCREENSHOT_PROOF_OUT) : await mkdtemp(resolve('.local/browser-screenshot-workface/run-'))
const work = await mkdtemp(_reshape_fixturePath("tmp/agentmux-screenshot-workface-"))
await mkdir(out, { recursive: true })
await rm(join(out, 'receipt.json'), { force: true })
const pane = resolve('apps/desktop/src/renderer/src/components/BrowserPane.tsx')
const captureTools = resolve('apps/desktop/src/renderer/src/components/BrowserCaptureTools.tsx')
const editor = resolve('apps/desktop/src/renderer/src/components/image-annotation/ImageAnnotationEditor.tsx')
const paneSource = await readFile(pane, 'utf8'), captureSource = await readFile(captureTools, 'utf8'), editorSource = await readFile(editor, 'utf8')
const screenshotDirectories = ['apps/desktop/src/renderer/src/components/browser-screenshot', 'apps/desktop/src/renderer/src/components/image-annotation', 'packages/client-ui/src/image-annotation']
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const sourceInputs = [
  'apps/desktop/src/renderer/src/components/BrowserPane.tsx', 'apps/desktop/src/renderer/src/components/BrowserCaptureTools.tsx', 'apps/desktop/src/renderer/src/components/browser-screenshot/ScreenshotEditor.tsx',
  'packages/client-ui/src/image-annotation/canvas-render.ts', 'apps/desktop/src/renderer/src/components/image-annotation/compose.ts',
  'packages/client-ui/src/image-annotation/drawing-model.ts', 'packages/client-ui/src/image-annotation/drawing-renderer.ts',
  'apps/desktop/src/renderer/src/hooks/useNativeOverlayChrome.ts', 'apps/desktop/src/renderer/src/lib/native-overlay-regions.ts',
  'apps/desktop/src/main/native-overlay-surfaces.ts', 'apps/desktop/src/main/browser-view-manager.ts', 'apps/desktop/src/renderer/src/styles/browser.css',
  'packages/browser/src/browser-screenshot-source.ts',
  'apps/desktop/src/main/screenshot-pins.ts', 'apps/desktop/src/main/screenshot-files.ts',
  'apps/desktop/src/shared/screenshot-pin.ts', 'apps/desktop/src/preload/screenshot-pin.ts', 'apps/desktop/src/shared/screenshot-output.ts',
  'apps/desktop/src/renderer/screenshot-pin/entry.tsx', 'apps/desktop/src/renderer/screenshot-pin/pin.css', 'apps/desktop/src/renderer/screenshot-pin/index.html',
  'apps/desktop/src/renderer/src/lib/use-screenshot-pin.ts', 'apps/desktop/src/renderer/src/styles/context-menu.css',
  'apps/desktop/src/main/browser-external-owner.ts', 'apps/desktop/src/renderer/src/styles/base.css',
  'apps/desktop/src/renderer/src/styles/agent.css', 'apps/desktop/src/renderer/src/styles/window-overlay-host.css',
  'apps/desktop/src/renderer/src/styles/chrome.css', 'apps/desktop/src/renderer/src/styles/overlays.css',
  'packages/client-ui/src/theme/icon-catalog.ts', 'packages/client-ui/src/theme/icon-glyphs.ts',
  'packages/client-ui/src/theme/icon-sprite.ts',
  'apps/desktop/src/shared/contracts.ts',
  'apps/desktop/src/main/workspace-files.ts', 'apps/host/native/workspace-move.c', 'apps/desktop/resources/bin/agentmux-workspace-move',
  'apps/host/src/file-read-owner.ts', 'apps/host/dist/file-read-owner.js', 'apps/host/src/file-resource-model.ts',
  ...['public-rpc-server.ts', 'public-rpc-client.ts', 'public-rpc-service.ts', 'rpc-business-codec.ts', 'control-codec.ts', 'agentmux.ts'].map(name => 'packages/core/src/' + name),
  ...['index.js', 'control-host.js', 'public-rpc.js', 'public-rpc-frame.js', 'public-rpc-client.js', 'public-rpc-service.js', 'public-rpc-server.js', 'public-rpc-wire.js', 'rpc-business-codec.js', 'control-codec.js', 'runtime-paths.js', 'agentmux-cli-commands.js', 'agentmux.js'].map(name => 'packages/core/dist/' + name),
  'apps/desktop/scripts/verify-browser-screenshot-workface.mjs',
  'packages/client-ui/scripts/radix-overlay-aliases.ts', 'apps/desktop/electron.vite.config.ts',
  ...['main.ts', 'renderer.tsx', 'bridge.ts', 'preload.cjs', 'fixture.css', 'scenario.md'].map(name => 'apps/desktop/scripts/fixtures/browser-screenshot-workface/' + name)
]
for (const directory of screenshotDirectories) for (const name of await readdir(directory)) {
  const path = directory + '/' + name
  if (/\.(?:tsx?|css)$/.test(name) && !sourceInputs.includes(path)) sourceInputs.push(path)
}
const evidence = { schema: 'agentmux.browser-screenshot-workface-native.v1', mode: args.includes('--outputs') ? 'processed-output-vertical-slice' : args.includes('--visual-pilot') ? 'visual-pilot-only' : 'consumer-and-mutation-acceptance', sourceInputs: Object.fromEntries(await Promise.all(sourceInputs.map(async path => [path, sha(await readFile(path))]))),
  rendererPrimitives: Object.fromEntries(await Promise.all(Object.entries(radixOverlayAliases).map(async ([name, path]) => [name, { owner: '@radix-ui/react-dialog', sha256: sha(await readFile(path)) }]))), cases: [], passed: false }
const base = { bundle: true, logLevel: 'silent', absWorkingDir: process.cwd(), jsx: 'automatic',
  alias: { react: dirname(require.resolve('react/package.json')), 'react-dom': dirname(require.resolve('react-dom/package.json')),
    'react-dom/server': require.resolve('react-dom/server.browser') },
  nodePaths: [resolve('apps/desktop/node_modules')] }
async function run(label, mutant) {
  const compiled = join(work, label); await mkdir(compiled)
  await mkdir(join(compiled, 'app/resources/bin'), { recursive: true })
  await copyFile(resolve('apps/desktop/resources/bin/agentmux-workspace-move'), join(compiled, 'app/resources/bin/agentmux-workspace-move'))
  await symlink(resolve('apps/desktop/node_modules'), join(compiled, 'node_modules'))
  await copyFile(join(fixture, 'preload.cjs'), join(compiled, 'preload.cjs'))
  let appliedHandoff
  const adapter = await readFile(join(fixture, 'bridge.ts'), 'utf8')
  const plugins = [{ name: 'private-product-IO-and-reversible-source-mutation', setup(build) {
    build.onLoad({ filter: /\/renderer\/src\/(lib\/api|store)\.ts$/ }, () => ({ contents: adapter, loader: 'ts', resolveDir: fixture }))
    if (mutant === 'replace-dirty-original') build.onLoad({ filter: /\/use-original-handoff\.ts$/ }, async ({ path }) => {
      const input = await readFile(path, 'utf8'), anchor = 'if (savedEdit.current === edits.current) {'
      assert.equal(input.split(anchor).length, 2, 'Load exactly one real dirty original protection')
      const contents = input.replace(anchor, 'if (true) {')
      appliedHandoff = { path, original: sha(input), consumed: sha(contents) }
      return { contents, loader: 'ts', resolveDir: dirname(path) }
    })
    build.onLoad({ filter: /\/image-annotation\/canvas-render\.ts$/ }, async value => {
      let contents = await readFile(value.path, 'utf8')
      for (const [name, key] of [['renderCommittedLayer', 'committed'], ['renderScreenshotScene', 'scene']]) {
        const anchor = 'export function ' + name + '('
        assert.equal(contents.split(anchor).length - 1, 1, 'Observe the exact actual Canvas consumer once: ' + name)
        contents = contents.replace(anchor, 'function observed_' + name + '(')
        contents += `\nexport function ${name}(...args: Parameters<typeof observed_${name}>): void {
const cost=((window as any).__annotationCanvasCost??={committed:{calls:0,totalMs:0,maxObservedMs:0},scene:{calls:0,totalMs:0,maxObservedMs:0}}).${key};
const start=performance.now();try{return observed_${name}(...args)}finally{const end=performance.now(),ms=end-start;cost.calls++;cost.totalMs+=ms;cost.maxObservedMs=Math.max(cost.maxObservedMs,ms);
const pointer=(window as any).__annotationLastTrustedPointer;if(pointer&&pointer.revision!==cost.lastPointerRevision){cost.lastPointerRevision=pointer.revision;(cost.pointerToRenderMs??=[]).push(end-pointer.receivedAt)}}}\n`
      }
      return { contents, loader: 'ts', resolveDir: dirname(value.path) }
    })
    if (mutant === 'omit-screenshot-hide') build.onLoad({ filter: /BrowserPane\.tsx$/ }, value => {
      assert.equal(value.path, pane)
      const target = 'capture.screenshotOpen || '
      assert.equal(paneSource.split(target).length - 1, 1, 'The actual legacy screenshot visibility consumer exists exactly once')
      return { contents: paneSource.replace(target, ''), loader: 'tsx', resolveDir: dirname(pane) }
    })
    if (mutant === 'disable-busy-cancel') build.onLoad({ filter: /ImageAnnotationEditor\.tsx$/ }, value => {
      assert.equal(value.path, editor)
      const matches = [...editorSource.matchAll(/<button\b[^>]*onClick=\{requestClose\}[^>]*>/g)]
      assert.equal(matches.length, 1, 'The actual Cancel action exists exactly once')
      const target = matches[0][0]
      assert.ok(!target.includes('disabled='), 'The original Cancel retains its existing enabled input capability')
      return { contents: editorSource.replace(target, target.replace('<button', '<button disabled={busy}')), loader: 'tsx', resolveDir: dirname(editor) }
    })
    if (mutant === 'omit-selected-move') build.onLoad({ filter: /ImageAnnotationEditor\.tsx$/ }, value => {
      assert.equal(value.path, editor)
      const target = ': moveShape(transform.original, at.x - transform.start.x, at.y - transform.start.y)'
      assert.equal(editorSource.split(target).length - 1, 1, 'The actual selected-object move consumer exists exactly once')
      return { contents: editorSource.replace(target, ': transform.original'), loader: 'tsx', resolveDir: dirname(editor) }
    })
    if (mutant === 'omit-processed-crop') build.onLoad({ filter: /ImageAnnotationEditor\.tsx$/ }, value => {
      assert.equal(value.path, editor)
      const target = 'const input = { image: base, shapes: currentShapes(), crop: documentState.crop, displayWidth: image.width, displayHeight: image.height }'
      assert.equal(editorSource.split(target).length - 1, 1, 'The actual processed image/context crop consumer exists exactly once')
      return { contents: editorSource.replace(target, target.replace('crop: documentState.crop', 'crop: null')), loader: 'tsx', resolveDir: dirname(editor) }
    })
    if (mutant === 'save-live-source-receipt') build.onLoad({ filter: /browser-screenshot\/ScreenshotEditor\.tsx$/ }, async value => {
      const source = await readFile(value.path, 'utf8'), target = 'source: historical }, ANNOTATION_DOCUMENT_LIMITS)'
      assert.equal(source.split(target).length - 1, 1, 'The original file consumes the projected source exactly once')
      return { contents: source.replace(target, 'source }, ANNOTATION_DOCUMENT_LIMITS)'), loader: 'tsx', resolveDir: dirname(value.path) }
    })
    if (mutant === 'save-original-pixels' || mutant === 'pin-original-pixels') build.onLoad({ filter: /BrowserCaptureTools\.tsx$/ }, value => {
      assert.equal(value.path, captureTools)
      const target = mutant === 'save-original-pixels' ? 'api.ui.exportScreenshot({ image, capturedAt:' : 'screenshotPin.pin(image)'
      const replacement = mutant === 'save-original-pixels' ? 'api.ui.exportScreenshot({ image: input.capture!.image, capturedAt:' : 'screenshotPin.pin(input.capture!.image)'
      assert.equal(captureSource.split(target).length - 1, 1, 'The real processed output route exists exactly once: ' + mutant)
      return { contents: captureSource.replace(target, replacement), loader: 'tsx', resolveDir: dirname(captureTools) }
    })
  } }]
  await build({ ...base, platform: 'node', format: 'esm', packages: 'external',
    banner: { js: `import {createRequire as __createRequire} from 'node:module'; const require=__createRequire(import.meta.url);` },
    entryPoints: [join(fixture, 'main.ts')], outfile: join(compiled, 'app/out/main/main.mjs') })
  await build({ ...base, platform: 'node', format: 'cjs', external: ['electron'],
    entryPoints: ['apps/desktop/src/preload/screenshot-pin.ts'], outfile: join(compiled, 'app/out/preload/screenshot-pin.cjs') })
  const pinRenderer = join(compiled, 'app/out/renderer/screenshot-pin')
  await build({ ...base, platform: 'browser', format: 'esm', conditions: ['browser'],
    alias: { ...base.alias, '@agentmux/client-ui/theme': resolve('packages/client-ui/src/theme/index.ts') },
    entryPoints: ['apps/desktop/src/renderer/screenshot-pin/entry.tsx'], outfile: join(pinRenderer, 'entry.js') })
  const pinHtml = await readFile('apps/desktop/src/renderer/screenshot-pin/index.html', 'utf8')
  await writeFile(join(pinRenderer, 'index.html'), pinHtml.replace('./entry.tsx', './entry.js').replace('</head>', '<link rel="stylesheet" href="./entry.css" /></head>'))
  await build({ ...base, alias: { ...base.alias, ...radixOverlayAliases }, plugins, platform: 'browser', format: 'esm', conditions: ['browser'], define: { __AGENTMUX_WEB_PREVIEW__: 'false', 'process.env.NODE_ENV': '"production"' },
    loader: { '.png': 'file', '.svg': 'file', '.woff': 'file', '.woff2': 'file', '.ttf': 'file' },
    entryPoints: [join(fixture, 'renderer.tsx')], outfile: join(compiled, 'renderer.js') })
  await writeFile(join(compiled, 'index.html'), '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"><div id="root"></div><script type="module" src="renderer.js"></script>')
  const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:AGENTMUX_|CTXMUX_)/.test(key)))
  const env = { ...cleanEnv, AGENTMUX_SCREENSHOT_PROBE_ROOT: compiled, AGENTMUX_SCREENSHOT_PROBE_OUT: out,
    AGENTMUX_SCREENSHOT_CLI: resolve('packages/core/dist/agentmux.js'),
    AGENTMUX_RUNTIME_DIRECTORY: join(compiled, 'runtime'), AGENTMUX_STATE_DIRECTORY: join(compiled, 'state'),
    AGENTMUX_SCREENSHOT_PROBE_LABEL: label, AGENTMUX_SCREENSHOT_VISUAL: label === 'source' && (args.includes('--visual') || args.includes('--visual-pilot')) ? '1' : '0',
    AGENTMUX_SCREENSHOT_ORIGINAL_HANDOFF: args.includes('--original-handoff') ? '1' : '0',
    AGENTMUX_SCREENSHOT_OUTPUTS_ONLY: args.includes('--outputs') ? '1' : '0',
    AGENTMUX_SCREENSHOT_VISUAL_PILOT: args.includes('--visual-pilot') ? '1' : '0' }
  delete env.ELECTRON_RUN_AS_NODE
  await Promise.all([label + '.json', label + '.progress.json'].map(name => rm(join(out, name), { force: true })))
  const result = await new Promise((done, reject) => {
    const child = spawn(require('electron'), [join(compiled, 'app/out/main/main.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = '', expired = false, escalation
    for (const stream of [child.stdout, child.stderr]) stream.on('data', bytes => { output += bytes })
    const timeout = setTimeout(() => { expired = true; child.kill('SIGTERM'); escalation = setTimeout(() => child.kill('SIGKILL'), 1500) }, 45000)
    child.once('error', error => { clearTimeout(timeout); clearTimeout(escalation); reject(error) })
    child.once('exit', (code, signal) => { clearTimeout(timeout); clearTimeout(escalation); expired ? reject(new Error('Exact private screenshot child timed out and exited: ' + label + '\n' + output)) : done({ code, signal, output }) })
  })
  const receipt = JSON.parse(await readFile(join(out, label + '.json'), 'utf8'))
  await writeFile(join(out, label + '.json'), JSON.stringify({ ...receipt, process: result }, null, 2))
  if (mutant) {
    if (mutant === 'replace-dirty-original') assert.ok(appliedHandoff?.consumed && appliedHandoff.consumed !== appliedHandoff.original)
    assert.equal(result.code, 1, 'Actual source mutation must fail after native preparation: ' + mutant)
    const failures = {
      'replace-dirty-original': /Browser original must keep the dirty canvas before handoff/,
      'omit-screenshot-hide': /screenshot-mode-must-hide-original-native-owner/,
      'disable-busy-cancel': /busy-copy-must-keep-Cancel-action-available/,
      'omit-selected-move': /actual-Select-move-must-move-the-original-ink/,
      'omit-processed-crop': /actual-Crop-must-change-the-consumed-PNG-dimensions/,
      'save-live-source-receipt': /the real input appears: Workspace file/,
      'save-original-pixels': /actual-Save-PNG-must-use-current-processed-pixels/,
      'pin-original-pixels': /actual-Pin-must-use-current-processed-pixels/
    }
    assert.match(receipt.failure?.message ?? '', failures[mutant])
    if (mutant === 'save-live-source-receipt') assert.ok(receipt.failure.facts.errors.some(error => /AnnotationDocumentError.*unsupported fields/.test(error)))
  } else {
    assert.equal(result.code, 0, result.output + '\n' + receipt.failure?.message + '\nEvidence: ' + join(out, label + '.json'))
    assert.equal(receipt.passed, true)
    if (args.includes('--outputs')) assert.equal(receipt.scope, 'actual-BrowserPane-processed-output-vertical-slice-not-full-editor-regression')
    if (args.includes('--original-handoff')) assert.ok(receipt.cases.some(row => row.label === 'dirty-original-handoff'))
    else if (args.includes('--visual-pilot')) assert.equal(receipt.cases.filter(row => row.label.startsWith('visual-') && !row.label.endsWith('cancel')).length, 6)
    else {
      if (!args.includes('--outputs')) assert.ok(receipt.cases.some(row => row.label === 'continuous-pointer-ink-with-zero-native-chrome-work'))
      assert.ok(receipt.cases.some(row => row.label === 'actual-processed-PNG-pin-and-original-pin-receipt-recovery'))
    }
    assert.ok(receipt.images.length > 0)
  }
  evidence.cases.push({ label, result: mutant ? 'RED' : 'GREEN', receipt: label + '.json', ...(appliedHandoff ? { compiledMutation: appliedHandoff } : {}) })
  console.log(label + ': ' + (mutant ? 'expected RED' : 'GREEN'))
}
try {
  await run('source')
  if (args.includes('--original-handoff')) await run('replace-dirty-original', 'replace-dirty-original')
  else if (args.includes('--mutations')) {
    if (!args.includes('--outputs')) {
      await run('omit-screenshot-hide', 'omit-screenshot-hide')
      await run('disable-busy-cancel', 'disable-busy-cancel')
      await run('omit-selected-move', 'omit-selected-move')
      await run('omit-processed-crop', 'omit-processed-crop')
      await run('save-live-source-receipt', 'save-live-source-receipt')
    }
    await run('save-original-pixels', 'save-original-pixels')
    await run('pin-original-pixels', 'pin-original-pixels')
    await run('restored-source')
  }
  for (const path of sourceInputs) assert.equal(sha(await readFile(path)), evidence.sourceInputs[path], 'Shared source changed during proof: ' + path)
  for (const [name, path] of Object.entries(radixOverlayAliases)) assert.equal(sha(await readFile(path)), evidence.rendererPrimitives[name].sha256, 'The actual shared Renderer primitive changed during proof: ' + name)
  evidence.passed = true
  await writeFile(join(out, 'receipt.json'), JSON.stringify(evidence, null, 2))
} finally { await rm(work, { recursive: true, force: true }) }
