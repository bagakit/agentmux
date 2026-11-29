import { readConnectionApiResponse } from '../../connection-api-response.js'
import { AgentMuxError } from '@agentmux/core'
import type { ConnectionConfig } from '@agentmux/core/connections'

export type SlackIdentity = { team: string; app: string; bot: string; user: string; name: string | null }
type Scope = Pick<ConnectionConfig, 'connectionId' | 'application'>
type Method = 'auth.test' | 'bots.info' | 'conversations.info' | 'conversations.members' | 'users.conversations' |
  'apps.connections.open' | 'chat.postMessage' | 'chat.update' | 'chat.delete'
type Fields = Record<string, unknown>

export class SlackRateLimit extends AgentMuxError {
  readonly retrySeconds: number | undefined
  constructor(header: string | null) {
    super('Slack is rate-limiting this request. Retry the original operation after the platform delay.', 'SLACK_RATE_LIMITED')
    const seconds = header && /^\d+$/u.test(header) ? Number(header) : NaN
    this.retrySeconds = Number.isSafeInteger(Date.now() + seconds * 1000) ? seconds : undefined
  }
}
const credentialErrors = new Set(['invalid_auth', 'not_authed', 'token_revoked', 'token_expired', 'account_inactive'])
export const credentialRejected = (error: unknown) => error instanceof AgentMuxError &&
  (error.code === 'CONNECTION_CREDENTIAL_REJECTED' || error.code === 'SLACK_APPLICATION_MISMATCH')

export function slackFailure(code = 'SLACK_RESPONSE_UNCONFIRMED'): never {
  throw new AgentMuxError('Slack could not confirm the original request. Check the workspace, application and token permissions. Existing conversations are retained.', code)
}
export function object(value: unknown): Fields {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return slackFailure()
  return value as Fields
}
export function slackId(value: unknown, kind: RegExp): string {
  return typeof value === 'string' && kind.test(value) ? value : slackFailure('SLACK_IDENTITY_INVALID')
}
export const channelId = (value: unknown) => slackId(value, /^[CG][A-Z0-9]+$/u)
export const userId = (value: unknown) => slackId(value, /^[UW][A-Z0-9]+$/u)
export const messageTs = (value: unknown) => slackId(value, /^[0-9]+\.[0-9]+$/u)
export const application = (identity: SlackIdentity) => ({ domain: 'slack.com', appId: [identity.team, identity.app, identity.bot].join(':') })

/** The two credentials never enter a URL, a receipt, or the stored application identity. */
export class SlackClient {
  private readonly identities = new Map<string, { credential: string; identity: SlackIdentity }>()
  constructor(private readonly request: typeof fetch = globalThis.fetch) {}
  release(id: string) { this.identities.delete(id) }
  close() { this.identities.clear() }
  async call(credential: string, method: Method, params: Record<string, string> | string, signal?: AbortSignal) {
    const tokens = credential.trim().split(/\s+/u)
    if (tokens.length !== 2 || !/^xoxb-[\w-]+$/u.test(tokens[0]!) || !/^xapp-[\w-]+$/u.test(tokens[1]!)) slackFailure('CONNECTION_CREDENTIAL_REJECTED')
    const json = typeof params === 'string'
    const post = json || method === 'auth.test' || method === 'apps.connections.open'
    const token = method === 'apps.connections.open' ? tokens[1]! : tokens[0]!
    const url = new URL('https://slack.com/api/' + method)
    if (!post) url.search = new URLSearchParams(params).toString()
    const deadline = AbortSignal.timeout(15_000)
    try {
      const response = await this.request(url, { method: post ? 'POST' : 'GET', redirect: 'error',
        headers: { Authorization: 'Bearer ' + token, ...(json ? { 'Content-Type': 'application/json; charset=utf-8' } : {}) },
        ...(json ? { body: params } : {}), signal: signal ? AbortSignal.any([signal, deadline]) : deadline })
      if (response.status === 429 || response.status === 401) {
        try { await response.body?.cancel() } catch { /* The status is already authoritative. */ }
        if (response.status === 429) throw new SlackRateLimit(response.headers.get('retry-after'))
        slackFailure('CONNECTION_CREDENTIAL_REJECTED')
      }
      const parsed = await readConnectionApiResponse({ body: response.body, contentType: response.headers.get('content-type'),
        contentLength: response.headers.get('content-length'), cancel: () => response.body?.cancel() })
      if (parsed.format !== 'json') slackFailure()
      const data = object(parsed.value)
      if (response.status === 200 && data.ok === false && typeof data.error === 'string' && credentialErrors.has(data.error)) {
        slackFailure('CONNECTION_CREDENTIAL_REJECTED')
      }
      return { status: response.status, data }
    } catch (error) {
      if (error instanceof SlackRateLimit || credentialRejected(error)) throw error
      return slackFailure()
    }
  }
  async read(credential: string, method: Exclude<Method, `chat.${string}`>, params: Record<string, string>, signal?: AbortSignal) {
    const { status, data } = await this.call(credential, method, params, signal)
    if (status !== 200 || data.ok !== true) slackFailure()
    return data
  }
  async identify(credential: string, signal?: AbortSignal): Promise<SlackIdentity> {
    const auth = await this.read(credential, 'auth.test', {}, signal)
    const team = slackId(auth.team_id, /^T[A-Z0-9]+$/u), user = userId(auth.user_id), bot = slackId(auth.bot_id, /^B[A-Z0-9]+$/u)
    const details = object((await this.read(credential, 'bots.info', { bot }, signal)).bot)
    if (details.id !== bot || details.user_id !== user || details.deleted === true) slackFailure('SLACK_APPLICATION_MISMATCH')
    return { team, user, bot, app: slackId(details.app_id, /^A[A-Z0-9]+$/u),
      name: typeof auth.team === 'string' && typeof details.name === 'string' ? auth.team + ' · ' + details.name : null }
  }
  async identity(scope: Scope, credential: string, signal?: AbortSignal, refresh = false) {
    const known = this.identities.get(scope.connectionId)
    try {
      const identity = !refresh && known?.credential === credential ? known.identity : await this.identify(credential, signal)
      if (scope.application.domain !== 'slack.com' || scope.application.issuer !== undefined ||
        scope.application.appId !== application(identity).appId) slackFailure('SLACK_APPLICATION_MISMATCH')
      this.identities.set(scope.connectionId, { identity, credential })
      return identity
    } catch (error) {
      if (known?.credential === credential && this.identities.get(scope.connectionId) === known && credentialRejected(error)) this.release(scope.connectionId)
      throw error
    }
  }
}
