import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { arch, cpus, platform, tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import { parseArgs } from 'node:util'
import { build, preview, version as vite } from 'vite'
import { keyTimings, stats } from './event-timing.mjs'
import { menuRendererSources } from '../../lib/menu-renderer-sources.mjs'
import { loadCurrentSourceBinding } from './source-binding.mjs'

const exec = promisify(execFile)
const startedAt = new Date().toISOString()
const { values } = parseArgs({ options: {
  presentation: { type: 'boolean' },
  output: { type: 'string' },
  rounds: { type: 'string' },
  config: { type: 'string' },
  'electron-dist': { type: 'string' }
} })
const root = resolve(import.meta.dirname, '../../../../..')
const profilePath = resolve(values.config ?? join(import.meta.dirname, 't005-performance.json'))
const profile = JSON.parse(await readFile(profilePath, 'utf8'))
assert.equal(profile.schema, 'agentmux.message-tool-performance.v2')
const rounds = Number(values.rounds ?? profile.execution.rounds)
const warmup = profile.execution.warmupRounds
const presentation = values.presentation ?? profile.execution.presentation
assert.ok(Number.isSafeInteger(rounds) && rounds >= 2 && rounds % 2 === 0)
assert.ok(Number.isSafeInteger(warmup) && warmup >= 0)
const output = values.output ? resolve(values.output) : await mkdtemp(join(tmpdir(), 'composer-t005-'))
await mkdir(output, { recursive: true })
const local = createRequire(import.meta.url)
const browserModules = createRequire(join(root, 'packages/browser/package.json'))
const puppeteer = browserModules('puppeteer-core').default
const binding = await loadCurrentSourceBinding(root)
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const scenarios = profile.samples.map(sample => {
  const left = typeof sample.left === 'string'
    ? sample.left
    : sample.left.text.repeat(sample.left.count) + (sample.left.suffix ?? '')
  assert.equal(left.length + sample.right.length, sample.initialCharacters, `Invalid sample ${sample.name}`)
  return { ...sample, left }
})
const operationSteps = {
  type: ['type', 's', ({ left }) => left + 's'],
  backspace: ['backspace', 'Backspace', ({ left }) => left],
  'shift-enter': ['break', 'Enter', ({ left }) => left + '\n'],
  'type-after-break': ['typeAfterBreak', 'a', ({ left }) => left + '\na'],
  'backspace-after-break': ['eraseAfterBreak', 'Backspace', ({ left }) => left + '\n'],
  join: ['join', 'Backspace', ({ left }) => left]
}
function steps(scenario) {
  return scenario.operations.map(operation => {
    const definition = operationSteps[operation]
    assert.ok(definition, `Unsupported operation ${operation}`)
    const [action, key, expectedPrefix] = definition
    const prefix = expectedPrefix(scenario)
    return { action, key, expected: prefix + scenario.right, caret: prefix.length }
  })
}
function sourcePlugin(mode, loadedSourceInputs, sourceMutations) {
  return {
    name: 't005-current-source-and-decoration-instrumentation',
    enforce: 'pre',
    resolveId(source, importer) {
      if (!importer || !source.startsWith('.') || !source.endsWith('.js')) return
      const candidate = resolve(dirname(importer), source.slice(0, -3) + '.ts')
      if (existsSync(candidate)) {
        loadedSourceInputs[relative(root, candidate)] = digest(readFileSync(candidate))
        return candidate
      }
      const tsx = candidate.slice(0, -3) + '.tsx'
      if (existsSync(tsx)) return tsx
    },
    transform(code, id) {
      const sourceId = id.split('?')[0]
      if (sourceId.startsWith(join(root, 'packages/')) || sourceId.startsWith(join(root, 'apps/desktop/src/'))) {
        loadedSourceInputs[relative(root, sourceId)] = digest(code)
      }
      if (sourceId.endsWith('/InlineComposer.tsx') && mode === 'fold-off') {
        const anchor = ', composerLongPastePlugin.configure({ collapseLongPastes })'
        assert.equal(code.split(anchor).length, 2, 'Fold plugin source anchor must be unique')
        const before = digest(code)
        code = code.replace(anchor, '')
        sourceMutations.foldPlugin = { path: relative(root, sourceId), before, after: digest(code), enabled: false }
      }
      if (sourceId.endsWith('/composer-decorations.ts')) {
        const markdownAnchor = '  return decorations\n}\n\nexport const composerMarkdownExtension'
        assert.equal(code.split(markdownAnchor).length, 2, 'Markdown decoration return anchor must be unique')
        code = code.replace(markdownAnchor, '  globalThis.__composerPerformance?.recordDecorations?.("markdown", decorations.length)\n  return decorations\n}\n\nexport const composerMarkdownExtension')
        const keywordAnchor = '          return decorations\n        }\n      }\n    }\n  })\n}'
        assert.equal(code.split(keywordAnchor).length, 2, 'Keyword decoration return anchor must be unique')
        code = code.replace(keywordAnchor, '          globalThis.__composerPerformance?.recordDecorations?.("keyword", decorations.length)\n          return decorations\n        }\n      }\n    }\n  })\n}')
      }
      if (sourceId.endsWith('/composer-long-paste.ts')) {
        const foldAnchor = '  return { from, to, anchor, expanded, locked, decorations: DecorationSet.create(doc, decorations) }'
        assert.equal(code.split(foldAnchor).length, 2, 'Fold decoration return anchor must be unique')
        code = code.replace(foldAnchor, '  globalThis.__composerPerformance?.recordFold?.(expanded, decorations.length)\n' + foldAnchor)
      }
      return code
    }
  }
}
async function runMode(mode) {
  const temp = await mkdtemp(join(tmpdir(), `composer-t005-${mode}-`))
  const loadedSourceInputs = {}
  const sourceMutations = {}
  const aliases = [
    { find: 'fixture-peer', replacement: join(import.meta.dirname, 'textarea.jsx') },
    ...binding.aliases,
    ...await menuRendererSources(root)
  ]
  const viteConfig = {
    root: import.meta.dirname,
    configFile: false,
    logLevel: 'error',
    base: './',
    esbuild: { jsx: 'automatic' },
    resolve: { alias: aliases, dedupe: ['react', 'react-dom'] },
    define: { 'process.env.NODE_ENV': '"production"' },
    build: { target: 'esnext', outDir: join(temp, 'site') },
    plugins: [sourcePlugin(mode, loadedSourceInputs, sourceMutations)]
  }
  let browser
  let server
  try {
    await build(viteConfig)
    for (const path of ['packages/client-ui/src/components/AgentComposer.tsx', 'packages/client-ui/src/components/InlineComposer.tsx',
      'packages/client-ui/src/lib/composer-decorations.ts']) {
      assert.ok(loadedSourceInputs[path], `Runner did not load current ${path}. Loaded related sources: ${Object.keys(loadedSourceInputs).filter(item => /composer|paste/i.test(item)).join(', ')}`)
    }
    server = await preview({ ...viteConfig, preview: { host: '127.0.0.1', port: 0 } })
    browser = await puppeteer.launch({
      executablePath: process.env.CHROME_BIN ?? await puppeteer.executablePath('chrome'),
      userDataDir: join(temp, 'profile'), headless: true
    })
    const page = await browser.newPage()
    await page.setViewport(profile.execution.viewport)
    const chrome = await browser.version()
    const origin = server.resolvedUrls.local[0]
    const errors = []
    page.on('pageerror', error => errors.push(String(error)))
    await page.setRequestInterception(true)
    page.on('request', request => request.url().startsWith(origin) || request.url().startsWith('data:') ? request.continue() : request.abort())
    await page.goto(origin, { waitUntil: 'load' })
    await page.evaluate(() => document.fonts.ready.then(() => true))
    const samples = []
    for (let round = -warmup; round < rounds; round++) {
      const trace = presentation && round >= 0
      const firstSample = samples.length
      if (trace) await page.tracing.start({ categories: ['devtools.timeline'] })
      for (const [index, scenario] of scenarios.entries()) {
        const order = (round + index) % 2 === 0 ? ['agent', 'peer'] : ['peer', 'agent']
        await page.evaluate(value => window.comparison.reset(value), scenario.left + scenario.right)
        for (const id of order) {
          await page.evaluate((...args) => window.comparison.focus(...args), id, scenario.left + scenario.right, scenario.left.length)
          for (const step of steps(scenario)) {
            if (step.key === 'Enter') await page.keyboard.down('Shift')
            await page.keyboard.press(step.key)
            if (step.key === 'Enter') await page.keyboard.up('Shift')
            const result = await page.evaluate((...args) => window.comparison.read(...args), id, step.key, step.expected, step.caret)
            if (presentation) await page.evaluate(() => new Promise(done => requestAnimationFrame(() => done())))
            if (round >= 0) samples.push({ mode, round, scenario: scenario.name, editor: id, action: step.action, ...result })
          }
        }
      }
      if (trace) {
        const traceEvents = JSON.parse(new TextDecoder().decode(await page.tracing.stop())).traceEvents
        keyTimings(traceEvents, samples.slice(firstSample))
      }
    }
    const pasteText = Array.from({ length: profile.foldPaste.lines }, (_, index) =>
      profile.foldPaste.textLine.replace('000', String(index).padStart(3, '0'))).join('\n')
    const pasteExpected = profile.foldPaste.seed + pasteText
    const continuationSamples = []
    for (let index = 0; index < rounds; index++) {
      await page.evaluate(value => window.comparison.reset(value), profile.foldPaste.seed)
      await page.evaluate((value, caret) => window.comparison.focus('agent', value, caret), profile.foldPaste.seed, profile.foldPaste.seed.length)
      const pasted = await page.evaluate(text => window.comparison.paste(text), pasteText)
      const pastedSelection = await page.evaluate((expected, caret) => window.comparison.verifyCaret('agent', expected, caret), pasteExpected, pasteExpected.length)
      const pastedVisibility = await page.evaluate(() => window.comparison.foldVisibility('agent'))
      assert.ok(pastedVisibility.caretVisible && pastedVisibility.tailVisible && pastedVisibility.buttonVisible &&
        pastedVisibility.overlap === 0, `Folded paste visibility failed: ${JSON.stringify(pastedVisibility)}`)
      assert.equal(pasted.body, pasteExpected)
      assert.equal(pasted.selection.empty, true)
      assert.ok(pasted.selection.start > profile.foldPaste.seed.length)
      if (mode === 'fold-on') {
        assert.equal(pasted.state.present, true)
        assert.equal(pasted.state.expanded, !profile.foldPaste.expectedHiddenWhenEnabled)
        assert.equal(pasted.state.hidden > 0, profile.foldPaste.expectedHiddenWhenEnabled)
      } else {
        assert.equal(pasted.state.present, false)
        assert.equal(pasted.state.hidden, 0)
      }
      if (presentation) await page.tracing.start({ categories: ['devtools.timeline'] })
      await page.keyboard.press('x')
      const continued = await page.evaluate((expected, caret) => window.comparison.readCaret('agent', 'x', expected, caret),
        pasteExpected + 'x', pasteExpected.length + 1)
      if (presentation) {
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => done())))
        const traceEvents = JSON.parse(new TextDecoder().decode(await page.tracing.stop())).traceEvents
        keyTimings(traceEvents, [continued])
      }
      assert.ok(Number.isFinite(continued.timeStamp), 'Fold continuation is missing key timestamp')
      assert.ok(continued.input === null || Number.isFinite(continued.input), 'Fold continuation has invalid input timing')
      if (presentation) assert.ok(Number.isFinite(continued.presentation), 'Fold continuation is missing presentation timing')
      assert.equal(continued.body, pasteExpected + 'x')
      assert.equal(continued.selection.empty, true)
      const continuedVisibility = await page.evaluate(() => window.comparison.foldVisibility('agent'))
      assert.ok(continuedVisibility.caretVisible && continuedVisibility.tailVisible && continuedVisibility.buttonVisible &&
        continuedVisibility.overlap === 0, `Folded continuation visibility failed: ${JSON.stringify(continuedVisibility)}`)
      continuationSamples.push({
        index, state: pasted.state, pasteSelection: pastedSelection,
        ...continued, presentation: continued.presentation ?? null
      })
    }
    await page.evaluate(value => window.comparison.reset(value), profile.foldPaste.seed)
    await page.evaluate((value, caret) => window.comparison.focus('agent', value, caret), profile.foldPaste.seed, profile.foldPaste.seed.length)
    const paste = await page.evaluate(text => window.comparison.paste(text), pasteText)
    const beforeKey = await page.evaluate(async (expected, caret) => ({
      selection: window.comparison.verifyCaret('agent', expected, caret),
      snapshot: await window.comparison.snapshot()
    }), pasteExpected, pasteExpected.length)
    await page.keyboard.press('x')
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
    const afterKey = await page.evaluate(() => window.comparison.snapshot())
    if (mode === 'fold-on') {
      assert.equal(paste.state.present, true)
      assert.equal(paste.state.expanded, false)
      assert.ok(paste.state.hidden > 0)
      const expanded = await page.evaluate(() => window.comparison.toggleFold())
      assert.equal(expanded.expanded, true)
      const collapsed = await page.evaluate(() => window.comparison.toggleFold())
      assert.equal(collapsed.expanded, false)
      const undoTyped = await page.evaluate(() => window.comparison.undo())
      assert.equal(undoTyped.body, pasteExpected)
      const undoPaste = await page.evaluate(() => window.comparison.undo())
      assert.equal(undoPaste.body, profile.foldPaste.seed)
      paste.expanded = expanded
      paste.collapsed = collapsed
      paste.undoTyped = undoTyped
      paste.undoPaste = undoPaste
      // Short, unwrapped lines isolate the inline control from soft line breaks.
      await page.evaluate(seed => window.comparison.focus('agent', seed, seed.length), profile.foldPaste.seed)
      paste.lineHeights = await page.evaluate(async () => {
        const lines = () => Array.from(document.querySelectorAll('#agent .tiptap p'),
          paragraph => paragraph.getBoundingClientRect().height).filter(height => height > 0)
        await window.comparison.paste(Array.from({ length: 7 }, (_, n) => '第' + (n + 1) + '行').join('\n'))
        const folded = lines()
        await window.comparison.toggleFold()
        return { folded, expanded: lines() }
      })
      const { folded, expanded: allLines } = paste.lineHeights
      assert.equal(folded.length, 2)
      assert.equal(allLines.length, 7)
      assert.ok([...folded, ...allLines].every(height => Math.abs(height - allLines[1]) < 0.5),
        `Paste toggle changed line height: ${JSON.stringify(paste.lineHeights)}`)
    } else {
      assert.equal(paste.state.present, false)
      assert.equal(paste.state.hidden, 0)
      const undoTyped = await page.evaluate(() => window.comparison.undo())
      assert.equal(undoTyped.body, pasteExpected)
      const undoPaste = await page.evaluate(() => window.comparison.undo())
      assert.equal(undoPaste.body, profile.foldPaste.seed)
      paste.undoTyped = undoTyped
      paste.undoPaste = undoPaste
    }
    assert.equal(beforeKey.snapshot.body, pasteExpected)
    assert.equal(beforeKey.selection.empty, true)
    assert.equal(afterKey.body, pasteExpected + 'x')
    assert.equal(afterKey.selection.empty, true)
    const cleanup = await page.evaluate(() => window.comparison.cleanup())
    assert.equal(cleanup.after, 0)
    assert.deepEqual(errors, [])
    const rows = Object.entries(Object.groupBy(samples, sample => [sample.scenario, sample.editor, sample.action].join('/')))
      .map(([group, batch]) => ({ group, commit: stats(batch.map(sample => sample.commit)), frame: stats(batch.map(sample => sample.frame)),
        presentation: presentation ? stats(batch.map(sample => sample.presentation)) : undefined,
        decorationCreates: stats(batch.map(sample => sample.decorations.markdown + sample.decorations.keyword)),
        decorationItems: stats(batch.map(sample => sample.decorations.markdownItems + sample.decorations.keywordItems)),
        samples: batch.map(sample => ({ round: sample.round, body: sample.body, caret: sample.caret, selection: sample.selection,
          timeStamp: sample.timeStamp, input: sample.input, commit: sample.commit, frame: sample.frame,
          presentation: sample.presentation ?? null, decorations: sample.decorations })) }))
    return { mode, chrome, sourceInputs: loadedSourceInputs, sourceMutations, rows,
      foldPaste: { paste, representativeBeforeKey: beforeKey, representativeAfterKey: afterKey,
        continuationSamples, expectedCharacters: pasteExpected.length },
      cleanup, checks: samples.length, errors }
  } finally {
    await browser?.close()
    await server?.close()
    await rm(temp, { recursive: true, force: true })
  }
}
async function runElectron() {
  if (!values['electron-dist']) return { status: 'skipped', reason: 'Pass --electron-dist to run the private composer-stream fixture.' }
  const result = await exec(process.execPath, [join(root, 'apps/desktop/scripts/verify-agent-region-identity-menu.mjs'), '--visual-only', '--composer-stream'], {
    cwd: root,
    env: { ...process.env, ELECTRON_OVERRIDE_DIST_PATH: resolve(values['electron-dist']) },
    maxBuffer: 32 * 1024 * 1024
  })
  const outputText = `${result.stdout}\n${result.stderr}`
  const match = outputText.match(/"receipt":"([^"]+)"/)
  assert.ok(match, 'Electron composer-stream did not return a receipt')
  const receiptPath = resolve(match[1])
  const receipt = JSON.parse(await readFile(receiptPath, 'utf8'))
  assert.equal(receipt.passed, true)
  const renderPath = join(receiptPath, '..', 'fixed', 'render.json')
  const render = JSON.parse(await readFile(renderPath, 'utf8'))
  assert.equal(render.passed, true)
  const compiledPath = join(receiptPath, '..', 'fixed', 'compiled.json')
  const compiled = JSON.parse(await readFile(compiledPath, 'utf8'))
  const required = ['packages/client-ui/src/components/AgentComposer.tsx', 'packages/client-ui/src/components/InlineComposer.tsx']
  const loaded = Object.fromEntries(required.map(path => [path, { expected: binding.monitored[path], actual: compiled.loadedSourceInputs[path] ?? null }]))
  for (const [path, value] of Object.entries(loaded)) assert.equal(value.actual, value.expected, `Electron loaded stale source ${path}`)
  return { status: 'passed', receipt: relative(root, receiptPath), render: relative(root, renderPath), timing: render.timing, frames: render.frames,
    sourceInputs: loaded, userRunTouched: render.userRunTouched, consoleErrors: render.consoleErrors }
}
const modes = []
let currentMode
try {
  for (const mode of ['fold-on', 'fold-off']) {
    currentMode = mode
    modes.push(await runMode(mode))
  }
  const electron = await runElectron()
  const receipt = {
    schema: 'agentmux.composer-performance.v2',
    startedAt, endedAt: new Date().toISOString(), config: relative(root, profilePath), rounds, warmup, presentation,
    sourceBinding: { configPath: binding.configPath, sources: binding.sources, monitored: binding.monitored },
    modes, electron, versions: {
      node: process.version, vite, puppeteer: browserModules('puppeteer-core/package.json').version,
      chrome: modes[0]?.chrome ?? null
    },
    machine: { platform: platform(), arch: arch(), cpu: cpus()[0]?.model },
    boundary: 'private synthetic fixture, no user application, clipboard, focus, Run or network delivery'
  }
  await writeFile(join(output, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n')
  console.log(JSON.stringify({ output, modes: modes.map(mode => mode.mode), electron: electron.status }))
} catch (error) {
  await writeFile(join(output, 'failure.json'), JSON.stringify({
    name: error.name, message: error.message, stack: error.stack,
    mode: currentMode, rounds, warmup, presentation,
    versions: { node: process.version, vite, puppeteer: browserModules('puppeteer-core/package.json').version }
  }, null, 2) + '\n')
  throw error
}
