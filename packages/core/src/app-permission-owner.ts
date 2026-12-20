import type { AppPageAction, AppPageGrant, AppPageGrantRequest } from './app-permission.js'
import type { AgentMuxDesktopSurface } from './desktop-focus-control.js'
import { AgentMuxError } from './errors.js'
import { mintObjectId } from './object-id.js'

type Entry = { grant: AppPageGrant; deadline: number; controller: AbortController; timer: ReturnType<typeof setTimeout> }
const slot = (agentSessionId: string, surface: AgentMuxDesktopSurface) => JSON.stringify([agentSessionId, surface])
export function denyPageAccess(): never {
  throw new AgentMuxError('Page permission is absent, changed or unavailable for this local Session, Run, window document or action. Ask the original local user to check app permission ls and grant the exact target. Other work remains available.', 'CONTROL_PERMISSION_DENIED')
}

/** Lives only at the presentation owner. No bearer token, file or serialized role grants access. */
export class AppPermissionOwner {
  private readonly current = new Map<string, Entry>()
  // Retain only operation IDs for retired grants. Eviction during the document lifetime
  // would turn a late retry into new authority. Fresh documents have different identities.
  private readonly issued = new Set<string>()
  private readonly pending = new Map<string, symbol>()
  private disposed = false

  private retire(entry: Entry) {
    const { grant } = entry
    const key = slot(grant.agentSessionId, grant.surface)
    if (this.current.get(key) !== entry) return
    this.current.delete(key)
    this.pending.delete(key)
    clearTimeout(entry.timer)
    entry.controller.abort(new AgentMuxError('Page access ended. Check app permission ls before retrying.', 'CONTROL_PERMISSION_DENIED'))
  }

  private active(entry: Entry) {
    if (Date.now() >= entry.grant.expiresAt || performance.now() >= entry.deadline) this.retire(entry)
    return !this.disposed && !entry.controller.signal.aborted
  }

  async grant(input: AppPageGrantRequest, confirm: () => Promise<string>,
    approve: (intent: Required<AppPageGrantRequest>) => Promise<boolean>): Promise<AppPageGrant> {
    const request = { ...structuredClone(input), ttlMs: input.ttlMs ?? 300_000 }
    const key = slot(request.agentSessionId, request.surface)
    if (this.disposed) denyPageAccess()
    if (this.issued.has(request.operationId)) {
      const runtimeId = await confirm()
      const previous = this.current.get(key)
      if (!previous || !this.active(previous)) denyPageAccess()
      const { grantId, grantedAt, expiresAt, ...intent } = previous.grant
      if (JSON.stringify(intent) !== JSON.stringify({ ...request, runtimeId })) denyPageAccess()
      return structuredClone(previous.grant)
    }
    // A newer decision, even a grant followed by a revoke back to an empty
    // slot, invalidates this exact intent throughout the native prompt.
    const attempt = Symbol()
    this.pending.set(key, attempt)
    const current = () => !this.disposed && this.pending.get(key) === attempt && !this.issued.has(request.operationId)
    let runtimeId: string
    try {
      runtimeId = await confirm()
      if (!current() || !await approve(structuredClone(request)) || !current()) denyPageAccess()
      if (await confirm() !== runtimeId || !current()) denyPageAccess()
    } finally {
      if (this.pending.get(key) === attempt) this.pending.delete(key)
    }
    const previous = this.current.get(key)
    const grantedAt = Date.now()
    const grant = { ...request, runtimeId, grantId: mintObjectId(), grantedAt, expiresAt: grantedAt + request.ttlMs }
    const entry: Entry = { grant, deadline: performance.now() + grant.ttlMs, controller: new AbortController(),
      timer: setTimeout(() => this.retire(entry), grant.ttlMs).unref() }
    if (previous) this.retire(previous)
    this.issued.add(grant.operationId)
    this.current.set(key, entry)
    return structuredClone(grant)
  }

  list(): AppPageGrant[] {
    return [...this.current.values()].filter(entry => this.active(entry)).map(entry => structuredClone(entry.grant))
  }

  revoke(id: string) {
    for (const entry of this.current.values()) {
      if (entry.grant.grantId !== id || !this.active(entry)) continue
      this.retire(entry)
      return true
    }
    return false
  }

  borrow(agentSessionId: string, surface: AgentMuxDesktopSurface, action: AppPageAction,
    confirm: (grant: AppPageGrant) => Promise<string>, signal?: AbortSignal) {
    const entry = this.current.get(slot(agentSessionId, surface))
    if (!entry || !this.active(entry) || !entry.grant.allow.includes(action)) denyPageAccess()
    const check = () => {
      signal?.throwIfAborted()
      if (!this.active(entry)) denyPageAccess()
    }
    const authorize = async () => {
      check()
      if (await confirm(entry.grant) !== entry.grant.runtimeId) denyPageAccess()
      check()
    }
    return { check, authorize, signal: signal ? AbortSignal.any([signal, entry.controller.signal]) : entry.controller.signal }
  }

  dispose() {
    this.disposed = true
    for (const entry of this.current.values()) this.retire(entry)
    this.issued.clear()
    this.pending.clear()
  }
}
