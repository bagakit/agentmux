import { isDesktopSurface, type AgentMuxDesktopSurface } from './desktop-focus-control.js'
import { AgentMuxError } from './errors.js'
import { rpcRecord } from './rpc-data.js'

export const APP_PAGE_ACTIONS = ['focus', 'scroll', 'capture'] as const
export type AppPageAction = typeof APP_PAGE_ACTIONS[number]
export type HumanContextPageDefaults = Partial<Record<AppPageAction, boolean>>
export const HUMAN_CONTEXT_PAGE_KEY = 'humanContext.agentPage'
export function isPageDefaultWrite(method: string, key: unknown) {
  return method === 'settings.set' && typeof key === 'string' && (key.startsWith(HUMAN_CONTEXT_PAGE_KEY + '.') || key === 'browser.agentAutomation' || key === 'browser.agentScreenshots')
}
export type AppPageGrantRequest = {
  operationId: string; agentSessionId: string; runId: string
  windowId: string; documentGeneration: string; surface: AgentMuxDesktopSurface
  allow: AppPageAction[]; ttlMs?: number
}
export type AppPageGrant = Required<AppPageGrantRequest> & {
  grantId: string; runtimeId: string; grantedAt: number; expiresAt: number
}
export type AppPermissionParamsMap = {
  'app.permission.grant': AppPageGrantRequest
  'app.permission.ls': Record<string, never>
  'app.permission.revoke': { grantId: string }
}
export type AppPermissionResultMap = {
  'app.permission.grant': { grant: AppPageGrant }
  'app.permission.ls': { grants: AppPageGrant[] }
  'app.permission.revoke': { grantId: string; revoked: boolean }
}
export type AppPermissionMethod = keyof AppPermissionParamsMap
export const APP_PERMISSION_METHODS = { 'app.permission.grant': 'long', 'app.permission.ls': 'short', 'app.permission.revoke': 'short' } as const
export function isAppPermissionMethod(method: unknown): method is AppPermissionMethod {
  return typeof method === 'string' && Object.hasOwn(APP_PERMISSION_METHODS, method)
}

/** Existing ordinary navigation and capture need no new authority. A grant never covers a Settings overlay. */
export function requiresAppPagePermission(surface: unknown): surface is AgentMuxDesktopSurface {
  return surface === 'human-context'
}

/** A saved reading position belongs to the same page as its generic surface. */
export function appFocusPage(target: unknown) {
  if (!target || typeof target !== 'object') return undefined
  if ('kind' in target && target.kind === 'human-chat') return 'human-context'
  return 'surface' in target ? target.surface : undefined
}

