import { APP_PAGE_ACTIONS, HUMAN_CONTEXT_PAGE_KEY, type AppPageAction, type AppPageGrant, type AppPageGrantRequest, type HumanContextPageDefaults } from './app-permission.js'
import type { AgentMuxDesktopSurface } from './desktop-focus-control.js'
import { AgentMuxError } from './errors.js'
import { mintObjectId } from './object-id.js'

type Policy = { enabled: boolean; controller: AbortController }
type PolicySet = Record<AppPageAction, Policy>
type Entry = { policy: PolicySet; grant: AppPageGrant; deadline: number; controller: AbortController; timer: ReturnType<typeof setTimeout> }
const slot = (agentSessionId: string, surface: AgentMuxDesktopSurface) => JSON.stringify([agentSessionId, surface])
export function denyPageAccess(): never {
  throw new AgentMuxError('Page access could not be confirmed. Check the local Session, running Run, action and original main window in app window ls. Other work remains available.', 'CONTROL_PERMISSION_DENIED')
}

/** Lives only at the presentation owner. No bearer token, file or serialized role grants access. */
export class AppPermissionOwner {
  private readonly current = new Map<string, Entry>()
  // Retain only operation IDs for retired grants. Eviction during the document lifetime
  // would turn a late retry into new authority. Fresh documents have different identities.
  private readonly issued = new Set<string>()
  private readonly pending = new Map<string, symbol>()
  private disposed = false
  private policy: PolicySet = {
    focus: { enabled: true, controller: new AbortController() },
    scroll: { enabled: true, controller: new AbortController() },
    capture: { enabled: true, controller: new AbortController() }
  }
  private readonly unsubscribe: (() => void) | undefined

  constructor(observe?: (update: (defaults: HumanContextPageDefaults) => void) => () => void) {
    this.unsubscribe = observe?.(defaults => {
      for (const action of APP_PAGE_ACTIONS) {
        const enabled = defaults[action] ?? true
        const previous = this.policy[action]
        if (previous.enabled === enabled) continue
        // Replace only this action's authority. Switching back never revives a pending frame or an old exception.
        this.policy = { ...this.policy, [action]: { enabled, controller: new AbortController() } }
        previous.controller.abort(new AgentMuxError('The user changed Human Context page access.', 'CONTROL_PERMISSION_DENIED'))
      }
    })
  }

  private retire(entry: Entry) {
    const { grant } = entry
    const key = slot(grant.agentSessionId, grant.surface)
    if (this.current.get(key) !== entry) return
    this.current.delete(key)
    this.pending.delete(key)
    clearTimeout(entry.timer)
    entry.controller.abort(new AgentMuxError('Page access ended. Check app permission ls before retrying.', 'CONTROL_PERMISSION_DENIED'))
  }

  private currentActions(entry: Entry) {
    const { surface, allow } = entry.grant
    return surface === 'human-context' ? allow.filter(action => entry.policy[action] === this.policy[action]) : allow
  }

  private active(entry: Entry) {
    if (Date.now() >= entry.grant.expiresAt || performance.now() >= entry.deadline || !this.currentActions(entry).length)
      this.retire(entry)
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
      if (!previous || !this.active(previous) || this.currentActions(previous).length !== previous.grant.allow.length)
        denyPageAccess()
      const { grantId, grantedAt, expiresAt, ...intent } = previous.grant
      if (JSON.stringify(intent) !== JSON.stringify({ ...request, runtimeId })) denyPageAccess()
      return structuredClone(previous.grant)
    }
    // A newer decision, even a grant followed by a revoke back to an empty
    // slot, invalidates this exact intent throughout the native prompt.
    const policy = this.policy
    const attempt = Symbol()
    this.pending.set(key, attempt)
    const current = () => !this.disposed && this.pending.get(key) === attempt && !this.issued.has(request.operationId) &&
      (request.surface !== 'human-context' || request.allow.every(action => policy[action] === this.policy[action]))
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
    const entry: Entry = { policy, grant, deadline: performance.now() + grant.ttlMs, controller: new AbortController(),
      timer: setTimeout(() => this.retire(entry), grant.ttlMs).unref() }
    if (previous) this.retire(previous)
    this.issued.add(grant.operationId)
    this.current.set(key, entry)
    return structuredClone(grant)
  }

  list(): AppPageGrant[] {
    return [...this.current.values()].filter(entry => this.active(entry))
      .map(entry => structuredClone({ ...entry.grant, allow: this.currentActions(entry) }))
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
    confirm: (grant?: AppPageGrant) => Promise<void>, signal?: AbortSignal) {
    const policy = surface === 'human-context' ? this.policy[action] : undefined
    const entry = policy?.enabled ? undefined : this.current.get(slot(agentSessionId, surface))
    if (!policy?.enabled && (!entry || !this.active(entry) || !this.currentActions(entry).includes(action))) {
      if (policy) throw new AgentMuxError(`Human Context ${action} is disabled for local Agents. Check amux settings inspect ${HUMAN_CONTEXT_PAGE_KEY}.${action}. Only the user can change access in Access & Permissions or approve a temporary exception.`, 'CONTROL_PERMISSION_DENIED')
      denyPageAccess()
    }
    const signals = [signal, policy?.controller.signal, entry?.controller.signal].filter((item): item is AbortSignal => !!item)
    const check = () => {
      signal?.throwIfAborted()
      if (this.disposed || policy?.controller.signal.aborted || entry && !this.active(entry)) denyPageAccess()
    }
    const authorize = async () => {
      check()
      await confirm(entry?.grant)
      check()
    }
    return { check, authorize, signal: AbortSignal.any(signals) }
  }

  dispose() {
    this.disposed = true
    this.unsubscribe?.()
    for (const action of APP_PAGE_ACTIONS) this.policy[action].controller.abort()
    for (const entry of this.current.values()) this.retire(entry)
    this.issued.clear()
    this.pending.clear()
  }
}
