import { Agent as HttpAgent, type ClientRequestArgs } from 'node:http'
import { Agent as HttpsAgent } from 'node:https'
import createProxyAgent from 'https-proxy-agent'
import { Agent as DirectDispatcher, ProxyAgent } from 'undici'
import type { DiscordHttpOptions } from './client.js'

/** Resolves only the original Host policy. The URL is the SDK's actual destination. */
export type ResolveConnectionProxy = (target: URL) => string | null

const proxyUnavailable = () => Object.assign(new Error('The selected Host proxy is unavailable.'), { code: 'CONNECTION_PROXY_UNAVAILABLE' })

export class DiscordEgress {
  private readonly direct = new DirectDispatcher()
  private proxy?: { url: string; dispatcher: ProxyAgent }
  constructor(private readonly resolve: ResolveConnectionProxy) {}

  private proxyUrl(target: string): string | null {
    try {
      const address = this.resolve(new URL(target))
      if (address === null) return null
      const proxy = new URL(address)
      if (!['http:', 'https:'].includes(proxy.protocol) || !proxy.hostname || proxy.pathname !== '/' || proxy.search || proxy.hash) throw proxyUnavailable()
      return proxy.href
    } catch { throw proxyUnavailable() }
  }

  request(request: DiscordHttpOptions['makeRequest']): DiscordHttpOptions['makeRequest'] {
    return (url, init) => {
      const proxy = this.proxyUrl(url)
      if (proxy && this.proxy?.url !== proxy) {
        const previous = this.proxy
        this.proxy = { url: proxy, dispatcher: new ProxyAgent(proxy) }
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
      // The CONNECT adapter implements Node's Agent protocol via agent-base.
      // Its older declarations describe that implementation instead of Node's class.
      return createProxyAgent(proxy) as unknown as HttpAgent
    } catch {
      // The SDK observes a socket error through its existing lifecycle, including on resume.
      return new class extends Agent {
        override createConnection(_options: ClientRequestArgs, callback?: Parameters<HttpAgent['createConnection']>[1]) {
          // Node's Agent error branch does not consume a stream.
          queueMicrotask(() => callback?.(proxyUnavailable(), undefined!))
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
