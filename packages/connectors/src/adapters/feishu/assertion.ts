import type { ClientAssertionProvider } from '@larksuiteoapi/node-sdk'
import type { ConnectionApplication } from '@agentmux/core/connections'
import { AgentMuxError, observeRead } from '@agentmux/core'

type Descriptor = Readonly<Record<string, unknown> & {
  type: string
  domain: 'open.feishu.cn' | 'open.larksuite.com'
  appId: string
}>

/** Supplied by the hosting connector. Validate its own selector fields and authorize the exact app before signing. */
export interface FeishuAssertionSource {
  readonly format: string
  retrieveToken(descriptor: Descriptor, audience: string, signal: AbortSignal): Promise<string>
}

const unavailable = () => new AgentMuxError('Check the original connector, credential format and application grant.', 'FEISHU_ASSERTION_UNAVAILABLE')

// A stored identity descriptor must never be submitted as an App Secret, even if its connector is absent.
export const isIdentityDescriptor = (credential: string) => credential.trimStart().startsWith('{')

export function assertionDescriptor(credential: string, source: FeishuAssertionSource): Descriptor {
  let row: Partial<Descriptor>
  try { row = JSON.parse(credential) } catch { throw unavailable() }
  if (!row || typeof row.type !== 'string' || row.type !== source.format ||
      row.domain !== 'open.feishu.cn' && row.domain !== 'open.larksuite.com' ||
      typeof row.appId !== 'string' || !/^cli_[A-Za-z0-9._:-]+$/u.test(row.appId)) throw unavailable()
  return Object.freeze(row) as Descriptor
}

/** Share only in-flight work for this SDK client and audience. The SDK owns the access token cache. */
function provider(source: FeishuAssertionSource, descriptor: Descriptor, audience: string, currentSignal: () => AbortSignal | undefined): ClientAssertionProvider {
  let pending: { result: Promise<string>; cancel: AbortController; readers: number } | undefined
  return { async retrieveToken(aud) {
    const signal = currentSignal()
    if (aud !== audience || signal?.aborted) throw unavailable()
    if (!pending) {
      const cancel = new AbortController()
      // Same exchange budget as SDK endpoint discovery. The connector owns cancellation of its signing operation.
      const lifetime = AbortSignal.any([cancel.signal, AbortSignal.timeout(15_000)])
      const result = observeRead(source.retrieveToken(descriptor, aud, lifetime), lifetime)
      pending = { result, cancel, readers: 0 }
      const release = () => { if (pending?.result === result) pending = undefined }
      void result.then(release, release)
    }
    const task = pending
    task.readers++
    try {
      const value = await observeRead(task.result, signal)
      if (typeof value !== 'string' || !value || /\s/u.test(value)) throw unavailable()
      return { value }
    } catch { throw unavailable() }
    finally {
      if (--task.readers === 0 && pending === task) { pending = undefined; task.cancel.abort() }
    }
  } }
}

export function feishuAuth(application: ConnectionApplication, credential: string, channel: 'oauth' | 'ws',
  source: FeishuAssertionSource | undefined, signal: () => AbortSignal | undefined) {
  if (!isIdentityDescriptor(credential)) return { params: { appSecret: credential } }
  if (!source) throw unavailable()
  const descriptor = assertionDescriptor(credential, source)
  if (descriptor.appId !== application.appId || descriptor.domain !== application.domain || application.issuer !== undefined) throw unavailable()
  const accounts = descriptor.domain === 'open.feishu.cn' ? 'accounts.feishu.cn' : 'accounts.larksuite.com'
  const audience = channel === 'oauth' ? accounts : descriptor.domain
  const endpoint = 'https://' + audience + (channel === 'oauth' ? '/oauth/v3/token' : '/callback/ws/endpoint')
  return { params: { clientAssertionProvider: provider(source, descriptor, audience, signal) }, endpoint }
}
