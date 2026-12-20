import { isDesktopSurface, type AgentMuxDesktopSurface } from './desktop-focus-control.js'
import { AgentMuxError } from './errors.js'
import { rpcRecord } from './rpc-data.js'

export type AppPageAction = 'focus' | 'capture'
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
export const APP_PERMISSION_METHODS = { 'app.permission.grant': 'short', 'app.permission.ls': 'short', 'app.permission.revoke': 'short' } as const
export function isAppPermissionMethod(method: unknown): method is AppPermissionMethod {
  return typeof method === 'string' && Object.hasOwn(APP_PERMISSION_METHODS, method)
}

/** Ordinary surfaces need no new authority. A grant never covers a Settings overlay. */
export function requiresAppPagePermission(surface: unknown): surface is AgentMuxDesktopSurface {
  return surface === 'human-context'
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
  if (!isDesktopSurface(p.surface) || !Array.isArray(allow) || allow.length < 1 || allow.length > 2 ||
      new Set(allow).size !== allow.length) invalid(code)
  for (const action of allow) if (action !== 'focus' && action !== 'capture') invalid(code)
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
