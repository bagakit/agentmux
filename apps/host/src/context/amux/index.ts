import { MediaArchives } from '../human/media-archive.js'
import { withoutLabels } from '../human/signals.js'
import { MessageDownloads } from '../human/message-downloads.js'
import { LinkGrants } from '../human/link-grants.js'
import { messageResource } from '../human/message-resource.js'
import { CONTEXT_PRESENTATION_PAGE_BYTES, contextCachedProfileIds, parseContextMessagePresentation, type ContextMessagePart,
  type ContextSource, type ContextMessagePresentation, AgentMuxError, contextCapabilitiesForReader, isHumanSourceMethod, isDocumentOnlyChannel, isStyledHistory, type ContextSignal, type HumanSource, type HumanSourceMethod, parseUserContextParams, parseUserContextResult, requiresLocalContextUser, requiresMoteContext,
  type UserContextChannel, type UserContextCaller, type UserContextMethod, type UserContextParamsMap,
  type UserContextPort, type UserContextResultMap } from '@agentmux/core'
import type { MotePreferencesTarget } from '@agentmux/core/mote-preferences'
import { sourceKey } from '../human/sources.js'
import { PersonalChecks } from '../human/checks.js'
import { HumanContext, type HumanContextOptions } from '../human/index.js'
import { documentAutomationEvents, humanChannels, supportsDiscovery, supportsSend } from '../connectors/human.js'
import type { createMoteContext } from '../mote/index.js'
import { moteTargetKey } from '../../mote-main-observation.js'
import { denied, ContextStore } from '../store.js'

type SharedMethod = Exclude<UserContextMethod,HumanSourceMethod | 'context.sharing' | 'context.share-link' | 'context.read-link'>
type Options = {
  channels?: readonly UserContextChannel[]
  profile: HumanContextOptions['profile']
  path: string
  resumeHooks?(): void
  qualify?: ReturnType<typeof createMoteContext>['qualify']
  authorize(target: MotePreferencesTarget, caller: UserContextCaller): Promise<string>
}

// Expanded readers understand emoji and child layouts, but only identified
// readers accept a profile binding. Never mutate the archive or connector.
function readerParts(parts: ContextMessagePart[] | undefined, presentation: UserContextParamsMap['context.item']['presentation']) {
  if (presentation === 'identified' || !parts?.some(part => 'style' in part &&
      (part.style?.mentionId || part.style?.glyph && presentation !== 'expanded'))) return parts
  return parts.map(part => {
    if (!('style' in part) || !part.style) return part
    const { glyph, mentionId: _, ...style } = part.style
    return { ...part, style: glyph && presentation === 'expanded' ? { ...style, glyph } : style }
  })
}

function readerPresentation(view: ContextMessagePresentation, expanded: boolean): ContextMessagePresentation {
  if (expanded || view.kind !== 'forward') return view
  return { ...view, ...(view.entries.some(entry => entry.truncated) && { truncated:true }),
    entries: view.entries.map(({ text, author, at }) =>
    ({ text, ...(author !== undefined && {author}), ...(at !== undefined && {at}) })) }
}

/** AMUX owns cross-identity grants, review positions and single-use action claims. */
export class ContextMux implements UserContextPort {
  private readonly human: HumanContext
  private readonly checks: PersonalChecks
  private readonly archives: MediaArchives
  private readonly downloads = new MessageDownloads()
  private readonly linkGrants: LinkGrants
  private readonly adapters: ReturnType<typeof humanChannels>

  constructor(private readonly options: Options, private readonly store = new ContextStore(options.path)) {
    this.linkGrants = new LinkGrants(store)
    this.adapters = humanChannels(options.path, options.channels)
    this.archives = new MediaArchives(store,this.adapters.channel)
    this.human = new HumanContext({ profile: options.profile, channel: this.adapters.channel,
      archiving: source => this.archives.preparing(source) }, this.store)
    this.checks = new PersonalChecks(store,this.human)
    this.checks.wake()
  }

  /** In-process hints from the original Host's active transports only. Never an RPC input. */
  conversationActivity(hint: import('@agentmux/connectors').ConversationActivity) {
    this.checks.notify(hint, this.adapters.channel)
  }

