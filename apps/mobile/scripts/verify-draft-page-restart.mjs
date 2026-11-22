import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../../..')
const app = createRequire(resolve(root, 'apps/mobile/package.json'))
const { build } = createRequire(app.resolve('vite/package.json'))('esbuild')
const puppeteer = await import(createRequire(resolve(root, 'packages/browser/package.json')).resolve('puppeteer-core'))
const mutate = process.argv.includes('--omit-previous-write-receipt')
let mutated = false
const plugins = mutate ? [{ name: 'omit-prior-device-receipt', setup(builder) {
  builder.onLoad({ filter: /device-workface\.ts$/ }, async ({ path }) => {
    const code = await readFile(path, 'utf8'), anchor = 'this.lockedRaw = native && !replace ? committed : undefined'
    assert.equal(code.split(anchor).length, 2)
    mutated = true
    return { contents: code.replace(anchor, 'this.lockedRaw = undefined'), loader: 'ts' }
  })
} }] : []
const fixture = await build({ plugins, stdin: { contents: `
import { getDeviceWorkface, emptyDeviceWorkface } from './src/recovery/device-workface'
import { createLocalDrafts } from './src/conversation/local-drafts'
const owner = getDeviceWorkface()
let local
window.device = {
  async seed() {
    const record = emptyDeviceWorkface()
    record.conversation.drafts.push(['retained','original'])
    record.recordId = 'original-device'
    localStorage.setItem('agentmux-mobile-workface-v1', JSON.stringify(record))
    return owner.recordIdentity()
  },
  open() { local = createLocalDrafts() },
  async text(key, text) {
    const expected = local.drafts.get(key)
    local.drafts.set(key, text)
    await local.saveText(key, expected)
    if (local.notice) throw new Error(local.notice)
  },
  async backup() { return JSON.parse(await local.exportCommittedBackup()).workface },
  head() { return localStorage.getItem('agentmux-mobile-workface-v1') },
  async abortHead(key, value) {
    const put = IDBObjectStore.prototype.put
    let proposed
    IDBObjectStore.prototype.put = function(raw, key) {
      if (this.name === 'write-lock') { proposed = raw; throw Error('simulated crash before IDB commit') }
      return put.call(this, raw, key)
    }
    try { await this.text(key, value) }
    catch (error) { if (!proposed || !local.notice) throw error; return proposed }
    finally { IDBObjectStore.prototype.put = put }
    throw Error('unconfirmed text received a save receipt')
  },
  async interruptView() {
    const write = Storage.prototype.setItem
    let interrupted = false
    Storage.prototype.setItem = function(k, v) {
      if (k === 'agentmux-mobile-workface-v1') { interrupted = true; throw Error('process stopped before projecting the committed head') }
      return write.call(this,k,v)
    }
    try { await this.text('before-projection', 'saved in original device') }
    catch (error) { if (interrupted && local.notice) return; throw error }
    finally { Storage.prototype.setItem = write }
    throw Error('interrupted view unexpectedly received a save receipt')
  },
  async ready() { await owner.preparePageReload() },
  async writeWithView(head, key, text) {
    const read = Storage.prototype.getItem, write = Storage.prototype.setItem
    let lagging = true
    Storage.prototype.getItem = function(k) { return lagging && k === 'agentmux-mobile-workface-v1' ? head : read.call(this, k) }
    Storage.prototype.setItem = function(k, v) { if (k === 'agentmux-mobile-workface-v1') lagging = false; return write.call(this, k, v) }
    try { await this.text(key, text) }
    finally { Storage.prototype.getItem = read; Storage.prototype.setItem = write }
  },
  read() { return owner.snapshot() }
}`, resolveDir: resolve(root, 'apps/mobile') }, bundle: true, write: false, platform: 'browser', format: 'esm',
  define: { 'process.env.NODE_ENV': '"test"' } })