const grantFields = ['operationId', 'agentSessionId', 'runId', 'windowId', 'documentGeneration', 'surface', 'allow', 'ttlMs']
const protocol = 'CONTROL_PROTOCOL_ERROR'
function invalid(code: string): never {
  throw new AgentMuxError('Check the exact page, window document, Session, Run and allowed actions. No other workface was changed.', code)
}
function exact(value: unknown, code: string): string {
  if (typeof value !== 'string' || !value || value.trim() !== value || value === 'self' || value.length > 512 ||
      /[\u0000-\u001f\u007f]/u.test(value)) invalid(code)
  return value
}
function grantRequest(p: Record<string, unknown>, code: string): Required<AppPageGrantRequest> {
  const allow = p.allow
  if (!isDesktopSurface(p.surface) || !Array.isArray(allow) || allow.length < 1 || allow.length > 3 ||
      new Set(allow).size !== allow.length) invalid(code)
  for (const action of allow) if (action !== 'focus' && action !== 'capture' && action !== 'scroll') invalid(code)
  // The limit scopes only delegated access to a private page, never a Run or a user's own operation.
  const ttlMs = p.ttlMs === undefined ? 300_000 : p.ttlMs
  if (typeof ttlMs !== 'number' || !Number.isSafeInteger(ttlMs) || ttlMs <= 0 || ttlMs > 3_600_000) invalid(code)
  return { operationId: exact(p.operationId, code), agentSessionId: exact(p.agentSessionId, code), runId: exact(p.runId, code),
    windowId: exact(p.windowId, code), documentGeneration: exact(p.documentGeneration, code), surface: p.surface, allow: [...allow].sort(), ttlMs }
}
export function parseAppPermissionParams<M extends AppPermissionMethod>(method: M, value: unknown, code = 'INVALID_CONTROL_REQUEST'): AppPermissionParamsMap[M] {
  const p = rpcRecord(value, method === 'app.permission.grant' ? grantFields : method === 'app.permission.revoke' ? ['grantId'] : [], code)
  return (method === 'app.permission.grant' ? grantRequest(p, code)
    : method === 'app.permission.revoke' ? { grantId: exact(p.grantId, code) } : {}) as AppPermissionParamsMap[M]
}
function parseGrant(value: unknown, input?: AppPageGrantRequest): AppPageGrant {
  const p = rpcRecord(value, [...grantFields, 'runtimeId', 'grantId', 'grantedAt', 'expiresAt'], protocol)
  const request = grantRequest(p, protocol)
  if (p.ttlMs === undefined || typeof p.grantedAt !== 'number' || !Number.isSafeInteger(p.grantedAt) || p.grantedAt < 0 ||
      !Number.isSafeInteger(p.expiresAt) || p.expiresAt !== p.grantedAt + request.ttlMs ||
      input && JSON.stringify(request) !== JSON.stringify(grantRequest(input, protocol))) invalid(protocol)
  return { ...request, grantId: exact(p.grantId, protocol), runtimeId: exact(p.runtimeId, protocol), grantedAt: p.grantedAt, expiresAt: p.expiresAt as number }
}
export function parseAppPermissionResult<M extends AppPermissionMethod>(method: M, value: unknown, input: AppPermissionParamsMap[M]): AppPermissionResultMap[M] {
  const p = rpcRecord(value, method === 'app.permission.grant' ? ['grant'] : method === 'app.permission.ls' ? ['grants'] : ['grantId', 'revoked'], protocol)
  if (method === 'app.permission.grant') return { grant: parseGrant(p.grant, input as AppPageGrantRequest) } as AppPermissionResultMap[M]
  if (method === 'app.permission.ls') {
    if (!Array.isArray(p.grants)) invalid(protocol)
    const grants = p.grants.map(value => parseGrant(value))
    if (new Set(grants.map(grant => grant.grantId)).size !== grants.length) invalid(protocol)
    return { grants } as AppPermissionResultMap[M]
  }
  if (p.grantId !== (input as { grantId: string }).grantId || typeof p.revoked !== 'boolean') invalid(protocol)
  return { grantId: exact(p.grantId, protocol), revoked: p.revoked } as AppPermissionResultMap[M]
}

/** One relative step inside an already presented and registered reading area. */
export type AppScrollRequest = Pick<AppPageGrantRequest, 'windowId' | 'documentGeneration' | 'surface'> & {
  viewport: 'main' | 'thread'; direction: 'up' | 'down'
}
export type AppScrollResult = AppScrollRequest & { outcome: 'moved' | 'boundary' }
const scrollFields = ['windowId', 'documentGeneration', 'surface', 'viewport', 'direction'] as const
export function parseAppScrollRequest(value: unknown, code = 'INVALID_CONTROL_REQUEST'): AppScrollRequest {
  const p = rpcRecord(value, scrollFields, code)
  if (!isDesktopSurface(p.surface) || p.viewport !== 'main' && p.viewport !== 'thread' || p.direction !== 'up' && p.direction !== 'down')
    throw new AgentMuxError('Select a named page, viewport main or thread, and direction up or down.', code)
  return { windowId: exact(p.windowId, code), documentGeneration: exact(p.documentGeneration, code),
    surface: p.surface, viewport: p.viewport, direction: p.direction }
}
export function parseAppScrollResult(value: unknown, input: AppScrollRequest): AppScrollResult {
  const p = rpcRecord(value, [...scrollFields, 'outcome'], protocol)
  if (p.outcome !== 'moved' && p.outcome !== 'boundary' || scrollFields.some(key => p[key] !== input[key]))
    throw new AgentMuxError('The original scroll outcome is unconfirmed. Inspect the page before moving again.', protocol)
  return { ...input, outcome: p.outcome }
}