  automationChannel(adapterId:string):UserContextChannel {
    const channel = this.adapters.channel(adapterId, true)
    if (!this.supportsAutomation(adapterId)) denied()
    if (!isDocumentOnlyChannel(channel.capabilities)) return channel
    // A document observer may expose a live cursor. Neither a conflicting
    // declaration nor extra methods authorize chat discovery or reactions.
    return {
      adapterId, capabilities: channel.capabilities!, automationEvents: documentAutomationEvents(channel),
      account: channel.account.bind(channel), collect: channel.collect.bind(channel),
      ...(channel.selfSenderId && { selfSenderId: channel.selfSenderId.bind(channel) }),
      ...(channel.openWindow && { openWindow: channel.openWindow.bind(channel) }),
      ...(channel.openLiveWindow && { openLiveWindow: channel.openLiveWindow.bind(channel) })
    }
  }
  supportsAutomation(adapterId:string) {
    return this.adapters.supportsAutomation(adapterId)
  }
  watch: NonNullable<UserContextPort['watch']> = (...args) => {
    this.store.signal.throwIfAborted()
    return this.store.changes.watch(...args)
  }
  close() { this.linkGrants.close(); this.checks.close(); this.store.close() }
  receiving(id: string, revision?: number) { return this.store.receiving(id,revision) }
  isTemporary(id:string) { return this.store.intake.isTemporary(id) }
  hasSubscriptions(target: MotePreferencesTarget) { return this.store.hasSubscriptions(target) }
  private readonly project = (adapterId: string, event: ContextSignal) => this.adapters.messageParts(adapterId,event,'structured')

  private describeSource<T extends HumanSource>(saved: T, rich?: HumanSource['canReadRichHistory']): T {
    const backgroundSource = this.adapters.backgroundSource(saved.source)
    const selfSenderId = this.adapters.selfSenderId(saved.source)
    return { ...saved,
      ...(rich && { canReadRichHistory: rich }),
      ...(rich && this.adapters.canPreviewImages(saved.source.adapterId) && { canPreviewImages: true as const }),
      ...(this.adapters.canCollectTopic(saved.source.adapterId) && {canCollectTopic:true as const}), ...(backgroundSource && { backgroundSource }), ...(selfSenderId && { selfSenderId }) }
  }

  addDiscoveredSource(source:UserContextParamsMap['context.source']['source'], continuous:boolean) {
    return this.saveSource({source,enabled:true,createOnly:true,retention:'full',continuous,initialHistory:'all'})
  }

  collectDiscoveredPage(source:UserContextParamsMap['context.source']['source'],expectedRevision:string,caller:UserContextCaller) {
    return this.human.personal({source,expectedRevision},caller,'manual')
  }

  private saveSource(settings: UserContextParamsMap['context.source'], origin?: UserContextParamsMap['context.background-source']) {
    const saved = this.store.sources.configure(settings, () => {
      if (!settings.enabled) return
      const channel = this.adapters.channel(settings.source.adapterId, settings.continuous ? 'scheduled' : false)
      if (isDocumentOnlyChannel(channel.capabilities) && settings.retention !== 'metadata') denied()
      if (settings.initialHistory === 'all') {
        if (!this.adapters.capabilities(settings.source.adapterId)?.includes('all-history') || !channel.openLiveWindow) denied()
        // Regular paging starts at the epoch and becomes incremental when exhausted.
        // The connector constructs an opaque position locally. No account read on save.
        return channel.openLiveWindow(settings.source, 0)
      }
    }, origin)
    if (!saved.existing) this.checks.changed(saved)
    else if (!origin && !saved.displayName && settings.displayName) {
      // A repeated selection can supply a missing label, never a new collection policy.
      if (this.store.avatars.rememberName(saved.source, settings.displayName)) saved.displayName = settings.displayName
    }
    return this.describeSource(saved)
  }

