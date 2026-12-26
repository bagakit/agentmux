// Standalone gateway only. This worker never sees RPC, upload, socket,
// credential or link metadata in its caches. Each install owns one release.
const build = new URL(self.location.href).searchParams.get('build')
const prefix = 'agentmux-web-v1/'
const bucket = prefix + build
const asset = /^\/assets\/[\w.-]+\.(?:js|css)$/

async function install() {
  const options = { credentials: 'omit', redirect: 'error' }
  const response = await fetch('/mobile-release.json', { ...options, cache: 'no-cache' })
  if (!response.ok) throw Error('Release unavailable')
  const manifest = await response.json()
  if (!/^[a-f0-9]{64}$/.test(build) || manifest.schema !== 'agentmux.mobile-web-release.v1' || manifest.buildId !== build) {
    throw Error('Release changed during installation')
  }
  const queue = manifest.files.filter(file => file.path === 'index.html' || asset.test('/' + file.path))
  if (!queue.some(file => file.path === 'index.html') || queue.length < 2) throw Error('Incomplete release')
  const cache = await caches.open(bucket)
  // Reuse the HTTP cache. Bound parallel downloads behind interactive work.
  async function fill() {
    while (queue.length) {
      const { path, digest } = queue.pop()
      if (!/^sha256:[a-f0-9]{64}$/.test(digest)) throw Error('Missing asset digest')
      const bytes = digest.slice(7).match(/../g).map(pair => parseInt(pair, 16))
      const integrity = 'sha256-' + btoa(String.fromCharCode(...bytes))
      await cache.add(new Request('/' + path, { ...options, integrity, cache: path === 'index.html' ? 'no-cache' : 'force-cache' }))
    }
  }
  try { await Promise.all([fill(), fill()]) }
  catch (error) { queue.length = 0; await caches.delete(bucket); throw error }
}

self.addEventListener('install', event => event.waitUntil(install()))
self.addEventListener('activate', event => event.waitUntil((async () => {
  for (const key of await caches.keys()) {
    if (key.startsWith(prefix) && key !== bucket) await caches.delete(key)
  }
  await self.clients.claim()
})()))

self.addEventListener('fetch', event => {
  const request = event.request
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin || url.search) return
  if (request.mode === 'navigate' && (url.pathname === '/' || url.pathname === '/index.html')) {
    // An explicit HTTP response, including a withdrawn entry, is authoritative.
    event.respondWith(fetch(request).catch(async error => {
      const page = await caches.match('/index.html', { cacheName: bucket })
      if (!page) throw error
      return page
    }))
  } else if (asset.test(url.pathname)) {
    event.respondWith(caches.match(request, { cacheName: bucket }).catch(() => undefined)
      .then(hit => hit ?? fetch(request)))
  }
})
