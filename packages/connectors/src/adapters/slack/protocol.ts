import { AgentMuxError } from '@agentmux/core'

type Fields = Record<string, unknown>

export class SlackRateLimit extends AgentMuxError {
  readonly retrySeconds: number | undefined
  readonly retryAt: number | undefined
  constructor(header: string | null) {
    super('Slack is rate-limiting this request. Retry the original operation after the platform delay.', 'SLACK_RATE_LIMITED')
    const seconds = header && /^\d+$/u.test(header) ? Number(header) : NaN
    const retryAt = Date.now() + seconds * 1000
    this.retrySeconds = Number.isSafeInteger(retryAt) ? seconds : undefined
    this.retryAt = this.retrySeconds && retryAt <= 8_640_000_000_000_000 ? retryAt : undefined
  }
}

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