  private async createBackgroundSource(input: UserContextParamsMap['context.background-source'], caller: UserContextCaller) {
    const original = this.store.sources.info(input.source, input)
    const target = this.adapters.backgroundSource(original.source)
    if (!target) denied()
    for (const account of [original.source, target]) {
      const channel = this.adapters.channel(account.adapterId)
      if (await channel.account(caller.signal, account.accountId) !== account.accountId) denied()
      await caller.assertCurrent()
    }
    return this.saveSource({
      source: target, createOnly: true, enabled: true, continuous: true, retention: 'metadata',
      ...(original.displayName && { displayName: original.displayName })
    }, input)
  }

  private presentations(source: ContextSource, originals: (ContextSignal & { sequence: number })[], expanded: boolean) {
    const details = this.store.extras.readDetails(source, originals)
    let remaining = CONTEXT_PRESENTATION_PAGE_BYTES
    return (event: ContextSignal, parts: readonly ContextMessagePart[] = []): ContextMessagePresentation | undefined => {
      if (event.retained || event.deleted || event.kind === 'document') return
      try {
        const view = details.get(event.id) ?? this.adapters.messagePresentation(source.adapterId, event, parts)
        if (!view) return
        const parsed = readerPresentation(parseContextMessagePresentation(view, parts), expanded)
        const size = Buffer.byteLength(JSON.stringify(parsed))
        if (size > remaining) return
        remaining -= size
        return parsed
      } catch { return } // Invalid optional layout cannot hide the original or its siblings.
    }
  }

