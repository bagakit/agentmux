import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { AgentMuxClient, AgentMuxFileAgentSessionStore } from '@agentmux/core'
import { aliases, desktopRequire, root } from '../conversation-style-entry/environment.mjs'

const dir = import.meta.dirname
const evidence = resolve(process.env.AGENTMUX_REFERENCE_EVIDENCE ?? join(root, '.local/conversation-side-reference'))
const temporary = await mkdtemp(join(tmpdir(), 'amux-reference-'))
const output = join(temporary, 'build')
const browserRequire = createRequire(join(root, 'packages/browser/package.json'))
const puppeteer = await import(browserRequire.resolve('puppeteer-core'))
const { build, preview } = desktopRequire('vite')
const receipt = { costs: [], frames: [], mutation: null }
let server, browser
const source = 'apps/desktop/src/renderer/src/components/ConversationSideReference.tsx'
async function sample(label, count) {
  const path = join(temporary, label)
  await mkdir(path)
  const transcriptPath = join(path, 'native.jsonl')
  const earlier = '### 重开后的验收条件\n\n1. 回到同一个会话。\n2. 保留读到的位置与未发送的草稿。\n3. 可以继续阅读刚才打开的原文。'
  const middle = Array.from({ length: count }, (_, i) => [i % 2 ? 'assistant' : 'user', i % 2 ? '已核对记录，继续检查较早的消息。' : '再看一下工作区恢复后的读数。'])
  const entries = [['user', '发布前需要检查哪些阅读行为？'], ['assistant', earlier], ...middle,
    ['user', '我已留下草稿。下面这一轮能确认哪些项？'], ['assistant', '### 本轮检查\n\n回到工作区后，原来的消息和草稿都保留了。\n\n我正在复核窄窗口里的阅读位置。']]
  await writeFile(transcriptPath, entries.map(([role, text], i) => JSON.stringify({
    sessionId: 'reference-thread', uuid: 'entry-' + i, type: role, timestamp: new Date(1600000000000 + i * 60000).toISOString(),
    message: { role, content: [{ type: 'text', text }] }
  })).join('\n') + '\n')
  const store = new AgentMuxFileAgentSessionStore(join(path, 'sessions.sqlite'))
  await store.compareAndSwap(null, { kind: 'agent', agentSessionId: 'reader', providerId: 'claude', executorId: 'claude', hostId: 'local', workspacePath: path,
    run: { runId: 'fixture-run' }, retiredRuns: [], hookBindingId: 'fixture', hookToken: 'fixture', createdAt: 1, updatedAt: 1,
    nativeHandle: { kind: 'provider', providerId: 'claude', sessionId: 'reference-thread', transcriptPath } })
  const client = new AgentMuxClient({ store })
  try {
    const query = { hostId: 'local', agentSessionId: 'reader', limit: 100, maxBytes: 4 * 1024 * 1024 }
    let page = await client.readAgentConversation(query)
    const opening = page.coverage.flatMap(value => value.gaps).find(gap => gap.code === 'AGENT_CONVERSATION_SOURCE_OPENING')
    if (opening?.continuation) page = await client.readAgentConversation({ ...query, cursor: opening.continuation })
    assert.equal(page.items.filter(item => item.kind === 'item').length, entries.length)
    const changes = await client.readConversationChanges({ ...query, checkpoint: page.window.checkpoint, view: page.window.view })
    await writeFile(join(output, label + '.json'), JSON.stringify({ page, changes }))
  } finally { await client.dispose() }
}
try {
  await mkdir(evidence, { recursive: true })
  await build({ configFile: false, root: dir, base: './', logLevel: 'error', resolve: { alias: aliases },
    esbuild: { jsx: 'automatic' }, worker: { format: 'es' }, define: { __AGENTMUX_WEB_PREVIEW__: 'true', 'process.env.NODE_ENV': '"production"' },
    build: { outDir: output, emptyOutDir: true, target: 'esnext', minify: false },
    plugins: [{ name: 'reference-cost-and-old-product-path', enforce: 'pre', transform(code, id) {
      if (id !== join(root, source)) return
      const port = 'return keep ? <ConversationMenuContribution', body = 'const { record, ref, name, providerId } = selected'
      assert.equal(code.split(port).length, 2)
      assert.equal(code.split(body).length, 2)
      receipt.sourceSHA256 = createHash('sha256').update(code).digest('hex')
      return code.replace(port, "return keep && !globalThis.__removeReferenceCommand ? <ConversationMenuContribution")
        .replace(body, 'globalThis.__bodyRenders = (globalThis.__bodyRenders ?? 0) + 1; ' + body)
    } }] })
  await sample('small', 4)
  await sample('large', 52)
  server = await preview({ configFile: false, root: dir, build: { outDir: output }, logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } })
  const url = 'http://127.0.0.1:' + server.httpServer.address().port + '/'
  browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    headless: true, userDataDir: join(temporary, 'chrome') })
  async function exercise(query, width, mutant = false) {
    const page = await browser.newPage()
    try {
      await page.setViewport({ width, height: 700, deviceScaleFactor: 1 })
      await page.evaluateOnNewDocument(value => { window.__removeReferenceCommand = value }, mutant)
      await page.goto(url + '?' + query, { waitUntil: 'networkidle0' })
      await page.waitForSelector('.activity-feed [data-native-record-id]')
      // Scroll the original shell into view before its progressive body and menu mount.
      const rows = await page.$$('.activity-feed [data-native-record-id]')
      const pinned = rows[1], current = rows.at(-1)
      async function menu(row, action = '留在旁边对照') {
        await row.evaluate(node => node.scrollIntoView({ block: 'center' }))
        const trigger = await row.waitForSelector('[aria-label="更多消息操作"]')
        await trigger.click()
        await page.waitForSelector('[role="menu"]')
        return page.$('::-p-aria(' + action + '[role="menuitem"])')
      }
      const command = await menu(pinned)
      assert.ok(command, 'The original message menu must offer a side reference')
      const before = await page.evaluate(() => ({ ...window.referenceProof.costs }))
      await command.click()
      const aside = await page.waitForSelector('aside[aria-label="对照消息"]')
      assert.match(await aside.evaluate(node => node.innerText), /重开后的验收条件/)
      const original = await pinned.$eval('[data-conversation-item-ref]', n => n.dataset.conversationItemRef)
      assert.equal(await aside.$eval('[data-conversation-item-ref]', n => n.dataset.conversationItemRef), original)
      await current.evaluate(node => node.scrollIntoView({ block: 'center' }))
      await current.waitForSelector('.log-turn__text')
      await page.evaluate(async () => {
        await document.fonts.ready
        const feed = document.querySelector('.activity-feed')
        let previous = '', steady = 0
        for (let i = 0; i < 120 && steady < 5; i++) {
          await new Promise(requestAnimationFrame)
          const now = [feed.scrollHeight, feed.scrollTop].join('/')
          steady = now === previous ? steady + 1 : 0
          previous = now
        }
        if (steady < 5) throw Error('The original reading layout did not settle')
      })
      await page.focus('textarea')
      await page.type('textarea', ' 已复核。')
      const draft = await page.$eval('textarea', n => n.value)
      const position = await page.$eval('.activity-feed', n => n.scrollTop)
      for (let i = 0; i < 4; i++) await page.evaluate(async () => { window.referenceProof.update(); await new Promise(requestAnimationFrame) })
      assert.equal(await page.$eval('textarea', n => n === document.activeElement && n.value), draft)
      assert.ok(Math.abs((await page.$eval('.activity-feed', n => n.scrollTop)) - position) < 2)
      assert.equal(await page.evaluate(() => window.__bodyRenders), 1)
      const actual = await page.evaluate(() => ({ ...window.referenceProof.costs }))
      assert.deepEqual(actual, before)
      receipt.costs.push({ rows: rows.length, width, bodyRenders: 1, before, after: actual })
      const file = width > 680 ? 'wide.png' : 'narrow.png'
      await page.screenshot({ path: join(evidence, file) })
      receipt.frames.push(file)
      await (await page.$('::-p-aria(回原文[role="button"])')).click()
      await page.waitForFunction(expected => document.activeElement?.closest('.activity-feed [data-conversation-item-ref]')?.dataset.conversationItemRef === expected, {}, original)
      const replacement = await menu(current, '换为这条对照消息')
      await replacement.click()
      assert.match(await aside.evaluate(node => node.innerText), /本轮检查/)
      assert.doesNotMatch(await aside.evaluate(node => node.innerText), /重开后的验收条件/)
      await (await page.$('::-p-aria(收起对照[role="button"])')).click()
      assert.equal(await aside.$('.conversation-reference__body'), null)
      if (width <= 680) {
        await page.screenshot({ path: join(evidence, 'narrow-collapsed.png') })
        receipt.frames.push('narrow-collapsed.png')
      }
      await (await page.$('::-p-aria(展开对照[role="button"])')).click()
      assert.match(await aside.evaluate(node => node.innerText), /本轮检查/)
      await (await page.$('::-p-aria(关闭对照[role="button"])')).click()
      assert.equal(await page.$('aside[aria-label="对照消息"]'), null)
      assert.equal(await page.$eval('textarea', n => n.value), draft)
    } finally { await page.close() }
  }
  await assert.rejects(exercise('mutant', 1080, true), /The original message menu must offer a side reference/)
  receipt.mutation = 'Removing the actual menu contribution failed its entry assertion.'
  await exercise('', 1080)
  await exercise('large&light', 400)
  console.log(JSON.stringify(receipt))
} finally {
  await browser?.close()
  if (server) await server.close()
  await writeFile(join(evidence, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n')
  await rm(temporary, { recursive: true, force: true })
}
