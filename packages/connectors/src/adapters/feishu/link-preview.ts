import type { LinkPreviewAdapter } from '../../link-preview-adapter.js'
import { feishuDocumentLink } from './document-link.js'

const DRIVE = 'drive:drive.metadata:readonly'
const WIKI = 'wiki:node:read'
const accounts = (domain: string) => domain === 'open.feishu.cn' ? 'https://accounts.feishu.cn'
  : domain === 'open.larksuite.com' ? 'https://accounts.larksuite.com' : null

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}
function text(value: unknown, length: number): string | null {
  return typeof value === 'string' && value.trim() && value.length <= length && !/[\u0000-\u001f\u007f]/u.test(value) ? value : null
}
function duration(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 2_147_483 ? value * 1000 : 0
}

// These endpoints return bounded JSON projections. A redirected or incomplete response proves no title or grant.
async function request(fetcher: typeof fetch, url: string, init: RequestInit, signal: AbortSignal) {
  try {
    const response = await fetcher(url, { ...init, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]) })
    const reader = response.body?.getReader()
    if (!reader) return { ok: false, data: {} }
    const decoder = new TextDecoder(), limit = 64 * 1024
    let count = 0, body = ''
    try {
      for (;;) {
        const part = await reader.read()
        if (part.done) break
        if ((count += part.value.byteLength) > limit) return { ok: false, data: {} }
        body += decoder.decode(part.value, { stream: true })
      }
      return { ok: response.ok, data: object(JSON.parse(body + decoder.decode())) }
    } finally { void reader.cancel().catch(() => {}) }
  } catch { return { ok: false, data: {} } }
}
const form = (fields: Record<string, string>, headers?: HeadersInit): RequestInit =>
  ({ method: 'POST', body: new URLSearchParams(fields), ...(headers ? { headers } : {}) })
const bearer = (token: string) => ({ Authorization: `Bearer ${token}` })
const authorizationUnavailable = { issue: 'authorization-unavailable' } as const
const titleUnavailable = { issue: 'title-unavailable' } as const

/** Only the connector interprets the official device flow and document metadata. */
export function createFeishuLinkPreview(fetcher: typeof fetch = fetch): LinkPreviewAdapter {
  return {
    target: feishuDocumentLink,
    async authorize(config, credential, signal) {
      const origin = accounts(config.application.domain)
      if (!origin || config.application.issuer !== undefined) return { issue: 'application-unavailable' }
      const app = config.application.appId
      const { data, ok } = await request(fetcher, origin + '/oauth/v1/device_authorization',
        form({ client_id: app, scope: `${WIKI} ${DRIVE}` }, { Authorization: 'Basic ' + Buffer.from(app + ':' + credential).toString('base64') }), signal)
      const verificationUrl = text(data.verification_uri_complete ?? data.verification_uri, 8192)
      const verification = verificationUrl && URL.parse(verificationUrl)
      const deviceCode = text(data.device_code, 4096), userCode = text(data.user_code, 32)
      const expires = duration(data.expires_in)
      if (!ok || data.error || !deviceCode || !userCode || !expires || !verification || verification.origin !== origin ||
        verification.username || verification.password || verification.pathname !== '/oauth/v1/device/verify')
        return data.error === 'invalid_scope' ? { issue: 'scope-missing' } : authorizationUnavailable
      return { deviceCode, userCode, verificationUrl, expiresAt: Date.now() + expires, interval: duration(data.interval) || 5000 }
    },
    async confirm(config, credential, deviceCode, signal) {
      const origin = accounts(config.application.domain)
      if (!origin) return { issue: 'application-unavailable' }
      const { data, ok } = await request(fetcher, origin + '/oauth/v3/token', form({
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: deviceCode,
        client_id: config.application.appId, client_secret: credential
      }), signal)
      if (data.error === 'authorization_pending' || data.error === 'slow_down')
        return { pending: true, ...(data.error === 'slow_down' ? { slowDown: true } : {}) }
      if (data.error === 'expired_token') return { issue: 'authorization-expired' }
      if (data.error === 'invalid_scope') return { issue: 'scope-missing' }
      const token = text(data.access_token, 8192), expires = duration(data.expires_in)
      if (!ok || data.error || !token || !expires || !/^bearer$/iu.test(String(data.token_type))) return authorizationUnavailable
      const scopes = typeof data.scope === 'string' ? data.scope.split(/\s+/u) : []
      if (!scopes.includes(WIKI) && !scopes.includes(DRIVE)) return { issue: 'scope-missing' }
      const expiresAt = Date.now() + expires
      const user = await request(fetcher, `https://${config.application.domain}/open-apis/authen/v1/user_info`, { headers: bearer(token) }, signal)
      const info = object(user.data.data), tenant = text(info.tenant_key, 256)
      const account = text(info.name, 256) ?? text(info.open_id, 256)
      if (!user.ok || user.data.code !== 0 || !text(info.open_id, 256) || !tenant || !account) return authorizationUnavailable
      return { token, scopes, expiresAt, account, tenant }
    },
    async title(config, grant, target, signal) {
      const wiki = target.type === 'wiki'
      if (!grant.scopes.includes(wiki ? WIKI : DRIVE)) return { issue: 'scope-missing' }
      const origin = `https://${config.application.domain}`
      const headers = bearer(grant.token)
      const native = wiki ? await request(fetcher, origin + '/open-apis/wiki/v2/spaces/get_node?' +
        new URLSearchParams({ token: target.token, obj_type: 'wiki' }), { headers }, signal)
        : await request(fetcher, origin + '/open-apis/drive/v1/metas/batch_query', {
          method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ request_docs: [{ doc_token: target.token, doc_type: 'docx' }] })
        }, signal)
      if (native.data.code === 99991677) return { issue: 'authorization-expired' }
      if (!native.ok || native.data.code !== 0) return titleUnavailable
      const data = object(native.data.data)
      const matches = wiki ? [object(data.node)].filter(node => node.node_token === target.token)
        : (Array.isArray(data.metas) ? data.metas : []).map(object).filter(meta => meta.doc_token === target.token && meta.doc_type === 'docx')
      const original = matches.length === 1 ? text(matches[0]!.title, 1024) : null
      return original ? { title: original } : titleUnavailable
    }
  }
}