  private async personal(method: HumanSourceMethod, input: UserContextParamsMap[HumanSourceMethod], caller: UserContextCaller) {
    switch (method) {
      case 'context.media-archive':
        return this.archives.call(input as UserContextParamsMap['context.media-archive'])
      case 'context.link': return this.store.link(input as UserContextParamsMap['context.link'])
      case 'context.resolve-link': return this.store.resolveLink(input as UserContextParamsMap['context.resolve-link'])
      case 'context.search': return this.store.search(input as UserContextParamsMap['context.search'], this.project)
      case 'context.query': return this.store.query(input as UserContextParamsMap['context.query'], this.adapters.nativeAccount)
      case 'context.around': return this.store.around(input as UserContextParamsMap['context.around'])
      case 'context.discover': {
        const { adapterId, accountId, after, groupQuery, directQuery } = input as UserContextParamsMap['context.discover']
        const channel = this.adapters.channel(adapterId)
        const current = () => caller.assertCurrent()
        if (directQuery !== undefined) {
          if (!supportsDiscovery(channel, 'search-direct'))
            throw new AgentMuxError('Direct chat search unavailable. Browse conversations or enter an exact ID.', 'CONTROL_UNAVAILABLE')
          const { conversations, refine, partial } = await channel.searchDirect(accountId, directQuery, current, caller.signal)
          await current()
          return { adapterId, accountId, conversations, next: null, ...(refine && { refine }), ...(partial && { partial }) }
        }
        const scope = groupQuery === undefined ? [adapterId, accountId] : [adapterId, accountId, 'search-groups', groupQuery]
        let cursor: string | undefined
        if (after) {
          let saved: unknown
          try { saved = JSON.parse(after) } catch { denied() }
          if (!Array.isArray(saved) || saved.length !== scope.length + 1 ||
              !scope.every((part, index) => saved[index] === part)) denied()
          const position = saved.at(-1)
          if (typeof position !== 'string' || !position) denied()
          cursor = position
        }
        let page
        if (groupQuery !== undefined) {
          if (!supportsDiscovery(channel, 'search-groups'))
            throw new AgentMuxError('Group search unavailable. Browse conversations or enter an exact ID.', 'CONTROL_UNAVAILABLE')
          page = await channel.searchGroups(accountId, groupQuery, cursor, current, caller.signal)
        } else {
          if (!supportsDiscovery(channel, 'discover'))
            throw new AgentMuxError('Conversation directory unavailable. Enter an exact conversation ID.', 'CONTROL_UNAVAILABLE')
          page = await channel.discover(accountId, cursor, current, caller.signal)
        }
        await current()
        if (page.next !== null && (!page.next || page.next === cursor)) denied()
        return { adapterId, accountId, conversations: page.conversations, ...(page.partial && { partial: page.partial }),
          next: page.next === null ? null : JSON.stringify([...scope, page.next]) }
      }
      case 'context.connectors': {
        const { acceptCapabilities } = input as UserContextParamsMap['context.connectors']
        const { connectors } = this.adapters.connectors()
        return { connectors: connectors.map(row => ({ ...row, capabilities: contextCapabilitiesForReader(row.capabilities, acceptCapabilities) })) }
      }
      case 'context.accounts': {
        const channel = this.adapters.channel((input as UserContextParamsMap['context.accounts']).adapterId)
        if (!channel.accounts) throw new AgentMuxError('This connector does not list saved accounts.', 'CONTROL_UNAVAILABLE')
        const accounts = await channel.accounts(caller.signal)
        await caller.assertCurrent()
        return accounts
      }
      case 'context.account': {
        const request = input as UserContextParamsMap['context.account']
        const channel = this.adapters.channel(request.adapterId)
        const accountId = await channel.account(caller.signal, request.accountId)
        if (request.accountId !== undefined && request.accountId !== accountId) denied()
        await caller.assertCurrent()
        return { adapterId: channel.adapterId, accountId }
      }
      case 'context.sources': {
        const { source, after, previews, order, rich, includeCapabilities, includeCheckStatus, acceptCapabilities } = input as UserContextParamsMap['context.sources']
        const project = rich === 'structured' ? this.project : isStyledHistory(rich) ? this.adapters.messageParts : undefined
        let budget = 256 * 1024
        const saved = source && this.store.sources.find(source, previews, order, project)
        const page = source ? { sources: saved ? [saved] : [], next: null } : this.store.sources.list(after, previews, order, project)
        const statuses = includeCheckStatus ? this.checks.statuses(page.sources) : undefined
        const preview = (row: HumanSource) => {
          const avatarDataUrl = previews && this.store.avatars.read(row.source, budget)
          if (avatarDataUrl) budget -= avatarDataUrl.length
          const capabilities = includeCapabilities ? this.adapters.capabilities(row.source.adapterId) : undefined
          if (capabilities && acceptCapabilities?.includes('media-archive') && this.store.supportsMediaArchive &&
              this.adapters.canArchiveMedia(row.source.adapterId)) capabilities.push('media-archive')
          const checkStatus = statuses?.get(sourceKey(row.source))
          return { ...this.describeSource(row, rich), ...(avatarDataUrl && { avatarDataUrl }), ...(checkStatus && { checkStatus }),
            ...(capabilities !== undefined && { capabilities: contextCapabilitiesForReader(capabilities, acceptCapabilities) }) }
        }
        return { sources: page.sources.map(preview), next: page.next }
      }
      case 'context.source':
        return this.saveSource(input as UserContextParamsMap['context.source'])
      case 'context.background-source':
        return this.createBackgroundSource(input as UserContextParamsMap['context.background-source'], caller)
      case 'context.collect': {
        const request = input as UserContextParamsMap['context.collect']
        const saved = await this.human.personal(request, caller, 'manual')
        // A topic, joined check or unconfirmed page does not own a conversation lookup.
        if (saved.page) {
          const channel = this.adapters.channel(saved.source.adapterId)
          if (!isDocumentOnlyChannel(channel.capabilities)) {
            const name = await this.store.avatars.refresh(saved, channel, caller)
            if (name) saved.displayName = name
          }
        }
        return this.describeSource(saved)
      }
      case 'context.history': {
        const request = input as UserContextParamsMap['context.history']
        const page = this.store.history(request)
        if (!request.bodies) return page
        const expanded = request.presentation === 'expanded' || request.presentation === 'identified'
        const describe = request.presentation ? this.presentations(page.source, page.events.filter(row => !row.truncated), expanded) : undefined
        const events = page.events.map(event => {
          if (event.truncated) return withoutLabels(event)
          const projected = this.adapters.messageParts(page.source.adapterId, event, request.rich)
          const presentation = describe?.(event, projected)
          const parts = readerParts(projected, request.presentation)
          return { ...withoutLabels(event), ...(parts && { parts }), ...(presentation && { presentation }) }
        })
        const people = request.rich ? this.store.people.read(page.source, page.events, request.rich,
          request.presentation === 'identified' ? contextCachedProfileIds(events) : undefined) : undefined
        return { ...page, events, ...(people?.length && { people }) }
      }
      case 'context.versions':
        return this.store.versions(input as UserContextParamsMap['context.versions'], this.project, caller)
      case 'context.item': {
        const request = input as UserContextParamsMap['context.item']
        const item = this.store.item(request)
        const expanded = request.presentation === 'expanded' || request.presentation === 'identified'
        const projected = this.adapters.messageParts(item.source.adapterId, item.event, request.rich)
        const presentation = request.presentation &&
          this.presentations(item.source, [{ ...item.event, sequence: item.sequence }], expanded)(item.event, projected)
        const parts = readerParts(projected, request.presentation)
        return { ...item, event: withoutLabels(item.event), ...(parts && { parts }), ...(presentation && { presentation }) }
      }
      case 'context.resource': {
        const request = input as UserContextParamsMap['context.resource']
        const channel = this.adapters.channel(request.source.adapterId)
        if (isDocumentOnlyChannel(channel.capabilities)) denied()
        if (request.transfer) return this.downloads.pull(this.store, channel, request, caller)
        return messageResource(this.store, channel, request, caller)
      }
    }
  }

