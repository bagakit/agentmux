import { useCallback, useEffect, useRef, useState } from 'react'
import { consumeAgentInputMailboxEntry, parseAgentInputMailboxPage,
  type AgentInputMailboxItem, type AgentInputMailboxPage, type AgentInputMailboxRead } from '@agentmux/core/agent-input-mailbox'
import type { JsonReadAssembly } from '@agentmux/core/conversation'
import { conversationRevision } from '@agentmux/core/conversation'
import { agentPromptInputId, type AgentPromptInputKey } from '@agentmux/core/prompt-condition'

export type InputMailboxRead = (input: AgentInputMailboxRead, signal: AbortSignal) => Promise<AgentInputMailboxPage>
export const inputMailboxKey = (hostId: string, key: AgentPromptInputKey) =>
  JSON.stringify([hostId, key.agentSessionId, key.expectedRun.runId, key.kind, agentPromptInputId(key)])
export const inputMailboxItemKey = (hostId: string, item: AgentInputMailboxItem) =>
  inputMailboxKey(hostId, item.kind === 'controlled' ? item.intent.key : item.key)
export function inputMailboxReadFailure(item: AgentInputMailboxItem) {
  if (item.failure) return 'record'
  return item.kind === 'controlled' && item.receipt?.admissionFailure ? 'admission' : null
}

function hasConfirmedInputResult(item: AgentInputMailboxItem) {
  const receipt = item.kind === 'controlled' ? item.receipt : null
  return receipt?.persistence === 'confirmed' && receipt.status !== 'unknown' && receipt.status !== 'waiting'
}

type Window = { scope: string; items: readonly AgentInputMailboxItem[]; failures: readonly AgentInputMailboxItem[]; page: AgentInputMailboxPage | null; loading: boolean; error: string | null }
const empty = (scope: string): Window => ({ scope, items: [], failures: [], page: null, loading: false, error: null })
const sameSource = (a: AgentInputMailboxPage, b: AgentInputMailboxPage) => a.queueId === b.queueId && a.cut.incarnation === b.cut.incarnation
const sameCut = (a: AgentInputMailboxPage, b: AgentInputMailboxPage) => sameSource(a,b) && a.cut.throughSequence === b.cut.throughSequence
function immutableContent(item: AgentInputMailboxItem): string | null {
  if (item.kind === 'controlled') return conversationRevision({ kind: item.kind, intent: item.intent,
    message: item.message, sourceChannel: item.sourceChannel, sourceDevice: item.sourceDevice })
  const intent = item.record?.admission?.intent, launch = item.record?.launch
  return intent || launch ? conversationRevision({ kind: item.kind, prompt: intent?.prompt ?? launch?.prompt, message: intent?.message ?? launch?.message }) : null
}

type Slot = { sequence: number; item: AgentInputMailboxItem }

/** One mounted reader owns the index. Only immutable array snapshots reach
 * React. Validate the whole page before changing either the index or a row. */
class MailboxWindow {
  private readonly byKey = new Map<string, Slot>()
  private readonly order: Slot[] = []
  private readonly failed = new Map<string, AgentInputMailboxItem>()
  private items: readonly AgentInputMailboxItem[] = []
  private failures: readonly AgentInputMailboxItem[] = []

  private position(sequence: number): number {
    let first = 0, end = this.order.length
    while (first < end) {
      const mid = Math.floor((first + end) / 2)
      if (this.order[mid]!.sequence > sequence) first = mid + 1
      else end = mid
    }
    return first
  }

  merge(hostId: string, accepted: AgentInputMailboxItem[]) {
    const updates = new Map<string, AgentInputMailboxItem>()
    const observations = new Map<string, AgentInputMailboxItem>()
    for (const item of accepted) {
      const key = inputMailboxItemKey(hostId, item)
      const old = updates.get(key) ?? this.byKey.get(key)?.item
      observations.set(key, item)
      if (old) {
        if (old.sequence !== item.sequence) throw new Error('原输入的登记位置已变化；原窗口保留。')
        // A legacy receipt read may fail without returning its recorded body.
        if (item.kind === 'submission' && old.kind === 'submission' && item.failure && !item.record) continue
        if (JSON.stringify(old) === JSON.stringify(item)) continue
        const oldContent = immutableContent(old), nextContent = immutableContent(item)
        if (item.failure && nextContent === null || oldContent !== null && oldContent !== nextContent) {
          throw new Error(`这条原输入的不可变内容身份未确认；此前读取窗口保留。${item.failure ? '\n' + JSON.stringify(item.failure) : ''}`)
        }
        const failure = inputMailboxReadFailure(item)
        if (failure === 'record' || failure === 'admission' && hasConfirmedInputResult(old)) continue
      }
      updates.set(key, item)
    }

    if (updates.size) {
      const next = this.items.slice()
      const added: Slot[] = []
      for (const [key, item] of updates) {
        const prior = this.byKey.get(key)
        if (prior) {
          const position = this.order.indexOf(prior, this.position(prior.sequence))
          prior.item = item
          next[position] = item
        } else {
          const slot = { sequence: item.sequence, item }
          this.byKey.set(key, slot)
          added.push(slot)
        }
      }
      // Older pages append, fresh pages prepend. A refresh may also leave
      // gaps filled by subsequent cursor reads. Splice each new run once.
      added.sort((a, b) => b.sequence - a.sequence)
      for (let start = 0; start < added.length;) {
        const position = this.position(added[start]!.sequence)
        const boundary = this.order[position]?.sequence ?? 0
        let end = start + 1
        while (end < added.length && added[end]!.sequence > boundary) end++
        const run = added.slice(start, end)
        this.order.splice(position, 0, ...run)
        next.splice(position, 0, ...run.map(slot => slot.item))
        start = end
      }
      this.items = next
    }

    let changed = false
    for (const [key, item] of observations) {
      if (!inputMailboxReadFailure(item)) {
        if (this.failed.delete(key)) changed = true
      } else if (JSON.stringify(this.failed.get(key)) !== JSON.stringify(item)) {
        this.failed.set(key, item)
        changed = true
      }
    }
    if (changed) this.failures = [...this.failed.values()]
    return { items: this.items, failures: this.failures }
  }
}

