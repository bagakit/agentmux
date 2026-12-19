import { createServer as http } from 'node:http'
import { createServer as https } from 'node:https'
import type { Server } from 'node:net'
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes, X509Certificate } from 'node:crypto'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, extname } from 'node:path'
import { createRequire } from 'node:module'
import { gzipSync } from 'node:zlib'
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
    const files = new Map<string, Buffer>()
    for (const { path } of release.files) files.set('/' + path, gzipSync(await readFile(join(dist, path))))
    const types: Record<string,string> = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.png': 'image/png', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' }
    const site = https(tls, (req, res) => {
      const path = req.url === '/' ? '/index.html' : req.url!
      const file = files.get(path)
      if (!file) { res.writeHead(404).end(); return }
      res.writeHead(200, { 'Content-Type': types[extname(path)] ?? 'application/octet-stream', 'Content-Encoding': 'gzip',
        'Cache-Control': path.startsWith('/assets/') ? 'public,max-age=31536000,immutable' : 'no-cache' }).end(file)
    })
    const upstream = http(), ingress = https(tls)
    for (const server of [site, upstream, ingress]) close.push(async () => {
      server.closeAllConnections()
      server.close()
    })
    const origin = 'https://' + await listen(site), endpoint = await listen(ingress)
    const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH, headless: true,
      args: ['--no-proxy-server', '--ignore-certificate-errors-spki-list=' + pin] })
    close.push(() => browser.close())
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'zh-CN' })
    const page = await context.newPage()
    page.setDefaultTimeout(8000)
    const errors: string[] = []
    page.on('pageerror', (error: Error) => errors.push(error.message))
    page.on('console', (msg: { type(): string; text(): string }) => { if (msg.type() === 'error') console.log(msg.text().slice(0,200)) })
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
      console.log('entry', await metrics())
      await shot('entry')
      await page.setViewportSize({ width: 320, height: 568 })
      await shot('narrow')
      await page.setViewportSize({ width: 390, height: 844 })
      await field.fill('https://' + endpoint + '/')
      expect(await page.locator('.mobile-gateway button[type=submit]').isDisabled()).toBe(true)
      await page.getByRole('button', { name: '复制访问公钥' }).tap()
      const key = await page.locator('.mobile-gateway code').innerText()
      const token = randomBytes(32).toString('hex')
      const f = await actualRelayOwner({ outboundRelay: { relay: { endpoint: await listen(upstream), useTls: false },
        publisherToken: token, allowedClientKeys: [key] } })
      await new AgentMuxSpatialStateStore().registerFolder({ id: 'browser-project', hostId: 'local', name: 'Mobile', path: f.root })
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
      await page.getByRole('button', {name:'手机设置与连接'}).tap()
      expect(await page.locator('.mobile-drawer-connection__address').innerText()).toBe(endpoint)
      await shot('drawer')
      await page.keyboard.press('Escape')
      await page.getByRole('button', {name: '返回 Focus'}).tap()
      await page.locator('.mobile-agent-row').first().waitFor()
      await shot('focus')
      await page.locator('.mobile-agent-row button').first().tap()
      const editor = page.locator('[contenteditable=true]:visible').first()
      await editor.waitFor()
      await editor.fill('回到原来的草稿')
      await page.waitForFunction(() => Object.keys(localStorage).some(k => k.startsWith('agentmux-mobile-workface-v1/') && localStorage.getItem(k)?.includes('回到原来的草稿')))
      await shot('conversation')
      await page.reload()
      await page.getByText('已核对原会话的消息。').first().waitFor()
      console.log('restored', await metrics())
      expect(await editor.innerText()).toContain('回到原来的草稿')
      await shot('restored')
      expect(errors).toEqual([])
      expect(f.authority.devices()).toHaveLength(1)
      expect(f.requests.some(row => row.frame.method === 'agent.prompt')).toBe(false)
    } catch (error) {
      await shot('failure')
      console.log((await page.locator('body').innerText()).slice(0,500), errors)
      throw error
    }
  } finally {
    for (const cleanup of close.reverse()) await cleanup()
    await rm(root, { recursive: true, force: true })
  }
})