  private async bind(target: MotePreferencesTarget, caller: UserContextCaller) {
    if (caller.agent && this.options.qualify) return (await this.options.qualify(target,caller)).apply
    return async <T>(work: (mote: string) => T) => {
      const mote = await this.options.authorize(target,caller)
      await caller.assertCurrent()
      return work(mote)
    }
  }

  private checkGrant({ source, scope }: Pick<UserContextParamsMap['context.subscribe'], 'source' | 'scope'>) {
    const channel = this.adapters.channel(source.adapterId, !scope?.range)
    if (isDocumentOnlyChannel(channel.capabilities) && scope?.read !== 'metadata') denied()
  }

  private async execute(method: SharedMethod, input: UserContextParamsMap[SharedMethod], caller: UserContextCaller) {
    if ('expectedRevision' in input) {
      const mote = input.receiving ? await this.options.authorize(input.target,caller) : undefined
      await caller.assertCurrent()
      const result = this.store.delivery(input, mote, sub => {
        if (!sub.scope?.range) this.checkGrant(sub)
      })
      if (result.receiving) this.options.resumeHooks?.()
      return result
    }
    if ('target' in input) {
      const apply = await this.bind(input.target,caller)
      return apply(mote => {
        if ('source' in input) {
          return this.store.grant(input, mote, () => this.checkGrant(input))
        }
        return this.store.list(input.target,mote,input.after,input.subscriptionId,!!caller.agent)
      })
    }
    if (method === 'context.revoke') return this.store.revoke(input.subscriptionId)
    if (requiresMoteContext(method,input)) {
      if (!caller.agent || !this.options.qualify) denied()
      const { subscription: sub, mote } = this.store.subscriptionAccess(input.subscriptionId)
      const { apply, withRole, recheck, roleKey } = await this.options.qualify(sub.target,caller)
      const beforeReply = caller.beforeReply
      return apply(original => {
        if (!sub.receiving || original !== mote) denied()
        if (method === 'context.commit-scan')
          return this.store.commitScan(input as UserContextParamsMap['context.commit-scan'],roleKey)
        return this.store.subscribedContext(sub,input as UserContextParamsMap['context.resolve' | 'context.events'],this.project,
          beforeReply && (check => beforeReply({
            target: moteTargetKey(sub.target), scope: roleKey, withRole, authorize: recheck, check
          })), method === 'context.scan' ? { stream:(input as UserContextParamsMap['context.scan']).stream, role:roleKey } : undefined)
      })
    }
    const { subscription: sub, mote } = this.store.get(input.subscriptionId)
    if (!caller.agent && method === 'context.inspect' && 'operationId' in input) return this.store.action(sub,input.operationId)
    const apply = await this.bind(sub.target,caller)
    const authorized = <T>(work: () => T) => apply(original => {
      if (!sub.active || original !== mote) denied()
      if (caller.agent || method === 'context.sync') {
        if (!sub.receiving || !this.store.receiving(sub.subscriptionId,sub.deliveryRevision)) denied()
      } else if (!this.store.get(sub.subscriptionId).subscription.active) denied()
      return work()
    })
    const current = () => authorized(() => {})
    switch (method) {
      case 'context.profile': {
        await current()
        const profile = await this.human.profile(Boolean(caller.agent))
        return authorized(() => ({ userId: 'local' as const, profile }))
      }
      case 'context.sync':
        // An archive grant permits inspection of its local window only.
        if (!sub.scope?.range) {
          await current()
          await this.human.collect(sub,'restartWindow' in input,current,caller.signal)
        }
        return authorized(() => this.store.get(sub.subscriptionId).subscription)
      case 'context.events': {
        const p = input as UserContextParamsMap['context.events']
        return authorized(() => this.store.events(this.store.get(sub.subscriptionId).subscription,p.after,p.limit))
      }
      case 'context.read': return authorized(() => this.store.read(sub,(input as UserContextParamsMap['context.read']).sequence))
      case 'context.review': return authorized(() => this.store.review(sub,(input as UserContextParamsMap['context.review']).sequence))
      case 'context.disclose':
      case 'context.approve':
        if (!supportsSend(this.adapters.channel(sub.source.adapterId))) denied()
        return authorized(() => this.store.approve(sub,input as UserContextParamsMap['context.approve'],method === 'context.disclose'))
      case 'context.inspect': return authorized(() => this.store.receipt(sub,(input as UserContextParamsMap['context.inspect']).operationId,!!caller.agent))
      case 'context.send': {
        const { operationId } = input as UserContextParamsMap['context.send']
        const receipt = await authorized(() => this.store.receipt(sub,operationId,!!caller.agent))
        if (receipt.status !== 'approved') return receipt
        const channel = this.adapters.channel(sub.source.adapterId)
        if (!supportsSend(channel)) denied()
        // The adapter authenticates its account first, then calls this exactly once at
        // the external write boundary. The durable claim prevents concurrent replays.
        let admitted = false
        let authorityFailure: { error: unknown } | undefined
        const beforeSend = async () => {
          let claimed: boolean
          try {
            claimed = await authorized(() => this.store.claim(sub,operationId))
          } catch (error) { authorityFailure = { error }; throw error }
          if (!claimed) denied()
          admitted = true
        }
        try {
          const result = await channel.send({ ...sub.source },{ operationId, text: receipt.text },beforeSend,caller.signal)
          if (admitted && typeof result.messageId === 'string' && result.messageId.trim() && !/[\0-\x1f\x7f]/u.test(result.messageId))
            this.store.sent(sub,operationId,result.messageId)
        } catch {
          if (authorityFailure) throw authorityFailure.error
          if (!admitted && this.store.action(sub,operationId).status === 'approved')
            throw new AgentMuxError('No message was submitted. Check the original user credential and approval, then inspect this operation.', 'CONTROL_UNAVAILABLE')
          // Once admitted only a platform receipt may replace unknown.
        }
        return authorized(() => this.store.receipt(sub,operationId,!!caller.agent))
      }
      default: return denied()
    }
  }
  async call<M extends UserContextMethod>(method: M, raw: UserContextParamsMap[M], caller: UserContextCaller): Promise<UserContextResultMap[M]> {
    const input = parseUserContextParams(method,raw)
    if (method === 'context.read-link') {
      const result = await this.linkGrants.read(input as UserContextParamsMap['context.read-link'],caller)
      return parseUserContextResult(method,result,input)
    }
    await caller.assertCurrent()
    if (caller.agent && requiresLocalContextUser(method)) denied()
    if (!caller.agent && requiresMoteContext(method,input)) denied()
    if (method === 'context.share-link') {
      const result = this.linkGrants.share(input as UserContextParamsMap['context.share-link'])
      return parseUserContextResult(method,result,input)
    }
    const result = method === 'context.sharing'
      ? this.store.sharing(input as UserContextParamsMap['context.sharing'],adapter=>this.supportsAutomation(adapter))
      : isHumanSourceMethod(method)
      ? await this.personal(method,input as UserContextParamsMap[HumanSourceMethod],caller)
      : await this.execute(method,input as UserContextParamsMap[SharedMethod],caller)
    return parseUserContextResult(method,result,input)
  }
}
