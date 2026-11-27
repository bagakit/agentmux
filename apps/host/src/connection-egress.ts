import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const proxyKeys = ['https_proxy', 'HTTPS_PROXY', 'all_proxy', 'ALL_PROXY']
const utf8 = 0x08000100
const signed32 = 3

/** The original service environment overrides system policy when it declares a proxy. */
export function connectionProxy(target: URL): string | null {
  const address = new URL(target)
  if (address.protocol === 'wss:') address.protocol = 'https:'
  if (address.protocol === 'ws:') address.protocol = 'http:'
  if (proxyKeys.some(key => process.env[key])) {
    const { getProxyForUrl } = require('proxy-from-env') as { getProxyForUrl(url: URL): string }
    return getProxyForUrl(address) || null
  }
  return process.platform === 'darwin' ? (macosProxy ??= bindMacosProxy())(address) : null
}

let macosProxy: ((target: URL) => string | null) | undefined

/** CFNetwork decides whether this URL matches the user's system bypass rules. */
function bindMacosProxy() {
  const koffi = require('koffi') as typeof import('koffi')
  const cf = koffi.load('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
  const network = koffi.load('/System/Library/Frameworks/CFNetwork.framework/CFNetwork')
  const makeString = cf.func('void *CFStringCreateWithCString(void *allocator, str value, uint32_t encoding)')
  const makeUrl = cf.func('void *CFURLCreateWithString(void *allocator, void *string, void *base)')
  const first = cf.func('void *CFArrayGetValueAtIndex(void *array, int64_t index)')
  const count = cf.func('int64_t CFArrayGetCount(void *array)')
  const get = cf.func('void *CFDictionaryGetValue(void *dictionary, void *key)')
  const getString = cf.func('bool CFStringGetCString(void *string, uint8_t *buffer, int64_t length, uint32_t encoding)')
  const getNumber = cf.func('bool CFNumberGetValue(void *number, int64_t type, _Out_ int32_t *value)')
  const release = cf.func('void CFRelease(void *object)')
  const settingsForSystem = network.func('void *CFNetworkCopySystemProxySettings()')
  const proxiesForUrl = network.func('void *CFNetworkCopyProxiesForURL(void *url, void *settings)')
  const key = (name: string) => koffi.decode(network.symbol(name, 'void *'), 'void *')
  const typeKey = key('kCFProxyTypeKey'), hostKey = key('kCFProxyHostNameKey'), portKey = key('kCFProxyPortNumberKey')
  const string = (value: unknown) => {
    const bytes = Buffer.alloc(1024)
    if (!value || !getString(value, bytes, bytes.length, utf8)) throw new Error('The system proxy value is unavailable.')
    return bytes.toString('utf8', 0, bytes.indexOf(0))
  }
  return (target: URL): string | null => {
    let urlText: unknown, url: unknown, settings: unknown, proxies: unknown
    try {
      urlText = makeString(null, target.href, utf8)
      url = urlText && makeUrl(null, urlText, null)
      settings = settingsForSystem()
      proxies = url && settings && proxiesForUrl(url, settings)
      if (!proxies || count(proxies) < 1) throw new Error('The system proxy route is unavailable.')
      const selected = first(proxies, 0)
      const type = string(get(selected, typeKey))
      if (type === 'kCFProxyTypeNone') return null
      if (type !== 'kCFProxyTypeHTTP' && type !== 'kCFProxyTypeHTTPS') {
        throw Object.assign(new Error('The selected system proxy type is unsupported.'), { code: 'CONNECTION_PROXY_UNSUPPORTED' })
      }
      const host = string(get(selected, hostKey))
      const port = [0]
      const nativePort = get(selected, portKey)
      if (!nativePort || !getNumber(nativePort, signed32, port) || port[0]! < 1 || port[0]! > 65535) throw new Error('The system proxy port is unavailable.')
      // Both macOS Manual Web Proxy entries describe a CONNECT server. The target still uses TLS.
      return `http://${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}:${port[0]}`
    } finally {
      for (const value of [proxies, settings, url, urlText]) if (value) release(value)
    }
  }
}
