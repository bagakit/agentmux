import { createServer as http } from 'node:http'
import { createServer as https } from 'node:https'
import type { Server, Socket } from 'node:net'
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes, X509Certificate } from 'node:crypto'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, extname } from 'node:path'
import { createRequire } from 'node:module'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'
import { expect, it } from 'vitest'
import { createRelayGateway, hashPublisherToken } from '@agentmux/relay/gateway'
import { connectionOfferUrl, parseConnectionOfferUrl } from '@agentmux/relay/offer'
import { AgentMuxSpatialStateStore } from '../../../../../packages/core/src/spatial-state'
import { actualRelayOwner } from '../../../../../packages/core/test/helpers/relay-carrier-owner'

async function listen(server: Server) {
  await new Promise<void>((done, fail) => server.once('error', fail).listen(0, '127.0.0.1', done))
  const a = server.address()
  if (!a || typeof a === 'string') throw Error('missing local listener')
  return '127.0.0.1:' + a.port
}

// Serialized into the fixture page. A laid-out conversation can still contain
// hidden history, text outside the scrollport or an answer under the composer.
function markVisibleRestore() {
  const pending = new Map([
    ['mobile-answer', ['.mobile-conversation', '已核对原会话的消息。']],
    ['mobile-reading-ready', ['.mobile-conversation [data-captured-reply-observation="answer"] .conversation-reply-observation__toggle', '已核对原会话的消息。']],
    ['mobile-draft', ['.mobile-conversation [contenteditable=true]', '回到原来的草稿']]
  ] as const)
  requestAnimationFrame(function measure() {
    for (const [mark, [selector, text]] of pending) {
      const surface = document.querySelector(selector)
      if (!surface) continue
      const nodes = document.createTreeWalker(surface, NodeFilter.SHOW_TEXT)
      for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
        const start = node.nodeValue?.indexOf(text) ?? -1
        const parent = node.parentElement
        if (start < 0 || !parent?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue
        const range = document.createRange()
        range.setStart(node, start)
        range.setEnd(node, start + text.length)
        const lines = Array.from(range.getClientRects())
        if (!lines.length || !lines.every(line => line.width > 0 && line.height > 0 &&
          parent === document.elementFromPoint(line.left + line.width / 2, line.top + line.height / 2))) continue
        performance.mark(mark)
        pending.delete(mark)
        break
      }
    }
    if (pending.size) requestAnimationFrame(measure)
  })
}

