import { lstat, realpath } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import { loadMobileEncodings, loadStandaloneMobileSnapshot, mobileCandidateDirectory, readMobileBytes,
  MOBILE_ASSET_LIMITS, type MobileAsset, type MobileSnapshot } from './mobile-assets.js'
import { rpcRecord } from './rpc-data.js'

type Release = { buildId: string; digest: string }
type Site = { current: MobileSnapshot; previous?: MobileSnapshot }

function release(value: Record<string, unknown>): Release {
  const { buildId, digest } = value
  if (typeof buildId !== 'string' || !/^[0-9a-f]{64}$/u.test(buildId) ||
      typeof digest !== 'string' || !/^sha256:[0-9a-f]{64}$/u.test(digest)) throw Error('Invalid Mobile release identity')
  return { buildId, digest }
}

function encodingFor(header: string | undefined, file: MobileAsset) {
  const qualities = new Map<string, number>()
  for (const item of (header ?? '').toLowerCase().split(',')) {
    const [name, ...params] = item.trim().split(';')
    const quality = params.join(';').trim()
    qualities.set(name!.trim(), !quality ? 1 : /^q=(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/u.test(quality) ? Number(quality.slice(2)) : 0)
  }
  const quality = (name: string) => qualities.get(name) ?? qualities.get('*') ?? 0
  const br = file.br ? quality('br') : 0, gzip = file.gzip ? quality('gzip') : 0
  if (Math.max(br, gzip) > 0 && Math.max(br, gzip) >= (qualities.get('identity') ?? 0)) return br >= gzip ? 'br' : 'gzip'
  return (qualities.get('identity') ?? qualities.get('*')) === 0 ? undefined : 'bytes'
}

function reject(response: ServerResponse, status: number): void {
  response.writeHead(status, { 'Cache-Control': 'no-store' })
  response.end()
}

/** One opted-in Mobile site per active, owned Mesh listener. Only the local
 * release pointer can select files. No HTTP input participates in filesystem IO. */
export class GatewayMobileSite {
  private readonly pointer: string
  private version: string | undefined
  private failure: { version: string; retryAt: number } | undefined
  private site: Site | undefined
  private loading: Promise<void> | undefined

  constructor(private readonly directory: string, private readonly runtimeId: string, readonly domain: string) {
    this.pointer = join(directory, 'mobile-web', 'current.json')
  }

  private async stamp() {
    const info = await lstat(this.pointer, { bigint: true }).catch(error => {
      if (error.code === 'ENOENT') return undefined
      throw error
    })
    if (!info) return undefined
    if (!info.isFile()) throw Error('Invalid Mobile release pointer')
    return [info.dev, info.ino, info.ctimeNs, info.mtimeNs, info.size].join('/')
  }

  private async load(root: string, ref: Release) {
    for (const saved of [this.site?.current, this.site?.previous]) {
      if (saved?.release.digest === ref.digest && saved.release.buildId === ref.buildId) return saved
    }
    const directory = await mobileCandidateDirectory(root, 'mobile-web/releases/' + ref.buildId)
    const snapshot = await loadStandaloneMobileSnapshot(directory, ref.digest)
    if (snapshot.release.buildId !== ref.buildId) throw Error('Incorrect Mobile build')
    await loadMobileEncodings(directory, snapshot)
    return snapshot
  }

  private async candidate(): Promise<Site> {
    const root = await realpath(this.directory)
    await mobileCandidateDirectory(root, 'mobile-web')
    const bytes = await readMobileBytes(this.pointer, MOBILE_ASSET_LIMITS.manifestBytes)
    const pointer = rpcRecord(JSON.parse(bytes.toString('utf8')), ['schema', 'runtimeId', 'domain', 'buildId', 'digest', 'previous'])
    if (pointer.schema !== 'agentmux.gateway-mobile.v1' || pointer.runtimeId !== this.runtimeId || pointer.domain !== this.domain)
      throw Error('Incorrect Mobile owner')
    const current = await this.load(root, release(pointer))
    // Historical chunks are optional. A cleaned or damaged prior release must
    // not prevent a verified current page from opening after a Core restart.
    let previous: MobileSnapshot | undefined
    if (pointer.previous !== undefined) {
      try { previous = await this.load(root, release(rpcRecord(pointer.previous, ['buildId', 'digest']))) }
      catch { /* Only the unavailable historical resources return 404. */ }
    }
    return { current, ...(previous ? { previous } : {}) }
  }

  private async refresh() {
    let version = await this.stamp()
    while (version !== undefined && version !== this.version) {
      // Suppress repeated full reads during a burst against one broken release.
      // Every request still observes an atomic replacement or withdrawal.
      if (this.failure?.version === version && performance.now() < this.failure.retryAt)
        throw Error('Mobile release unavailable')
      const site = await this.candidate().catch(() => undefined)
      // A withdrawal or replacement wins even if reading the old candidate failed.
      const latest = await this.stamp()
      if (latest !== version) { version = latest; continue }
      if (!site) {
        this.failure = { version, retryAt: performance.now() + 250 }
        throw Error('Mobile release unavailable')
      }
      this.site = site
      this.version = version
    }
    this.failure = undefined
    if (version === undefined) { this.site = undefined; this.version = undefined }
  }

  async serve(request: IncomingMessage, response: ServerResponse) {
    const path = (request.url ?? '').split('?', 1)[0]!
    const entry = path === '/' || path === '/index.html'
    const manifest = path === '/mobile-release.json'
    if ((request.method !== 'GET' && request.method !== 'HEAD') ||
        (!entry && !manifest && !/^\/assets\/[\w.-]+$/u.test(path))) return reject(response, 404)
    // Concurrent module requests share one validation and the same immutable
    // response buffers. No per-request filesystem reader or compressor is held.
    this.loading ??= this.refresh().finally(() => { this.loading = undefined })
    try { await this.loading } catch {
      if (!this.site) return reject(response, 503)
    }
    if (response.destroyed) return
    if (!this.site) return reject(response, 404)
    const { current, previous } = this.site
    const key = entry ? 'index.html' : path.slice(1)
    const snapshot = manifest || entry || current.files.has(key) ? current : previous
    const file: MobileAsset | undefined = manifest ? { bytes: current.manifestBytes, type: 'application/json' } : snapshot?.files.get(key)
    if (!snapshot || !file) return reject(response, 404)
    const encoding = encodingFor(request.headers['accept-encoding'], file)
    if (!encoding) return reject(response, 406)
    const bytes = file[encoding]!
    response.writeHead(200, {
      'Content-Type': file.type, 'Content-Length': bytes.length,
      'Cache-Control': entry || manifest ? 'no-cache' : 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "frame-ancestors 'none'",
      'X-AgentMux-Mobile-Build': snapshot.release.buildId,
      Vary: 'Accept-Encoding', ...(encoding === 'bytes' ? {} : { 'Content-Encoding': encoding }),
      ...(snapshot === current && /^\/assets\/agentmux-offline-[\w-]+\.js$/u.test(path) ? { 'Service-Worker-Allowed': '/' } : {}),
    })
    response.end(request.method === 'HEAD' ? undefined : bytes)
  }
}
