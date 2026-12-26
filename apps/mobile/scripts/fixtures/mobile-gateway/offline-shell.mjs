// Run against a delivered standalone directory. Exercise the worker and actual
// module graph with an isolated browser, no pairing and no external requests.
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE_PATH || 'playwright-core')
const web = process.argv[2]
const release = JSON.parse(await readFile(join(web, 'mobile-release.json'), 'utf8'))
const worker = await readFile(new URL('../../../src/mobile-web/agentmux-offline.js', import.meta.url))
const available = new Set(release.files.map(file => file.path))
let withdrawn = false
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname.slice(1) || 'index.html'
  res.setHeader('cache-control', 'no-store')
  if (path === 'probe') return res.end('probe')
  if (path === 'assets/agentmux-offline-test.js') {
    res.setHeader('service-worker-allowed', '/')
    res.setHeader('content-type', 'text/javascript')
    return res.end(worker)
  }
  if (withdrawn && path === 'index.html') return res.writeHead(410, { 'content-type': 'text/html' }).end('<p>withdrawn</p>')
  if (path === 'mobile-release.json') return res.end(JSON.stringify(release))
  if (!available.has(path)) return res.writeHead(404).end()
  res.setHeader('content-type', path.endsWith('.js') ? 'text/javascript' : path.endsWith('.css') ? 'text/css' : path === 'index.html' ? 'text/html' : 'image/png')
  res.end(await readFile(join(web, path)))
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const origin = 'http://127.0.0.1:' + server.address().port
let browser
try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_BIN, args: ['--disable-background-networking'] })
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true })
  const control = await context.newPage()
  await control.goto(origin + '/probe')
  await control.evaluate(async build => {
    const registration = await navigator.serviceWorker.register('/assets/agentmux-offline-test.js?build=' + build, { scope: '/' })
    const pending = registration.installing
    if (pending) await new Promise((resolve, reject) => pending.addEventListener('statechange', () => {
      if (pending.state === 'redundant') reject(Error('Offline installation failed'))
      if (pending.state === 'activated') resolve()
    }))
  }, release.buildId)
  const cached = await control.evaluate(async () => {
    const [key] = await caches.keys()
    return (await (await caches.open(key)).keys()).map(request => new URL(request.url).pathname)
  })
  assert.deepEqual(cached.sort(), [...available].filter(path => path === 'index.html' || /\.(js|css)$/.test(path)).map(path => '/' + path).sort())
  await context.setOffline(true)
  const page = await context.newPage()
  const offline = await page.goto(origin + '/')
  assert.ok(offline.fromServiceWorker())
  await page.locator('[data-connect-state="unpaired"]').waitFor({ timeout: 8000 })
  assert.equal(await page.locator('meta[name="agentmux-mobile-build"]').getAttribute('content'), release.buildId)
  assert.equal(await page.evaluate(() => fetch('/mobile-release.json').then(() => true, () => false)), false)
  await context.setOffline(false)
  withdrawn = true
  assert.equal((await page.reload()).status(), 410)
  console.log('offline shell ok', release.buildId.slice(0, 12), cached.length, 'entries, network withdrawal honored')
} finally {
  await browser?.close()
  server.close()
}
