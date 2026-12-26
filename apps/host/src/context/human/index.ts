import { addAbortListener } from 'node:events'
import { AgentMuxError, isDocumentOnlyChannel, parseContextSignal, type ContextRange, type ContextSubscription, type HumanSource, type UserContextChannel,
  type UserContextCaller, type UserContextParamsMap, type UserContextResultMap } from '@agentmux/core'
import { contextCollectionIssue } from '@agentmux/connectors'
import { supportsRange, supportsReactions, supportsTopic } from '../connectors/human.js'
import type { ContextStore } from '../store.js'
import { sourceConflict, sourceKey, type Collection } from './sources.js'
import { TopicSweep } from './topic-sweep.js'
import { cacheCollectedImages } from './message-resource.js'
import { resolveUserProfile, type UserProfile } from './profile.js'

export type HumanContextOptions = {
  archiving?(source: Collection['source']): boolean
  channel(adapterId: string, live?: boolean | 'scheduled'): UserContextChannel
  profile(): Promise<Partial<UserProfile> | undefined>
}

type PersonalCheck = Pick<UserContextParamsMap['context.collect'], 'range' | 'expectedRevision'> & {
  trigger: 'manual' | 'scheduled'
}

// Abandon a wait even when an adapter ignores cancellation. Only the winning receipt may reach the store.
async function guardedRead<T>(signal: AbortSignal, read: () => Promise<T>): Promise<T> {
  signal.throwIfAborted()
  let listener: ReturnType<typeof addAbortListener> | undefined
  const stopped = new Promise<never>((_, reject) => {
    listener = addAbortListener(signal, () => reject(signal.reason))
  })
  try { return await Promise.race([read(), stopped]) }
  finally { listener?.[Symbol.dispose]() }
}

/** Concurrent readers share a page only when both the source and the collection authority match. */
export class HumanContext {
  private readonly collecting = new Map<string, Promise<UserContextResultMap['context.collect'] | undefined>>()

  private readonly topics: TopicSweep

  constructor(private readonly options: HumanContextOptions, private readonly store: ContextStore) {
    this.topics = new TopicSweep(store, (saved, anchor, channel, signal) =>
      this.collectTopic(saved.source, { anchor }, saved.revision,
        { signal, assertCurrent: async () => signal.throwIfAborted() }, channel))
  }

  changed(saved: HumanSource) {
    this.topics.changed(saved)
    this.store.people.changed(saved)
    if (!saved.continuous || !saved.enabled || saved.retention !== 'full') this.store.avatars.cancel(saved.source)
  }

  // Match the explicit collection RPC deadline. Bound the page owner, its
  // authority checks and each waiting reader separately. Neither a cancelled
  // join nor a stalled connector may retire another reader's authority.
  private async explicit<T>(caller: UserContextCaller, operation: (reader: UserContextCaller) => Promise<T>) {
    const deadline = new AbortController()
    const timer = setTimeout(() => deadline.abort(new AgentMuxError(
      'Collection timed out. Check the original source and retry the pending page.', 'CONTROL_TIMEOUT')), 60_000)
    timer.unref()
    const signal = AbortSignal.any([this.store.signal, deadline.signal, ...(caller.signal ? [caller.signal] : [])])
    try {
      signal.throwIfAborted()
      return await operation({ signal, assertCurrent: () => guardedRead(signal, () => caller.assertCurrent()) })
    } finally { clearTimeout(timer) }
  }

  async profile(sharedOnly: boolean) {
    const { displayName, about, shareWithAgents } = resolveUserProfile(await this.options.profile())
    return sharedOnly && shareWithAgents !== true ? null : { displayName, about }
  }

  async personal(input: UserContextParamsMap['context.collect'], caller: UserContextCaller,
    trigger: PersonalCheck['trigger']): Promise<UserContextResultMap['context.collect']> {
    if (trigger === 'manual') return this.explicit(caller, reader => this.readPersonal(input, reader, trigger))
    if (input.range || input.restartWindow || input.topic) sourceConflict()
    return this.readPersonal(input, caller, trigger)
  }

  private async readPersonal(input: UserContextParamsMap['context.collect'], caller: UserContextCaller,
    trigger: PersonalCheck['trigger']) {
    if (input.topic) {
      if (!input.expectedRevision) sourceConflict()
      return this.collectTopic(input.source, input.topic, input.expectedRevision, caller)
    }
    const access = this.store.sources.access(input.source)
    const current = async () => {
      await caller.assertCurrent()
      this.store.sources.access(input.source,access.generation)
    }
    const receipt = await this.collectPage(access, !!input.restartWindow, current, caller.signal, { ...input, trigger })
    await current()
    // A joined check or unconfirmed page supplies source status only.
    return receipt ?? this.store.sources.info(input.source)
  }