const js = fixture.outputFiles[0].contents
const server = createServer((request, response) => {
  if (request.url === '/device.js') {
    response.writeHead(200, { 'content-type': 'application/javascript' }); response.end(js)
  } else {
    response.writeHead(200, { 'content-type': 'text/html' }); response.end('<!doctype html><script type="module" src="/device.js"></script>')
  }
})
const profile = await mkdtemp(join(tmpdir(), 'amux-device-draft-'))
let browser
try {
  await new Promise((listen, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', listen) })
  const origin = 'http://127.0.0.1:' + server.address().port
  const launch = () => puppeteer.launch({ channel: 'chrome', headless: true, userDataDir: profile, args: ['--disable-background-networking'] })
  const open = async () => {
    const page = await browser.newPage()
    await page.goto(origin)
    await page.waitForFunction(() => !!window.device)
    return page
  }
  browser = await launch()
  const writerPid = browser.process().pid
  const first = await open(), identity = await first.evaluate(() => window.device.seed()), second = await open(), third = await open()
  await Promise.all([first, second, third].map(page => page.evaluate(() => window.device.open())))
  await first.evaluate(() => window.device.text('first', 'one'))
  await second.evaluate(() => window.device.text('second', 'two'))
  const before = await second.evaluate(() => window.device.head())
  const backup = await second.evaluate(() => window.device.backup())
  assert.deepEqual(Object.fromEntries(backup.conversation.drafts), {retained: 'original', first: 'one', second: 'two'})
  const aborted = await first.evaluate(() => window.device.abortHead('unconfirmed','original unsaved text'))
  const other = await first.evaluate(() => window.device.abortHead('unconfirmed-again','second unsaved text'))
  assert.notEqual(JSON.parse(other).publication, JSON.parse(aborted).publication)
  assert.equal(await first.evaluate(() => window.device.head()), before)
  await second.evaluate(raw => window.device.writeWithView(raw, 'confirmed-before-fork','three'), before)
  const confirmed = JSON.parse(await second.evaluate(() => window.device.head()))
  const fork = JSON.parse(aborted)
  assert.notEqual(fork.publication, confirmed.publication)
  assert.equal(fork.revision, confirmed.revision)
  if (process.argv.includes('--higher-fork')) fork.revision += 1
  await third.evaluate(raw => window.device.writeWithView(raw, 'after-fork', 'four'), JSON.stringify(fork))
  if (!mutate) await third.evaluate(() => window.device.interruptView())
  await browser.close()
  browser = await launch()
  assert.notEqual(browser.process().pid, writerPid)
  const reopened = await open()
  await reopened.evaluate(() => window.device.ready())
  const snapshot = await reopened.evaluate(() => window.device.read())
  assert.equal(snapshot.issue, null)
  assert.equal(snapshot.record.recordId, identity)
  const drafts = Object.fromEntries(snapshot.record.conversation.drafts)
  assert.equal(drafts['after-fork'], 'four')
  if (mutate) {
    assert.ok(mutated)
    assert.equal(drafts['confirmed-before-fork'], undefined, 'Using the renderer view must lose the preceding confirmed edit')
    console.log('Mutation detected: using the renderer view lost a confirmed draft after restart.')
  } else {
    assert.deepEqual(drafts, { retained: 'original', first: 'one', second: 'two', 'confirmed-before-fork': 'three', 'after-fork': 'four', 'before-projection': 'saved in original device' })
    assert.ok(snapshot.record.conversation.conflicts.some(item => item.bucket === 'drafts' && item.key === 'unconfirmed' && item.value === 'original unsaved text'))
    assert.ok(snapshot.record.conversation.conflicts.some(item => item.bucket === 'drafts' && item.key === 'unconfirmed-again' && item.value === 'second unsaved text'))
    await reopened.evaluate(() => window.device.open())
    const exportAfterRestart = await reopened.evaluate(() => window.device.backup())
    assert.deepEqual(exportAfterRestart.conversation, snapshot.record.conversation)
    console.log('Three writers, cross-page export, aborted input recovery and confirmed drafts survived a real browser restart.')
  }
} finally {
  try { await browser?.close() } finally {
    await new Promise(resolve => server.close(resolve))
    await rm(profile, { recursive: true, force: true })
  }
}
