import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import puppeteer from 'puppeteer-core'
import { runBrowserScript } from '../dist/operations.js'
import { createBrowserPageDispatch, renderBrowserSnapshotText } from '../dist/page.js'

const executablePath = process.env.AGENTMUX_BROWSER_EXECUTABLE
assert.ok(executablePath, 'Set AGENTMUX_BROWSER_EXECUTABLE to a local Chromium executable')
const profile = await mkdtemp(join(tmpdir(), 'amux-observation-'))
let browser
try {
  browser = await puppeteer.launch({
    executablePath, userDataDir: profile, headless: true, pipe: true,
    args: ['--disable-extensions', '--disable-background-networking', '--disable-sync', '--no-first-run']
  })
  const page = await browser.newPage()
  await page.setOfflineMode(true)
  await page.setContent(Array.from({ length: 120 }, (_, i) =>
    '<input type="checkbox" aria-label="Option ' + i + '">').join(''))
  const cdp = await page.createCDPSession()
  const calls = []
  let ledger = null
  const dispatch = createBrowserPageDispatch({
    pageInfo: () => ({ url: page.url(), title: 'Local form', navigationId: 'original' }),
    session: {
      frames: new Map(), frameDiscoveryFailure: null, endedReason: null,
      sendCommand(method, params) {
        calls.push(method)
        return cdp.send(method, params)
      }
    },
    readLedger: async () => ledger,
    writeLedger: async next => { ledger = next }
  })
  const observations = []
  const run = await runBrowserScript({
    code: `
      const before = await snapshot()
      const current = await snapshot.after(click(before.nodes[59].ref))
      const unchanged = await snapshot({ changes: true })
      return { current, unchanged }
    `,
    async onPageCall(name, args) {
      const offset = calls.length
      const value = await dispatch(name, args)
      if (name === 'snapshot') {
        assert.equal(calls.length - offset, value.observation.work.cdpCommands)
        assert.equal(ledger.entries.length, value.nodes.length)
        observations.push(value)
      }
      return value
    }
  })
  assert.ok(run.completed, JSON.stringify(run.failure))
  const [full, changed, stable] = observations
  assert.equal(full.nodes.length, 120)
  assert.equal(full.nodes[59].state.checked, false)
  assert.deepEqual(run.value.current, { result: null, observation: changed })
  assert.deepEqual(changed.changes, { kind: 'delta', added: 0, updated: 1, removed: 0 })
  assert.equal(changed.nodes[0].name, 'Option 59')
  assert.equal(changed.nodes[0].state.checked, true)
  assert.notEqual(changed.nodes[0].ref, full.nodes[59].ref)
  assert.equal(run.value.unchanged.nodes.length, 0)
  assert.deepEqual(stable.changes, { kind: 'delta', added: 0, updated: 0, removed: 0 })
  assert.equal(await page.evaluate(() => document.querySelectorAll(':checked').length), 1)
  assert.equal(calls.filter(name => name === 'Accessibility.getFullAXTree').length, 3)
  const measurements = observations.map(result => ({
    nodes: result.nodes.length,
    bytes: Buffer.byteLength(renderBrowserSnapshotText(result, result.observation)),
    commands: result.observation.work.cdpCommands
  }))
  assert.ok(measurements[1].bytes < measurements[0].bytes)
  assert.equal(measurements[1].commands, measurements[0].commands)
  await page.evaluate(() => {
    for (let i = 120; i <= 200; ++i) {
      const input = document.createElement('input')
      input.type = 'checkbox'
      input.setAttribute('aria-label', 'Option ' + i)
      document.body.append(input)
    }
  })
  const offset = calls.length
  const match = await dispatch('waitForElement', ['Option 200', { exact: true, role: 'checkbox' }])
  const work = calls.slice(offset)
  assert.equal(work.filter(name => name === 'Accessibility.getFullAXTree').length, 1)
  assert.equal(work.length, match.observation.work.cdpCommands)
  assert.equal(match.observation.truncated, true)
  assert.equal(match.nodes.length, 200)
  const last = match.nodes.find(node => node.name === 'Option 200')
  assert.ok(last?.ref)
  await dispatch('click', [last.ref])
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll(':checked')].map(input =>
    input.getAttribute('aria-label'))), ['Option 59', 'Option 200'])
  console.log(JSON.stringify({ measurements, wait: match.observation.work }))
} finally {
  try { await browser?.close() }
  finally { await rm(profile, { recursive: true, force: true, maxRetries: 2 }) }
}
