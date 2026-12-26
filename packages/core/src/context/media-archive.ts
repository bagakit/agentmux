import { rpcRecord } from '../rpc-data.js'
import { integer, invalid, parseContextSource, protocol, sameSource, type ContextSource } from './human.js'

type Policy = { enabled: boolean; quotaBytes: number }
export type MediaArchiveRequest = { source: ContextSource; update?: Policy & { expectedRevision: number }; rescan?: true }
export type MediaArchiveStatus = Policy & {
  source: ContextSource
  revision: number
  usedBytes: number
  count: number
  state: 'off' | 'running' | 'idle' | 'full' | 'error'
  issue?: string
}

export function checkMediaRequest(p: Record<string,unknown>) {
  const code = 'INVALID_CONTROL_REQUEST'
  parseContextSource(p.source, code)
  if ('rescan' in p && (p.rescan !== true || 'update' in p)) invalid(code)
  if ('update' in p) {
    const u = rpcRecord(p.update, ['enabled','quotaBytes','expectedRevision'], code)
    if (typeof u.enabled !== 'boolean') invalid(code)
    integer(u.quotaBytes, code, 1024 * 1024)
    integer(u.expectedRevision, code)
  }
}

export function checkMediaStatus(value: unknown, { source, update, rescan }: MediaArchiveRequest) {
  const p = rpcRecord(value, ['source','enabled','quotaBytes','revision','usedBytes','count','state','issue'], protocol)
  if (!sameSource(parseContextSource(p.source), source) || typeof p.enabled !== 'boolean') invalid()
  const revision = integer(p.revision)
  integer(p.quotaBytes, protocol, 1024 * 1024)
  const used = integer(p.usedBytes)
  if (!!integer(p.count) !== !!used || p.enabled && !revision) invalid()
  if (update && (update.enabled !== p.enabled || update.quotaBytes !== p.quotaBytes ||
      revision !== update.expectedRevision + 1) || rescan && !p.enabled) invalid()
  if (!['off','running','idle','full','error'].some(v => v === p.state) ||
      (p.state === 'off') === p.enabled || p.state === 'error' && !('issue' in p)) invalid()
  if ('issue' in p && (typeof p.issue !== 'string' || !p.issue.trim() || p.issue.length > 1024 ||
      /[\x00-\x1f\x7f]/u.test(p.issue))) invalid()
}
