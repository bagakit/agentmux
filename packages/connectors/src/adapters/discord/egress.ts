import { Agent as HttpAgent, type ClientRequestArgs } from 'node:http'
import { Agent as HttpsAgent } from 'node:https'
import { HttpsProxyAgent } from 'https-proxy-agent'
import { Agent as DirectDispatcher, Pool, ProxyAgent, type Dispatcher } from 'undici'
import type { DiscordHttpOptions } from './client.js'

/** Resolves only the original Host policy. The URL is the SDK's actual destination. */
export type ResolveConnectionProxy = (target: URL) => string | null

const proxyUnavailable = () => Object.assign(new Error('The selected Host proxy is unavailable.'), { code: 'CONNECTION_PROXY_UNAVAILABLE' })
const proxyUnsupported = () => Object.assign(new Error('The selected Host proxy type is unsupported.'), { code: 'CONNECTION_PROXY_UNSUPPORTED' })
const proxyRejected = () => Object.assign(new Error('The selected Host proxy rejected the tunnel.'), { code: 'CONNECTION_PROXY_REJECTED' })
const sanitizeProxyFailure = (error: unknown) => error instanceof Error && 'code' in error && error.code === 'CONNECTION_PROXY_UNSUPPORTED'
  ? proxyUnsupported() : proxyUnavailable()

function proxyAuthorization(proxy: URL): string | undefined {
  if (!proxy.username && !proxy.password) return undefined
  const pair = `${decodeURIComponent(proxy.username)}:${decodeURIComponent(proxy.password)}`
  proxy.username = ''
  proxy.password = ''
  return 'Basic ' + Buffer.from(pair).toString('base64')
}

// A CONNECT rejection is a proxy response. Preserve it before the dispatcher discards the status.
const classifyConnect: Dispatcher.DispatcherComposeInterceptor = dispatch => (options, handler) => dispatch(options, {
  onConnect(...args) { handler.onConnect?.(...args) },
  onError(error) { handler.onError?.(error) },
  onUpgrade(code, headers, socket) {
    if (code === 200) handler.onUpgrade?.(code, headers, socket)
    else { socket.destroy(); handler.onError?.(proxyRejected()) }
  },
})

export class DiscordEgress {
  private readonly direct = new DirectDispatcher()
  private proxy?: { url: string; dispatcher: ProxyAgent }
  constructor(private readonly resolve: ResolveConnectionProxy) {}

  private proxyUrl(target: string): URL | null {
    try {
      const address = this.resolve(new URL(target))
      if (address === null) return null
      const proxy = new URL(address)
      if (!['http:', 'https:'].includes(proxy.protocol)) throw proxyUnsupported()
      if (!proxy.hostname || proxy.pathname !== '/' || proxy.search || proxy.hash) throw proxyUnavailable()
      return proxy
    } catch (error) { throw sanitizeProxyFailure(error) }
  }

  request(request: DiscordHttpOptions['makeRequest']): DiscordHttpOptions['makeRequest'] {
    return (url, init) => {
      const proxy = this.proxyUrl(url)
      if (proxy && this.proxy?.url !== proxy.href) {
        const previous = this.proxy
        const url = proxy.href, token = proxyAuthorization(proxy)
        this.proxy = { url, dispatcher: new ProxyAgent({ uri: proxy.href, ...(token ? { token } : {}),
          clientFactory: (origin, options) => new Pool(origin, options).compose(classifyConnect) }) }
        void previous?.dispatcher.close().catch(() => {})
      }
      return request(url, { ...init, dispatcher: proxy ? this.proxy!.dispatcher : this.direct })
    }
  }

  gatewayAgent(target: string): HttpAgent {
    const Agent = target.startsWith('wss:') ? HttpsAgent : HttpAgent
    try {
      const proxy = this.proxyUrl(target)
      if (!proxy) return new Agent()
      const authorization = proxyAuthorization(proxy)
      const agent = new HttpsProxyAgent(proxy, {
        // The proxy origin is safe to log. Only the CONNECT request reads this header.
        headers: () => authorization ? { 'Proxy-Authorization': authorization } : {},
      })
      agent.on('proxyConnect', (response, request) => {
        if (response.statusCode !== 200) request.destroy(proxyRejected())
      })
      return agent
    } catch (error) {
      const failure = sanitizeProxyFailure(error)
      // The SDK observes a socket error through its existing lifecycle, including on resume.
      return new class extends Agent {
        override createConnection(_options: ClientRequestArgs, callback?: Parameters<HttpAgent['createConnection']>[1]) {
          // Node's Agent error branch does not consume a stream.
          queueMicrotask(() => callback?.(failure, undefined!))
          return undefined
        }
      }()
    }
  }

  close(): void {
    void this.direct.close().catch(() => {})
    void this.proxy?.dispatcher.close().catch(() => {})
  }
}
