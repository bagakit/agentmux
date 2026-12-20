import { mintObjectId } from '@agentmux/core/object-id'
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { sideQuestionDraftKey, type SavedSideQuestionDraft, type SideQuestionDraft, type SideQuestionDraftOwner } from '../../../shared/side-question-draft'
import { api } from './api'

const saveDelayMs = 200
type Snapshot = { draft: SideQuestionDraft | null; issue: string | null }
const empty: Snapshot = { draft: null, issue: null }
const entries = new Map<string, SideQuestionDraftEntry>()
const dirty = new Set<SideQuestionDraftEntry>()

function sameDraft(a: SideQuestionDraft | null, b: SideQuestionDraft | null): boolean {
  return a === b || Boolean(a && b && a.operationId === b.operationId && a.messageId === b.messageId &&
    a.quote === b.quote && a.question === b.question && a.started === b.started &&
    a.source.agentSessionId === b.source.agentSessionId && a.source.expectedRun.runId === b.source.expectedRun.runId &&
    a.source.expectedNativeHandle.providerId === b.source.expectedNativeHandle.providerId &&
    a.source.expectedNativeHandle.sessionId === b.source.expectedNativeHandle.sessionId &&
    a.source.expectedNativeHandle.transcriptPath === b.source.expectedNativeHandle.transcriptPath)
}

class SideQuestionDraftEntry {
  private snapshot = empty
  private saved: SavedSideQuestionDraft | null | undefined
  private attempted: { value: SavedSideQuestionDraft | null; begin: boolean } | null = null
  private read: Promise<void> | undefined
  private write: Promise<void> | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private listeners = new Set<() => void>()

  constructor(readonly owner: SideQuestionDraftOwner, private readonly key: string) {}

  get = () => this.snapshot
  subscribe = (notify: () => void) => {
    this.listeners.add(notify)
    entries.set(this.key, this)
    return () => { this.listeners.delete(notify); this.release() }
  }

  private release() {
    if (!this.listeners.size && !dirty.has(this) && entries.get(this.key) === this) entries.delete(this.key)
  }

  private publish(next: Snapshot) {
    this.snapshot = next
    for (const notify of this.listeners) notify()
  }

  private fail(cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause)
    this.publish({ ...this.snapshot, issue: `侧问草稿的保存尚未确认。当前内容已保留。${detail}` })
  }

  load(retry = false): Promise<void> {
    if (this.read) return this.read
    if (this.snapshot.issue ? !retry : this.saved !== undefined) return Promise.resolve()
    const reading = (async () => {
      try {
        const original = await api.ui.readSideQuestionDraft(this.owner)
        const draft = this.snapshot.draft
        const foundAttempt = this.attempted !== null && (original?.revision ?? null) === (this.attempted.value?.revision ?? null)
        const originalUnchanged = (original?.revision ?? null) === (this.saved?.revision ?? null)
        if (!dirty.has(this) || foundAttempt && this.attempted?.begin) {
          this.publish({ draft: original?.draft ?? null, issue: null })
        } else if (originalUnchanged || foundAttempt) {
          this.publish({ draft: this.attempted?.begin ? this.saved?.draft ?? null : draft, issue: null })
        } else {
          throw new Error('原位置已有另一份已保存的草稿。请处理原草稿后再重试。')
        }
        this.saved = original
        this.attempted = null
        this.refreshDirty()
      } catch (cause) { this.fail(cause) }
    })()
    this.read = reading
    void reading.finally(() => { this.read = undefined; this.release() })
    return reading
  }

  private refreshDirty() {
    if (sameDraft(this.snapshot.draft, this.saved?.draft ?? null) && !this.attempted) dirty.delete(this)
    else dirty.add(this)
  }

  edit(draft: SideQuestionDraft | null) {
    if (sameDraft(draft, this.snapshot.draft)) return
    this.publish({ ...this.snapshot, draft })
    this.refreshDirty()
    if (!this.timer && dirty.has(this) && !this.snapshot.issue) {
      this.timer = setTimeout(() => { void this.flush().catch(() => {}) }, saveDelayMs)
    }
  }

  async start(reviewed: SideQuestionDraft) {
    await this.flush()
    const original = this.snapshot.draft
    if (!original || original.started || !sameDraft(original, reviewed)) throw new Error('请重新核对原侧问及问题。')
    this.publish({ draft: { ...original, started: true }, issue: null })
    dirty.add(this)
    await this.flush(true)
    return () => {
      if (this.snapshot.draft?.operationId === original.operationId) this.edit(original)
    }
  }

  async retry() {
    if (this.write) return this.write
    await this.load(true)
    await this.flush()
  }

  async flush(begin = false): Promise<void> {
    if (this.write) return this.write
    if (!dirty.has(this)) return
    const saving = this.save(begin)
    this.write = saving
    try { await saving } finally { this.write = undefined; this.release() }
  }

  private async save(begin: boolean) {
    clearTimeout(this.timer)
    this.timer = undefined
    if (this.saved === undefined && !this.snapshot.issue) await this.load()
    if (this.snapshot.issue || this.saved === undefined) throw new Error(this.snapshot.issue ?? '原侧问草稿尚未读回。')
    try {
      while (dirty.has(this)) {
        const draft = this.snapshot.draft
        const value = draft === null ? null : { revision: mintObjectId(), draft }
        this.attempted = { value, begin }
        const revision = await api.ui.writeSideQuestionDraft(this.owner, this.saved?.revision ?? null, value)
        if (revision !== (value?.revision ?? null)) throw new Error('保存回执未确认本次侧问草稿。')
        this.saved = value
        this.attempted = null
        this.refreshDirty()
      }
    } catch (cause) { this.fail(cause); throw cause }
  }
}

const missingSnapshot = () => empty
const missingSubscribe = () => () => {}

export function useSideQuestionDraft(owner: SideQuestionDraftOwner | undefined, active: boolean) {
  const key = active && owner ? sideQuestionDraftKey(owner) : undefined
  const entry = useMemo(() => {
    if (!key || !owner) return null
    const existing = entries.get(key)
    if (existing) return existing
    const created = new SideQuestionDraftEntry(owner, key)
    entries.set(key, created)
    return created
  }, [key])
  const snapshot = useSyncExternalStore(entry?.subscribe ?? missingSubscribe, entry?.get ?? missingSnapshot)
  useEffect(() => { if (active) void entry?.load() }, [active, entry])
  return { entry, ...snapshot }
}

export const sideQuestionDraftsPending = () => dirty.size > 0

/** Only pending edits participate in the existing controlled Desktop shutdown. */
export async function checkpointSideQuestionDrafts(): Promise<void> {
  const saves = await Promise.allSettled([...dirty].map(entry => entry.retry()))
  const failed = saves.find(result => result.status === 'rejected')
  if (failed) throw failed.reason
}