/** One visible consumer's bounded read window. Original input and editor intents stay with their owners. */
export function useAgentInputMailbox({ hostId, agentSessionId, enabled, read }: {
  hostId: string; agentSessionId: string; enabled: boolean; read: InputMailboxRead
}) {
  const scope = JSON.stringify([hostId, agentSessionId])
  const [state, setState] = useState<Window>(() => empty(scope))
  const reader = useRef<{ scope: string; window: MailboxWindow; page: AgentInputMailboxPage | null } | null>(null)
  const current = useRef({ scope, read, enabled, generation: 0 }); Object.assign(current.current, { scope, read, enabled })
  const active = useRef<AbortController | null>(null)
  const load = useCallback(async (earlier = false) => {
    if (!current.current.enabled || current.current.scope !== scope || current.current.read !== read) return
    const previous = reader.current?.scope === scope ? reader.current : { scope, window: new MailboxWindow(), page: null }
    if (earlier && !previous.page?.nextCursor) return
    active.current?.abort()
    const controller = new AbortController(); active.current = controller
    const generation = ++current.current.generation
    const matches = () => !controller.signal.aborted && current.current.enabled && current.current.scope === scope && current.current.read === read && current.current.generation === generation
    setState(value => value.scope === scope ? { ...value, loading: true, error: null } : { ...empty(scope), loading: true })
    try {
      let cursor = earlier ? previous.page!.nextCursor! : undefined, first: AgentInputMailboxPage | null = null
      let last: AgentInputMailboxPage | null = null, pending: JsonReadAssembly | undefined
      const accepted: AgentInputMailboxItem[] = [], cursors = new Set<string>()
      // Complete only this page's original byte fragments; never scan the remaining journal.
      do {
        const request = { agentSessionId, limit: 25, maxBytes: 128 * 1024, ...(cursor ? { cursor } : {}) }
        const result = await read(request, controller.signal)
        if (!matches()) return
        const page = parseAgentInputMailboxPage(result, request)
        if (first && !sameCut(first, page) || earlier && previous.page && !sameCut(previous.page, page) ||
            !earlier && previous.page && (!sameSource(previous.page, page) || page.cut.throughSequence < previous.page.cut.throughSequence)) {
          throw new Error('原发送信箱的来源或读取位置已变化；原窗口保留，请重新打开原来源。')
        }
        first ??= page; last = page
        for (const entry of page.items) {
          const result = consumeAgentInputMailboxEntry({ hostId, page, entry, ...(pending ? { pending } : {}) })
          if (result.kind === 'pending') pending = result.pending
          else { accepted.push(result.value); pending = undefined }
        }
        if (pending) {
          if (!page.nextCursor || cursors.has(page.nextCursor)) throw new Error('原消息片段未完整读取；原记录保留。')
          cursors.add(page.nextCursor); cursor = page.nextCursor
        }
      } while (pending)
      if (!matches() || !last) return
      const records = previous.window.merge(hostId, accepted)
      reader.current = { scope, window: previous.window, page: last }
      setState({ scope, ...records, page: last, loading: false, error: null })
    } catch (error) {
      if (matches()) setState(value => ({ ...(value.scope === scope ? value : empty(scope)), loading: false,
        error: error instanceof Error ? error.message : String(error) }))
    }
  }, [scope, hostId, agentSessionId, read])
  useEffect(() => {
    if (reader.current?.scope !== scope) reader.current = null
    if (enabled) void load()
    return () => { ++current.current.generation; active.current?.abort() }
  }, [scope, read, enabled, load])
  const visible = state.scope === scope ? state : empty(scope)
  return { ...visible, refresh: load, loadEarlier: () => load(true), hasMore: Boolean(visible.page?.nextCursor) }
}