  // Manual import and scheduled collection authenticate the same original
  // topic. Each owns its continuation, independently of chat history.
  private async collectTopic(source: Collection['source'], topic: NonNullable<UserContextParamsMap['context.collect']['topic']>,
    expectedRevision: string, caller: UserContextCaller, scheduledChannel?: UserContextChannel) {
    caller.signal?.throwIfAborted()
    const channel = scheduledChannel ?? this.options.channel(source.adapterId)
    if (!supportsTopic(channel))
      throw new AgentMuxError('This connector does not support importing topic replies.', 'CONTROL_UNAVAILABLE')
    const request = { source, anchor: topic.anchor, expectedRevision, ...(scheduledChannel && { scheduled: true as const }) }
    const position = this.store.beginTopic(request)
    const { id, threadId } = position
    const reactions = !scheduledChannel && supportsReactions(channel) && this.store.extras.available
    const inline = reactions && channel.inlineReactions === true
    const cursor = topic.restart ? null : position.cursor
    const current = async () => {
      await caller.assertCurrent()
      this.store.topicPosition(request, position)
    }
    try {
      let response: Awaited<ReturnType<typeof channel.collectTopic>>
      try {
        const read = () => channel.collectTopic({ ...source }, { id, threadId }, cursor, current, caller.signal,
          ...(inline ? [{ reactions: true as const }] : []))
        response = await guardedRead(caller.signal ?? this.store.signal, read)
      } catch (error) {
        await current()
        if (scheduledChannel) throw error
        throw new AgentMuxError(contextCollectionIssue(error) ?? 'Topic page unavailable. Retry this topic or restart from its first page.', 'CONTROL_UNAVAILABLE')
      }
      await caller.assertCurrent()
      const page = verifiedPage(response, cursor, null, channel.capabilities)
      if (page.events.some(event => event.threadId !== threadId))
        throw new AgentMuxError('The connector returned messages outside this topic.', 'CONTROL_PROTOCOL_ERROR')
      const saved = this.store.appendTopic(request, position, page, channel.resourceKeys)
      if (page.events.length) void this.store.people.refresh(saved, page.events, channel, caller.signal,
        scheduledChannel ? 'scheduled' : 'manual')
      if (!scheduledChannel) void this.store.extras.refresh(saved, page.events, channel, inline ? response : undefined,
        caller.signal, threadId)
      return saved
    } catch (error) {
      this.store.abandonTopic(request, position, error)
      throw error
    }
  }

  collect(access: Collection, restart: boolean, current: () => Promise<void>, signal?: AbortSignal) {
    return this.explicit({ assertCurrent: current, ...(signal && { signal }) },
      reader => this.collectPage(access, restart, reader.assertCurrent, reader.signal))
  }

  private async collectPage(access: Collection, restart: boolean, current: () => Promise<void>,
    signal = this.store.signal, request?: PersonalCheck) {
    const { source } = access
    const range = request?.range
    const personal = 'generation' in access
    // Existing schedules and live grants outlive a particular adapter mount.
    const scheduled = personal && request?.trigger === 'scheduled'
    const channel = this.options.channel(source.adapterId, scheduled ? 'scheduled' : !personal || !request)
    const check = scheduled && this.store.sources.automatic(source, channel, request.expectedRevision)
    const key = (check && check.recent ? 'recent/' : '') + (personal ? access.generation : 'shared') + sourceKey(source)
    // A manual page already owns this source. A timer never adopts its window or blocks on its UI.
    if (scheduled && this.collecting.has(key)) {
      this.store.sources.delay(source, Date.now() + 5000)
      return
    }
    // Only a conditional request needs to verify the page before sharing a read.
    while (this.collecting.has(key)) {
      if (personal && request?.expectedRevision) this.store.sources.checkpoint(source, request)
      const shared = await guardedRead(signal, () => this.collecting.get(key)!.then(() => true, () => false))
      await current()
      if (shared && !restart && !range) return
    }
    const read = async (start: string | null, prior: string | null, window: ContextRange | null) => {
      const authority = personal && check ? { ...access, check } : access
      const next = this.fetchPage(channel, authority, start, prior, window, current, signal, request?.trigger === 'manual')
      this.collecting.set(key, next)
      try { return await next } finally { this.collecting.delete(key) }
    }
    if (check && check.recent) return read(check.cursor, check.cursor, null)
    const state = personal ? this.store.sources.checkpoint(source, request) : this.sharedCheckpoint(access.subscriptionId)
    const { cursor, more, issue } = state
    if (restart && (!channel.openWindow || !more || !issue))
      throw new AgentMuxError('Only a failed continuation on a windowed channel may be reopened. Inspect the original source.', 'INVALID_CONTROL_REQUEST')
    // A failed regular check can be left at its exact cursor. Never replace
    // a continuation or an existing backfill, even if its last read failed.
    if (range && (!supportsRange(channel) || more || state.range)) sourceConflict()
    const start = channel.openWindow && (cursor === null || restart || range)
      ? channel.openWindow(source,range ? null : cursor,range) : cursor
    if ((cursor === null || range) && start !== null) {
      if (personal) this.store.sources.begin(source,start,range)
      else this.store.begin(source,start)
    }
    return read(start, range ? start : cursor ?? start, range ?? state.range)
  }

