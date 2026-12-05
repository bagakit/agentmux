import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { arch, cpus, platform, tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { build, preview, version as vite } from 'vite'
import { keyTimings, stats } from './event-timing.mjs'
import { menuRendererSources } from '../../lib/menu-renderer-sources.mjs'

const startedAt = new Date().toISOString()
const { values } = parseArgs({ options: {
  presentation: { type: 'boolean' }, output: { type: 'string' }, chatscope: { type: 'string' }, rounds: { type: 'string', default: '24' }
} })
const rounds = Number(values.rounds)
assert.ok(Number.isSafeInteger(rounds) && rounds >= 2 && rounds % 2 === 0, 'Use an even number of rounds >= 2')
const root = resolve(import.meta.dirname, '../../../../..')
const local = createRequire(import.meta.url)
const browserModules = createRequire(join(root, 'packages/browser/package.json'))
const puppeteer = browserModules('puppeteer-core').default
const peer = values.chatscope ? 'chatscope' : 'textarea'
const output = values.output ? resolve(values.output) : await mkdtemp(join(tmpdir(), 'composer-results-'))
await mkdir(output, { recursive: true })
console.log('Output', output)
const versions = {
  node: process.version, vite, puppeteer: browserModules('puppeteer-core/package.json').version,
  react: local('react/package.json').version, reactDOM: local('react-dom/package.json').version,
  tiptap: local(join(root, 'packages/client-ui/node_modules/@tiptap/react/package.json')).version
}
const alias = [{ find: 'fixture-peer', replacement: join(import.meta.dirname, peer + '.jsx') }, ...await menuRendererSources(root)]
const hashes = {}
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
if (peer === 'chatscope') {
  const prefix = resolve(values.chatscope)
  for (const [name, version] of [['@chatscope/chat-ui-kit-react', '2.1.1'], ['@chatscope/chat-ui-kit-styles', '1.4.0']]) {
    const dir = join(prefix, 'node_modules', name)
    versions[name] = local(join(dir, 'package.json')).version
    assert.equal(versions[name], version, name)
    alias.push({ find: name, replacement: dir })
  }
  hashes['peer/package-lock.json'] = digest(await readFile(join(prefix, 'package-lock.json')))
}
const temp = await mkdtemp(join(tmpdir(), 'composer-edit-'))
const source = 'packages/client-ui/src/components/'
const config = {
  root: import.meta.dirname, configFile: false, logLevel: 'error', base: './',
  esbuild: { jsx: 'automatic' }, resolve: { alias, dedupe: ['react', 'react-dom'] },
  define: { 'process.env.NODE_ENV': '"production"' },
  build: { target: 'esnext', outDir: join(temp, 'site') },
  plugins: [{ name: 'editing-source-identity', enforce: 'pre', transform(code, id) {
    if (id.startsWith(join(root, 'packages/client-ui/src/')) && /composer.*\.tsx?$/iu.test(id)) {
      hashes[relative(root, id)] = digest(code)
    }
    if (id.endsWith('/MessageInput/MessageInput.js')) hashes['peer/MessageInput.js'] = digest(code)
  } }]
}

const scenarios = [
  { name: 'short', left: 'Review the draft.', right: 'dd a brief summary.' },
  { name: 'long', left: 'Release notes for the next review. '.repeat(240) + 'Ready.', right: 'dd a brief summary.' }
]
function steps({ left, right }) {
  return [
    ['type', 's', left + 's'], ['backspace', 'Backspace', left],
    ['break', 'Enter', left + '\n'], ['typeAfterBreak', 'a', left + '\na'],
    ['eraseAfterBreak', 'Backspace', left + '\n'], ['join', 'Backspace', left]
  ].map(([action, key, prefix]) => ({ action, key, expected: prefix + right, caret: prefix.length }))
}

async function exercise(page, scenario, order, screenshot) {
  const initial = scenario.left + scenario.right
  const samples = []
  await page.evaluate(value => window.comparison.reset(value), initial)
  for (const id of order) {
    await page.evaluate((...args) => window.comparison.focus(...args), id, initial, scenario.left.length)
    for (const { action, key, expected, caret } of steps(scenario)) {
      if (key === 'Enter') await page.keyboard.down('Shift')
      await page.keyboard.press(key)
      if (key === 'Enter') await page.keyboard.up('Shift')
      const times = await page.evaluate((...args) => window.comparison.read(...args), id, key, expected, caret)
      if (values.presentation && !screenshot) await page.evaluate(() => new Promise(done => requestAnimationFrame(() => done())))
      samples.push({ name: scenario.name, editor: id === 'agent' ? 'agentmux' : peer, action, ...times })
      if (screenshot && action === 'typeAfterBreak') break
    }
  }
  if (screenshot) await page.screenshot({ path: join(output, scenario.name + '.png'), fullPage: true })
  return samples
}

// Chromium's IME protocol drives real composition events. These correctness probes are untimed.
async function checkComposition(page) {
  await page.evaluate(() => window.comparison.finishTiming())
  const session = await page.createCDPSession()
  const compose = text => session.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
  const inspect = () => page.evaluate(() => window.comparison.inspect())
  const results = []
  const seed = '草稿'
  for (const [operation, commit] of [['append', '中文'], ['append', 'zhong'], ['replace', '中文'], ['replace', 'zhong'], ['replace', '']]) {
    await page.evaluate(async seed => {
      await window.comparison.reset(seed)
      await window.comparison.focus('agent', seed, seed.length)
    }, seed)
    await compose('zh')
    await compose('zhong')
    const before = await inspect()
    assert.equal(before.value, seed + 'zhong')
    const suffix = '\n\n队列移回'
    const incoming = operation === 'append' ? before.value + suffix : '外部新稿'
    await page.evaluate(value => window.comparison.replace(value), incoming)
    const during = await inspect()
    assert.equal(during.live, before.live)
    assert.equal(during.value, incoming)
    if (commit) await session.send('Input.insertText', { text: commit })
    else await compose('')
    const expected = operation === 'append' ? seed + commit + suffix : incoming
    const after = await inspect()
    assert.deepEqual(after, { live: expected, value: expected, sent: [], focused: true })
    await page.keyboard.press('Enter')
    assert.deepEqual((await inspect()).sent, [expected])
    if (operation === 'append') {
      const caret = await page.evaluate(() => {
        const editor = document.querySelector('#agent .tiptap').editor
        editor.commands.undo()
        return editor.state.selection.from
      })
      assert.equal(caret, seed.length + 1)
      assert.deepEqual(await inspect(), { live: seed + suffix, value: seed + suffix, sent: [], focused: true })
    }
    results.push({ operation, commit, expected })
  }
  await session.detach()
  return results
}

let browser, server
try {
  await build(config)
  for (const name of ['AgentComposer', 'InlineComposer', 'ComposerCompletionEditor']) assert.ok(hashes[source + name + '.tsx'], name)
  if (peer === 'chatscope') assert.ok(hashes['peer/MessageInput.js'])
  server = await preview({ ...config, preview: { host: '127.0.0.1', port: 0 } })
  browser = await puppeteer.launch({
    executablePath: process.env.CHROME_BIN ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    userDataDir: join(temp, 'profile'), headless: true
  })
  const page = await browser.newPage()
  const viewport = { width: 900, height: 640, deviceScaleFactor: 1 }
  await page.setViewport(viewport)
  const origin = server.resolvedUrls.local[0]
  const errors = []
  page.on('pageerror', e => { console.error(e); errors.push(String(e)) })
  await page.setRequestInterception(true)
  page.on('request', req => req.url().startsWith(origin) || req.url().startsWith('data:') ? req.continue() : req.abort())
  await page.goto(origin, { waitUntil: 'load' })
  await page.evaluate(() => document.fonts.ready.then(() => true))
  const samples = []
  const warmup = 2
  for (let round = -warmup; round < rounds; round++) {
    const trace = values.presentation && round >= 0
    const firstSample = samples.length
    if (trace) await page.tracing.start({ categories: ['devtools.timeline'] })
    for (const [index, scenario] of scenarios.entries()) {
      const order = (round + index) % 2 === 0 ? ['agent', 'peer'] : ['peer', 'agent']
      const batch = await exercise(page, scenario, order, false)
      if (round >= 0) samples.push(...batch.map(sample => ({ round, first: order[0], ...sample })))
    }
    if (trace) {
      const { traceEvents } = JSON.parse(new TextDecoder().decode(await page.tracing.stop()))
      keyTimings(traceEvents, samples.slice(firstSample))
    }
  }
  for (const scenario of scenarios) await exercise(page, scenario, ['agent', 'peer'], true)
  const composition = await checkComposition(page)
  assert.deepEqual(errors, [])
  const rows = Object.entries(Object.groupBy(samples, s => [s.name, s.action, s.editor].join('/'))).map(([group, batch]) => {
    assert.equal(batch.length, rounds)
    return { group, ...Object.fromEntries(['input', 'commit', 'frame', ...(values.presentation ? ['presentation'] : [])].map(k => [k, stats(batch.map(s => s[k]))])) }
  })
  const receipt = {
    startedAt, endedAt: new Date().toISOString(),
    versions: { ...versions, chrome: await browser.version() }, hashes, viewport,
    machine: { platform: platform(), arch: arch(), cpu: cpus()[0]?.model },
    peer, warmup, rounds, lengths: scenarios.map(s => (s.left + s.right).length),
    unit: 'ms from trusted keydown capture. input = native input capture if emitted, commit = controlled React layout effect, frame = first rAF after commit (not paint). Optional presentation = Chromium EventTiming keydown duration, including event queue and rendering',
    boundary: 'isolated controlled components, untimed Chromium composition probes, no system IME, provider, persistence or network delivery',
    checks: samples.length, composition, rows, samples
  }
  await writeFile(join(output, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n')
  console.table(rows.map(({ group, commit, frame }) => ({ group, p50: commit.p50, p95: commit.p95, frame95: frame.p95 })))
} finally {
  await browser?.close()
  await server?.close()
  await rm(temp, { recursive: true, force: true })
}
