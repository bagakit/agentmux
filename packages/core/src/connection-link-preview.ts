import { AgentMuxError } from './errors.js'

export const LINK_PREVIEW_METHOD = 'connection.link-preview' as const
export type LinkPreviewInput =
  | { action: 'status' }
  | { action: 'authorize'; connectionId: string; expectedRevision: number; authorizationId: string }
  | { action: 'confirm' | 'disable'; authorizationId: string }
  | { action: 'read'; authorizationId: string; url: string }

export type LinkPreviewIssue = 'application-unavailable' | 'authorization-unavailable' | 'authorization-changed' |
  'authorization-expired' | 'scope-missing' | 'disabled' | 'unsupported' | 'title-unavailable'
export type LinkPreviewStatus =
  | { state: 'off'; issue?: LinkPreviewIssue }
  | { state: 'starting'; authorizationId: string }
  | { state: 'pending'; authorizationId: string; verificationUrl: string; userCode: string; expiresAt: number; checkAfter: number }
  | { state: 'enabled'; authorizationId: string; account: string; tenant: string; domain: string; expiresAt: number }
export type LinkPreviewResult = LinkPreviewStatus |
  { state: 'title'; authorizationId: string; url: string; title: string } |
  { state: 'unavailable'; authorizationId: string; url: string; issue: LinkPreviewIssue }

export type LinkPreviewContext = { userId: string; assertCurrent(): void | Promise<void> }
export type LinkPreviewPort = (input: LinkPreviewInput, context: LinkPreviewContext) => Promise<LinkPreviewResult>

const issues = new Set<LinkPreviewIssue>(['application-unavailable', 'authorization-unavailable', 'authorization-changed',
  'authorization-expired', 'scope-missing', 'disabled', 'unsupported', 'title-unavailable'])
const fail = (): never => { throw new AgentMuxError('Invalid document title preview data.', 'INVALID_CONNECTION_DATA') }
function row(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return fail()
  return value as Record<string, unknown>
}
function fields(value: Record<string, unknown>, keys: readonly string[]): void {
  if (Object.keys(value).some(key => !keys.includes(key))) fail()
}
function text(value: unknown, max = 1024): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/u.test(value)) return fail()
  return value
}
function id(value: unknown): string {
  const result = text(value, 128)
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u.test(result)) return fail()
  return result
}
function positive(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return fail()
  return value
}
function https(value: unknown): string {
  const original = text(value, 8192)
  const url = URL.parse(original)
  if (!url || url.protocol !== 'https:' || url.username || url.password) return fail()
  return original
}
function issue(value: unknown): LinkPreviewIssue {
  if (!issues.has(value as LinkPreviewIssue)) return fail()
  return value as LinkPreviewIssue
}

export function parseLinkPreviewInput(value: unknown): LinkPreviewInput {
  const input = row(value)
  const { action } = input
  if (action === 'status') { fields(input, ['action']); return { action } }
  if (action === 'authorize') {
    fields(input, ['action', 'connectionId', 'expectedRevision', 'authorizationId'])
    return { action, connectionId: id(input.connectionId), expectedRevision: positive(input.expectedRevision), authorizationId: id(input.authorizationId) }
  }
  if (action === 'disable' || action === 'confirm') {
    fields(input, ['action', 'authorizationId'])
    return { action, authorizationId: id(input.authorizationId) }
  }
  if (action !== 'read') return fail()
  fields(input, ['action', 'authorizationId', 'url'])
  return { action, authorizationId: id(input.authorizationId), url: https(input.url) }
}

export function parseLinkPreviewResult(value: unknown, input: LinkPreviewInput): LinkPreviewResult {
  const result = row(value)
  const { state } = result
  if (input.action === 'read') {
    if (result.authorizationId !== input.authorizationId || result.url !== input.url) return fail()
    const original = { authorizationId: input.authorizationId, url: input.url }
    if (state === 'title') { fields(result, ['state', 'authorizationId', 'url', 'title']); return { ...original, state, title: text(result.title) } }
    if (state !== 'unavailable') return fail()
    fields(result, ['state', 'authorizationId', 'url', 'issue'])
    return { ...original, state, issue: issue(result.issue) }
  }
  if (state === 'off') {
    fields(result, ['state', 'issue'])
    return result.issue === undefined ? { state } : { state, issue: issue(result.issue) }
  }
  const authorizationId = id(result.authorizationId)
  if ((input.action === 'authorize' || input.action === 'confirm') && input.authorizationId !== authorizationId)
    return fail()
  if (state === 'starting') { fields(result, ['state', 'authorizationId']); return { state, authorizationId } }
  if (state === 'pending') {
    fields(result, ['state', 'authorizationId', 'verificationUrl', 'userCode', 'expiresAt', 'checkAfter'])
    return { state, authorizationId, verificationUrl: https(result.verificationUrl), userCode: text(result.userCode, 32),
      expiresAt: positive(result.expiresAt), checkAfter: positive(result.checkAfter) }
  }
  if (state !== 'enabled') return fail()
  fields(result, ['state', 'authorizationId', 'account', 'tenant', 'domain', 'expiresAt'])
  return { state, authorizationId, account: text(result.account, 256), tenant: text(result.tenant, 256), domain: text(result.domain, 128),
    expiresAt: positive(result.expiresAt) }
}