it('a standalone Mobile install opens a different WSS origin and returns to its original Host', async () => {
  const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE_PATH || 'playwright-core')
  const root = await mkdtemp(join(tmpdir(), 'mob-'))
  const close: Array<() => Promise<unknown>> = []
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=127.0.0.1', '-days', '1',
      '-keyout', join(root, 'key'), '-out', join(root, 'cert')], { stdio: 'ignore' })
    const tls = { key: await readFile(join(root, 'key')), cert: await readFile(join(root, 'cert')) }
    const pin = createHash('sha256').update(new X509Certificate(tls.cert).publicKey.export({ type: 'spki', format: 'der' })).digest('base64')
    const dist = resolve(import.meta.dirname, '../../../dist-web')
    const release = JSON.parse(await readFile(join(dist, 'mobile-release.json'), 'utf8'))
    const files = new Map<string, { raw: Buffer; br?: Buffer; gzip?: Buffer }>()
    let preferBrotli = false
    // Measure uncached downloads independently of the offline installation below.
    let allowWorker = false, styleRequests = 0
    for (const { path } of release.files) {
      const source = join(dist, path)
      const raw = await readFile(source)
      if (/\.(css|js)$/u.test(path)) {
        const br = await readFile(source + '.br'), gzip = await readFile(source + '.gz')
        expect(brotliDecompressSync(br).equals(raw) && gunzipSync(gzip).equals(raw), path).toBe(true)
        files.set('/' + path, { raw, br, gzip })
      } else files.set('/' + path, { raw })
    }
    const types: Record<string,string> = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.png': 'image/png', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' }
    const site = https(tls, (req, res) => {
      if (req.url === '/favicon.ico') { res.writeHead(204).end(); return }
      const path = new URL(req.url!, 'https://localhost').pathname.replace(/^\/$/u, '/index.html')
      if (path === '/mobile-release.json') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' }).end(JSON.stringify(release))
        return
      }
      if (allowWorker && /^\/assets\/agentmux-offline-[\w-]+\.js$/u.test(path)) res.setHeader('service-worker-allowed', '/')
      if (allowWorker && req.headers['sec-fetch-dest'] === 'style' && /^\/assets\/MobileApp-[\w-]+\.css$/u.test(path) && ++styleRequests === 1) {
        res.writeHead(503, { 'Cache-Control': 'no-store' }).end()
        return
      }
      const file = files.get(path)
      if (!file) { res.writeHead(404).end(); return }
      const br = preferBrotli && req.headers['accept-encoding']?.includes('br') && file.br
      const gzip = req.headers['accept-encoding']?.includes('gzip') && file.gzip
      res.writeHead(200, { 'Content-Type': types[extname(path)] ?? 'application/octet-stream', Vary: 'Accept-Encoding',
        ...(br || gzip ? { 'Content-Encoding': br ? 'br' : 'gzip' } : {}),
        'Cache-Control': path.startsWith('/assets/') ? 'public,max-age=31536000,immutable' : 'no-cache' }).end(br || gzip || file.raw)
    })
    const upstream = http(), ingress = https(tls)
    // Browser network emulation can leave the loopback WSS and worker online.
    // Cut both public endpoints, keeping the Mac and its publisher running.
    let offline = false
    const sockets = new Set<Socket>()
    for (const server of [site, ingress]) server.on('connection', socket => {
      if (offline) { socket.destroy(); return }
      sockets.add(socket)
      socket.once('close', () => sockets.delete(socket))
    })
    for (const server of [site, upstream, ingress]) close.push(async () => {
      server.closeAllConnections()
      server.close()
    })
    const origin = 'https://' + await listen(site), endpoint = await listen(ingress)
    const errors: string[] = []
    async function launch() {
      const context = await chromium.launchPersistentContext(join(root, 'browser'), {
        executablePath: process.env.CHROME_PATH, headless: true,
        args: ['--no-proxy-server', '--ignore-certificate-errors-spki-list=' + pin],
        viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'zh-CN'
      })
      close.push(() => context.close())
      const page = await context.newPage()
      page.setDefaultTimeout(15000)
      page.on('pageerror', (error: Error) => errors.push(error.message))
      const network = await context.newCDPSession(page)
      await network.send('Network.enable')
      await network.send('Network.emulateNetworkConditions', { offline: false, latency: 100,
        downloadThroughput: 500000, uploadThroughput: 125000, connectionType: 'cellular4g' })
      return page
    }
    let page = await launch()
    const proof = process.env.MOBILE_PROOF
    const shot = async (name: string) => {
      if (proof) await page.screenshot({ path: join(proof, name + '.png'), animations: 'disabled' })
    }
    try {
      await page.goto(origin)
      const field = page.locator('.mobile-gateway input')
      await field.waitFor()
      const metrics = async () => page.evaluate(() => ({
        ms: Math.round(performance.now()), js: performance.getEntriesByType('resource').filter(r => r.name.endsWith('.js'))
          .reduce((sum, item) => sum + (item as PerformanceResourceTiming).encodedBodySize, 0)
      }))
      const first = await metrics()
      console.log('entry', first)
      expect(first.js).toBeGreaterThan(0)
      expect(first.js).toBeLessThan(120000)
      await shot('entry')
      await page.setViewportSize({ width: 320, height: 568 })
      await shot('narrow')
      await page.setViewportSize({ width: 390, height: 844 })
      await field.fill('https://' + endpoint + '/')
      expect(await page.locator('.mobile-gateway button[type=submit]').isDisabled()).toBe(true)
      await page.getByRole('button', { name: '复制访问公钥' }).tap()
      const key = await page.locator('.mobile-gateway code').innerText()
      const keyed = await metrics()
      expect(keyed.js).toBeLessThan(120000)
      expect(await page.evaluate(() => performance.getEntriesByType('resource').some(r =>
        /\/(conversation-content|conversation-workspace|workspace-reading|workspace-editing|mobile-client|MobileApp|mobile-editing|mobile-composer-editor|mobile-reading)-/u.test(r.name)))).toBe(false)
      const token = randomBytes(32).toString('hex')
      const f = await actualRelayOwner({ outboundRelay: { relay: { endpoint: await listen(upstream), useTls: false },
        publisherToken: token, allowedClientKeys: [key] } })
      await f.store.applyTimelineMutation({ type: 'append', agentSessionId: 'caller', item: { id: 'answer', agentSessionId: 'caller',
        kind: 'assistant_message', source: 'native-hook', status: 'complete', title: '答复',
        content: '已核对原会话的消息。', createdAt: Date.now(), updatedAt: Date.now() } })
      const gateway = createRelayGateway({ publishers: [{ serverId: f.authority.hostId, tokenHash: hashPublisherToken(token) }] })
      close.unshift(() => gateway.stop())
      gateway.attach(upstream); gateway.attach(ingress)
      await expect.poll(async () => (await f.local.call('device.link', { via: 'gateway' })).mobileAccess.state,
        { timeout: 12000 }).toBe('connected')
      const link = await f.local.call('device.link', { via: 'gateway' })
      // This test gateway terminates TLS for the loopback-only publisher.
      const offer = { ...parseConnectionOfferUrl(link.url)!, relay: { endpoint, useTls: true } }
      await field.fill(connectionOfferUrl('https://' + endpoint + '/', offer))
      await page.locator('.mobile-gateway button[type=submit]').tap()
      await page.locator('.mobile-app[data-connection=connected]').waitFor()
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem('agentmux.connection-offer.v2')!))).toEqual(offer)
      await page.getByText('还没读到空间目录，可以先打开已有对话。').waitFor()
      await shot('connected')
      await page.getByRole('button', { name: '手机设置与连接' }).tap()
      expect(await page.locator('.mobile-drawer-connection__address').innerText()).toBe(endpoint)
      await shot('drawer')
      await page.keyboard.press('Escape')
      await page.getByRole('button', { name: '已有对话' }).tap()
      await page.locator('.mobile-agent-row').first().waitFor()
      await shot('focus')
      await new AgentMuxSpatialStateStore().registerFolder({ id: 'browser-project', hostId: 'local', name: 'Mobile', path: f.root })
      await page.locator('.mobile-agent-row button').first().tap()
      const editor = page.locator('[contenteditable=true]:visible').first()
      await editor.waitFor()
      // Browser dispatch to the next animation callback, independent of relay round trips.
      await editor.evaluate((el: HTMLElement) => {
        const samples: number[] = []
        el.addEventListener('input', () => {
          const start = performance.now()
          requestAnimationFrame(() => {
            if (samples.length < 20) samples.push(performance.now() - start)
            if (samples.length === 20) performance.measure('mobile-input-p95', {
              start: 0, duration: [...samples].sort((a,b) => a - b)[18]!
            })
          })
        })
      })
      await editor.pressSequentially('01234567890123456789', { delay: 45 })
      await page.waitForFunction(() => performance.getEntriesByName('mobile-input-p95').length > 0)
      console.log('input → rAF p95 ms', await page.evaluate(() => performance.getEntriesByName('mobile-input-p95')[0]!.duration))
      await editor.fill('回到原来的草稿')
      // A prepared page may exist before the write transaction commits. Only
      // close the browser once the published draft slot references this text.
      const waitForDraft = () => page.waitForFunction(() => {
        const key = 'agentmux-mobile-workface-v1'
        const head = JSON.parse(localStorage.getItem(key) ?? 'null')
        return head?.changes?.some(([bucket, , id]: string[]) => bucket === 'drafts' && id &&
          localStorage.getItem(key + '/' + id) === JSON.stringify('回到原来的草稿'))
      })
      await waitForDraft()
      await shot('conversation')
      await page.context().close()
      page = await launch()
      // Mark both independently before driver scheduling can affect either reading.
      await page.addInitScript(markVisibleRestore)
      async function restore(mode: 'warm' | 'cold' | 'brotli') {
        await page.goto(origin)
        await page.locator('.mobile-conversation').getByText('已核对原会话的消息。').first().waitFor()
        await page.waitForFunction(() => ['mobile-answer', 'mobile-reading-ready', 'mobile-draft'].every(name => performance.getEntriesByName(name).length > 0))
        const timing = await page.evaluate(() => {
          const answer = performance.getEntriesByName('mobile-answer')[0]!.startTime
          const ready = performance.getEntriesByName('mobile-reading-ready')[0]!.startTime
          const draft = performance.getEntriesByName('mobile-draft')[0]!.startTime
          const scripts = (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).filter(r => r.name.endsWith('.js'))
          const js = scripts.map(r => ({
            script: new URL(r.name).pathname.split('/').pop()!,
            start: Math.round(r.startTime), end: Math.round(r.responseEnd), bytes: r.transferSize
          }))
          // A transfer still in flight at first reply must count towards the full startup budget below.
          const completedJsBytesAtAnswer = scripts.reduce((sum, r) => sum + (r.responseEnd <= answer ? r.transferSize : 0), 0)
          return { answerMs: Math.round(answer), readingReadyMs: Math.round(ready), draftMs: Math.round(draft), completedJsBytesAtAnswer, js }
        })
        console.log(mode, JSON.stringify(timing))
        expect(await page.locator('[contenteditable=true]:visible').first().innerText()).toContain('回到原来的草稿')
        return timing
      }
      const warm = await restore('warm')
      expect(warm.js.find(({ script }) => script.startsWith('conversation-content-'))?.bytes).toBe(0)
      await shot('restored')
      const session = await page.context().newCDPSession(page)
      await session.send('Network.enable')
      await session.send('Network.setCacheDisabled', { cacheDisabled: true })
      const cold = await restore('cold')
      const client = cold.js.find(({ script }) => script.startsWith('mobile-client-'))
      expect(client?.bytes).toBeGreaterThan(0)
      const renderer = cold.js.find(({ script }) => script.startsWith('index-'))
      expect(client!.start, 'start SDK before the renderer finishes downloading').toBeLessThan(renderer!.end)
      // Completion of the transport SDK must never be a prerequisite for the saved reader.
      for (const name of ['MobileApp-', 'conversation-content-']) {
        const asset = cold.js.find(({ script }) => script.startsWith(name))
        expect(asset?.bytes, name).toBeGreaterThan(0)
        expect(asset?.start, name).toBeLessThan(client!.end)
      }
      // Shared code can fold into the reader when it has no other consumer.
      for (const asset of cold.js.filter(({ script }) => /^mobile-(reading|editing)-/.test(script))) {
        expect(asset.start, asset.script).toBeLessThan(client!.end)
      }
      const controls = cold.js.find(({ script }) => script.startsWith('conversation-workspace-'))
      expect(controls?.bytes).toBeGreaterThan(0)
      expect(controls!.start, 'reader must not fetch rich controls before the SDK arrives').toBeGreaterThanOrEqual(client!.end)
      expect(controls!.end).toBeLessThanOrEqual(cold.readingReadyMs)
      for (const asset of cold.js.filter(({ script }) => /^workspace-(reading|editing)-/.test(script))) {
        expect(asset.start, asset.script).toBeGreaterThanOrEqual(client!.end)
      }
      const composer = cold.js.find(({ script }) => script.startsWith('mobile-composer-editor-'))
      expect(composer?.bytes).toBeGreaterThan(0)
      expect(composer!.start, 'defer the editor until the transport SDK has downloaded').toBeGreaterThanOrEqual(client!.end)
      expect(composer!.end).toBeLessThanOrEqual(cold.draftMs)
      const transfer = (result: typeof cold) => result.js.reduce((sum, item) => sum + item.bytes, 0)
      expect(transfer(cold)).toBeLessThan(1_150_000)
      preferBrotli = true
      const brotli = await restore('brotli')
      expect(brotli.js.find(({ script }) => script.startsWith('conversation-content-'))?.bytes).toBeGreaterThan(0)
      expect(transfer(brotli)).toBeLessThan(transfer(cold) * 0.90)
      expect(transfer(brotli)).toBeLessThan(970_000)
      expect(brotli.answerMs, 'visible text on the accepted page, 100ms latency, 500kB/s down').toBeLessThan(2000)
      expect(brotli.readingReadyMs, 'the real reply must remain expandable').toBeLessThan(3000)
      expect(brotli.draftMs, 'editor and saved draft must remain usable').toBeLessThan(3000)
      const shortcuts = page.locator('.mobile-session-shortcuts')
      const back = shortcuts.locator('[data-session-back]')
      const actions = shortcuts.locator('[data-session-actions]')
      const draft = page.locator('[contenteditable=true]:visible').first()
      await back.waitFor()
      expect(await back.getAttribute('aria-label')).toBe('返回 Focus')
      await actions.waitFor()
      for (const [width, height] of [[390, 844], [320, 568], [390, 420]]) {
        await page.setViewportSize({ width, height })
        await draft.tap()
        const input = await draft.boundingBox()
        expect(input.height).toBeGreaterThanOrEqual(44)
        for (const offset of [3, 41]) {
          await draft.blur()
          await page.touchscreen.tap(input.x + input.width / 2, input.y + offset)
          expect(await draft.evaluate((el: HTMLElement) => el.contains(document.activeElement))).toBe(true)
        }
        const buttons = await page.locator('.mobile-conversation__composer button:visible').evaluateAll((buttons: HTMLButtonElement[]) =>
          buttons.map(button => {
            const r = button.getBoundingClientRect()
            const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
            return { name: button.ariaLabel || button.title || button.innerText, x: r.x, y: r.y, w: r.width, h: r.height,
              hit: button.contains(hit), inside: r.x >= 0 && r.right <= innerWidth && r.y >= 0 && r.bottom <= innerHeight }
          }))
        expect(buttons.length).toBeGreaterThanOrEqual(7)
        for (const button of buttons) {
          expect(button, button.name).toMatchObject({ inside: true, hit: true })
          expect(Math.min(button.w, button.h), button.name).toBeGreaterThanOrEqual(44)
        }
        for (const shortcut of [back, actions]) {
          const bounds = await shortcut.boundingBox()
          expect(bounds.y).toBeGreaterThan(height / 2)
        }
        expect(await draft.evaluate((el: HTMLElement) =>
          el.contains(document.activeElement) && document.documentElement.scrollWidth <= innerWidth)).toBe(true)
        const notice = page.locator('.mobile-appearance-notice')
        await notice.waitFor()
        expect(await notice.evaluate((el: HTMLElement) => {
          const stack = el.closest('.mobile-notice-stack')!.getBoundingClientRect()
          const row = el.getBoundingClientRect()
          return row.top >= stack.top && row.bottom <= stack.bottom
        })).toBe(true)
        console.log('touch', { width, height, controls: buttons.length })
        await shot('compose-' + width + '-' + height)
      }
      const appearance = page.locator('.mobile-appearance-notice')
      await appearance.locator('.mobile-text-button').tap()
      await page.getByRole('button', { name: '复制主题同步诊断' }).waitFor()
      await shot('diagnostics')
      await page.keyboard.press('Escape')
      await page.waitForFunction(() => document.activeElement?.closest('.mobile-appearance-notice'))
      const originalEditor = await draft.elementHandle()
      await page.setViewportSize({ width: 320, height: 568 })
      await actions.tap()
      await page.locator('[role=dialog] .mobile-goal-menu-entry').waitFor()
      await shot('actions')
      await page.keyboard.press('Escape')
      await page.locator('[role=dialog] .mobile-goal-menu-entry').waitFor({ state: 'hidden' })
      await page.waitForFunction(() => document.activeElement?.hasAttribute('data-session-actions'))
      expect(await draft.evaluate((el: HTMLElement, original: HTMLElement) => el === original, originalEditor)).toBe(true)
      await back.tap()
      await page.locator('.mobile-agent-row button:visible').first().waitFor()
      await shot('returned')
      await page.locator('.mobile-agent-row button').first().tap()
      await page.locator('.mobile-conversation').getByText('已核对原会话的消息。').first().waitFor()
      expect(await draft.innerText()).toContain('回到原来的草稿')
      await appearance.locator('.mobile-notice__dismiss').tap()
      await page.emulateMedia({ colorScheme: 'light' })
      await draft.press('ControlOrMeta+a')
      await draft.press('Backspace')
      await page.waitForFunction(() => !document.querySelector('.mobile-conversation [contenteditable=true]')?.textContent)
      await shot('empty')
      await draft.fill('单手回复时也能输入一段更长的中文，保留所有原有工具和发送操作。')
      await page.locator('.mobile-conversation [contenteditable=true]').getByText('单手回复时', { exact: false }).first().waitFor()
      await shot('multiline')
      expect(await draft.evaluate((el: HTMLElement) => el.scrollWidth <= el.clientWidth)).toBe(true)
      await draft.fill('回到原来的草稿')
      await page.setViewportSize({ width: 390, height: 844 })
      await draft.blur()
      await shot('ready')
      await waitForDraft()
      allowWorker = true
      await page.reload()
      // A failed speculative download can already be retried by the first
      // consumer. A later interruption needs the visible recovery action.
      const retryStyle = page.getByRole('button', { name: '重试加载', exact: true }).first()
      const ready = page.locator('.mobile-app[data-connection=connected]')
      await ready.or(retryStyle).first().waitFor()
      if (await retryStyle.isVisible()) await retryStyle.tap()
      await ready.waitFor()
      expect(styleRequests).toBe(2)
      expect(await page.evaluate(() => Array.from(document.styleSheets).some(sheet =>
        sheet.href?.includes('/MobileApp-') && sheet.cssRules.length > 0))).toBe(true)
      await page.waitForFunction(() => navigator.serviceWorker.controller !== null)
      expect(await page.evaluate(() => new URL(navigator.serviceWorker.controller!.scriptURL).searchParams.get('build'))).toBe(release.buildId)
      offline = true
      for (const socket of sockets) socket.destroy()
      const fallback = await page.reload()
      expect(fallback?.fromServiceWorker()).toBe(true)
      await page.locator('.mobile-app[data-connection=disconnected]').waitFor()
      expect(await draft.innerText()).toContain('回到原来的草稿')
      await draft.fill('离线补充的草稿')
      expect(await page.locator('.composer-send:visible').first().isDisabled()).toBe(true)
      await shot('offline')
      offline = false
      await ready.waitFor()
      await page.locator('.mobile-conversation').getByText('已核对原会话的消息。').first().waitFor()
      expect(await draft.innerText()).toContain('离线补充的草稿')
      await shot('reconnected')
      expect(errors).toEqual([])
      expect(f.authority.devices()).toHaveLength(1)
      expect(f.requests.filter(row => row.frame.method === 'device.hello')).toHaveLength(1)
      expect(f.rawInput).not.toHaveBeenCalled()
      expect(f.requests.some(row => row.frame.method === 'agent.prompt')).toBe(false)
    } catch (error) {
      if (page.isClosed()) throw error
      await shot('failure')
      console.log((await page.locator('body').innerText()).slice(0,500), errors)
      throw error
    }
  } finally {
    for (const cleanup of close.reverse()) await cleanup()
    await rm(root, { recursive: true, force: true })
  }
})
