import { AgentMuxError } from '@agentmux/core'
import { sameConnectionApplication, type ConnectionConfig, type LinkPreviewIssue, type LinkPreviewPort,
  type LinkPreviewStatus } from '@agentmux/core/connections'
import type { ConnectionHost } from './connection-host.js'
import type { LinkPreviewAdapter, LinkPreviewChallenge, LinkPreviewGrant } from './link-preview-adapter.js'

type Original = {
  id: string
  config: ConnectionConfig
  revision: number
  adapter: LinkPreviewAdapter
  controller: AbortController
}
type Attempt = Original & (
  | { phase: 'starting' }
  | { phase: 'pending'; challenge: LinkPreviewChallenge; checkAfter: number; checking: boolean }
  | { phase: 'enabled'; grant: LinkPreviewGrant; reads: Map<string, ReturnType<LinkPreviewAdapter['title']>> }
)
type Entry = Attempt | { phase: 'off'; id?: string; issue?: LinkPreviewIssue }

const off = (issue?: LinkPreviewIssue): LinkPreviewStatus => issue ? { state: 'off', issue } : { state: 'off' }

export class ConnectionLinkPreview {
  private readonly entries = new Map<string, Entry>()
  private closed = false

  constructor(private readonly host: Pick<ConnectionHost, 'readConfiguration' | 'registeredAdapter' | 'resolveCredential'>) {}

  private finish(user: string, attempt: Attempt, issue?: LinkPreviewIssue): LinkPreviewStatus {
    if (this.entries.get(user) !== attempt) return off('authorization-changed')
    this.entries.set(user, { phase: 'off', id: attempt.id, ...(issue ? { issue } : {}) })
    attempt.controller.abort()
    return off(issue)
  }

  private sameApplication(config: ConnectionConfig): boolean {
    const current = this.host.readConfiguration(config.connectionId)?.config
    return !!current?.enabled && config.adapterId === current.adapterId && config.credentialRef === current.credentialRef &&
      sameConnectionApplication(config.application, current.application)
  }

  private current(user: string): Entry | undefined {
    const existing = this.entries.get(user)
    if (existing && existing.phase !== 'off') {
      const expiresAt = existing.phase === 'enabled' ? existing.grant.expiresAt : existing.phase === 'pending' ? existing.challenge.expiresAt : Infinity
      if (Date.now() >= expiresAt) this.finish(user, existing, 'authorization-expired')
      else if (!this.sameApplication(existing.config)) this.finish(user, existing, 'authorization-changed')
    }
    return this.entries.get(user)
  }

  private status(entry: Entry | undefined): LinkPreviewStatus {
    if (!entry || entry.phase === 'off') return off(entry?.issue)
    if (entry.phase === 'starting') return { state: 'starting', authorizationId: entry.id }
    if (entry.phase === 'pending') {
      const { verificationUrl, userCode, expiresAt } = entry.challenge
      return { state: 'pending', authorizationId: entry.id, verificationUrl, userCode, expiresAt, checkAfter: entry.checkAfter }
    }
    const { account, tenant, expiresAt } = entry.grant
    return { state: 'enabled', authorizationId: entry.id, account, tenant, domain: entry.config.application.domain, expiresAt }
  }