  private sharedCheckpoint(id: ContextSubscription['subscriptionId']) {
    const { cursor, subscription: { more, issue } } = this.store.get(id)
    return { cursor, more, issue, range: null }
  }

  private async fetchPage(channel: UserContextChannel, access: Collection, start: string | null, prior: string | null,
    range: ContextRange | null, current: () => Promise<void>, signal: AbortSignal, explicit: boolean) {
    let authorityFailure: { error: unknown } | undefined
    const beforeRead = async () => {
      signal.throwIfAborted()
      try { await current() }
      catch (error) { authorityFailure = { error }; throw error }
    }
    let page: Awaited<ReturnType<UserContextChannel['collect']>>
    const reactions = explicit && 'generation' in access && access.retention === 'full' &&
      supportsReactions(channel) && this.store.extras.available
    const inline = reactions && channel.inlineReactions === true
    let result: typeof page
    try {
      const automatic = 'generation' in access && access.check && channel.openLiveWindow && !range &&
        !isDocumentOnlyChannel(channel.capabilities)
      const read = () => channel.collect({ ...access.source }, start, beforeRead, signal,
        ...(inline ? [{ automation: false, reactions: true as const }] :
          automatic ? [{ automation: false, preferLatest: true as const }] : []))
      result = await guardedRead(signal, read)
      page = verifiedPage(result, start, range, channel.capabilities)
    } catch (error) {
      if (authorityFailure) throw authorityFailure.error
      await current()
      const retry = error instanceof Error && 'retryAt' in error ? error.retryAt : undefined
      const retryAt = typeof retry === 'number' && Number.isSafeInteger(retry) && retry > Date.now() && retry <= 8640000000000000
        ? retry : undefined
      const issue = retryAt ? 'Channel rate limited. Retry the same page after ' + new Date(retryAt).toISOString() : contextCollectionIssue(error)
      if ('generation' in access) {
        if (access.check) {
          this.store.sources.checkFailed(access.source, access.generation, access.check, prior, issue, retryAt)
          // A failed primary page must not strand the original account's
          // independent queues after a restart. Respect provider backoff.
          if (!retryAt && access.retention === 'full' && !isDocumentOnlyChannel(channel.capabilities)) {
            const saved = this.store.sources.info(access.source)
            if (saved.enabled && saved.continuous && saved.retention === 'full') {
              void this.store.people.resume(saved, channel)
              if (supportsTopic(channel)) this.topics.wake(saved, channel, [], access.generation)
            }
          }
        } else this.store.sources.commit(access.source, prior, undefined, issue, retryAt)
      } else this.store.fail(access.source,prior,issue)
      return
    }
    await current()
    const saved = this.store.append(access,prior,page,channel.resourceKeys)
    // An opted-in archive already downloads the original. Visible previews
    // can derive their pixels from it instead of prefetching the same file twice.
    if (saved?.page.written && 'generation' in access && access.check && !this.options.archiving?.(access.source))
      cacheCollectedImages(this.store, channel, saved, page.events, access.generation)
    if (saved && !isDocumentOnlyChannel(channel.capabilities)) {
      if ('generation' in access && access.check && saved.continuous && saved.retention === 'full') {
        // Even an empty page can make progress on previously saved authors and threads.
        if (channel.conversationProfile) void this.store.avatars.background(saved, channel, access.generation)
        void this.store.people.refresh(saved, page.events, channel, signal, 'scheduled')
        if (supportsTopic(channel)) this.topics.wake(saved, channel, page.events, access.generation)
      } else if (page.events.length || explicit && !range) {
        void this.store.people.refresh(saved, page.events, explicit ? channel : undefined, signal)
      }
    }
    if (saved && explicit && (page.events.length || !range))
      void this.store.extras.refresh(saved, page.events, channel, inline ? result : undefined, signal)
    return saved
  }
}

export function verifiedPage(result:Awaited<ReturnType<UserContextChannel['collect']>>,start: string | null,
  range: ContextRange | null, capabilities: UserContextChannel['capabilities']) {
  if (!result.cursor || typeof result.cursor !== 'string' || typeof result.more !== 'boolean' ||
      (result.more && result.cursor === start) || !Array.isArray(result.events) || result.events.length > 50)
    throw new AgentMuxError('Invalid channel page. The previous cursor is retained.', 'CONTROL_PROTOCOL_ERROR')
  // Classification is all-or-nothing. Established edits and tombstones still
  // carry a usable native version when that optional observation failed.
  const events = result.automationIssue
    ? result.events.map(({automationEvent:_, automationKey:_key, ...event})=>parseContextSignal(event))
    : result.events.map(parseContextSignal)
  if (isDocumentOnlyChannel(capabilities) && events.some(event => event.kind !== 'document'))
    throw new AgentMuxError('Expected document metadata. The previous cursor is retained.', 'CONTROL_PROTOCOL_ERROR')
  if (range && events.some(event => event.at < range.from || event.at >= range.to)) sourceConflict()
  return { cursor: result.cursor, more: result.more, events }
}