  readonly call: LinkPreviewPort = async (input, context) => {
    const user = context.userId
    await context.assertCurrent()
    if (this.closed) throw new AgentMuxError('The original personal preview owner is closed.', 'CONTROL_UNAVAILABLE')
    const entry = this.current(user)
    if (input.action === 'status') return this.status(entry)
    if (input.action === 'disable') {
      if (entry && entry.phase !== 'off') {
        if (entry.id !== input.authorizationId) throw new AgentMuxError('Preview authorization changed. Read its current state before disabling.', 'CONNECTION_OPERATION_CONFLICT')
        return this.finish(user, entry)
      }
      return off()
    }
    if (input.action === 'read') {
      const { authorizationId, url } = input
      const unavailable = (issue: LinkPreviewIssue) => ({ state: 'unavailable' as const, authorizationId, url, issue })
      if (!entry || entry.phase === 'off') return unavailable(entry?.issue ?? 'disabled')
      if (entry.phase !== 'enabled' || entry.id !== authorizationId) return unavailable('authorization-changed')
      const target = entry.adapter.target(url, entry.config.application.domain)
      if (!target) return unavailable('unsupported')
      const key = JSON.stringify(target)
      let result = entry.reads.get(key)
      if (!result) {
        const read = entry.adapter.title(entry.config, entry.grant, target, entry.controller.signal)
          .finally(() => { entry.reads.delete(key) })
        entry.reads.set(key, read)
        result = read
      }
      const value = await result
      await context.assertCurrent()
      if (this.current(user) !== entry) return unavailable('authorization-changed')
      if ('issue' in value && value.issue === 'authorization-expired') this.finish(user, entry, value.issue)
      return 'title' in value ? { state: 'title', authorizationId, url, title: value.title } : unavailable(value.issue)
    }
    if (input.action === 'confirm') {
      if (!entry || entry.phase === 'off' || entry.id !== input.authorizationId) return off('authorization-changed')
      if (entry.phase !== 'pending' || entry.checking || Date.now() < entry.checkAfter) return this.status(entry)
      entry.checking = true
      try {
        const credential = await this.host.resolveCredential(entry.config.connectionId)
        if (!credential || this.current(user) !== entry) return this.finish(user, entry, 'authorization-changed')
        await context.assertCurrent()
        const value = await entry.adapter.confirm(entry.config, credential, entry.challenge.deviceCode, entry.controller.signal)
        await context.assertCurrent()
        if (this.current(user) !== entry) return off('authorization-changed')
        if ('issue' in value) return this.finish(user, entry, value.issue)
        if ('pending' in value) {
          if (value.slowDown) entry.challenge.interval += 5000
          entry.checkAfter = Date.now() + entry.challenge.interval
          return this.status(entry)
        }
        const enabled: Attempt = { id: entry.id, config: entry.config, revision: entry.revision, adapter: entry.adapter,
          controller: entry.controller, phase: 'enabled', grant: value, reads: new Map() }
        this.entries.set(user, enabled)
        return this.status(enabled)
      } catch { return this.finish(user, entry, 'authorization-unavailable') }
      finally { entry.checking = false }
    }
    if (input.action !== 'authorize') return off('authorization-unavailable')
    if (entry && entry.phase !== 'off') {
      if (entry.id === input.authorizationId && entry.config.connectionId === input.connectionId && entry.revision === input.expectedRevision)
        return this.status(entry)
      throw new AgentMuxError('Finish or disable the original personal preview authorization first.', 'CONNECTION_OPERATION_CONFLICT')
    }
    if (entry?.id === input.authorizationId) return this.status(entry)
    const record = this.host.readConfiguration(input.connectionId)
    const adapter = record && this.host.registeredAdapter(record.config.adapterId)?.linkPreview
    if (!record?.config.enabled || record.revision !== input.expectedRevision || !adapter) return off('application-unavailable')
    const attempt: Attempt = { phase: 'starting', id: input.authorizationId, config: record.config,
      revision: record.revision, adapter, controller: new AbortController() }
    this.entries.set(user, attempt)
    try {
      const credential = await this.host.resolveCredential(input.connectionId)
      if (!credential || this.current(user) !== attempt) return this.finish(user, attempt, 'authorization-changed')
      await context.assertCurrent()
      const challenge = await adapter.authorize(attempt.config, credential, attempt.controller.signal)
      await context.assertCurrent()
      if (this.current(user) !== attempt) return off('authorization-changed')
      if ('issue' in challenge) return this.finish(user, attempt, challenge.issue)
      const pending: Attempt = { ...attempt, phase: 'pending', challenge, checkAfter: Date.now() + challenge.interval, checking: false }
      this.entries.set(user, pending)
      return this.status(pending)
    } catch { return this.finish(user, attempt, 'authorization-unavailable') }
  }

  close(): void {
    this.closed = true
    for (const entry of this.entries.values()) if (entry.phase !== 'off') entry.controller.abort()
    this.entries.clear()
  }
}
