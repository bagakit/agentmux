import { useEffect, useMemo, useSyncExternalStore } from 'react'
import type { AgentMuxQuestionAnswer } from '@agentmux/core'
import { attentionQuestionDraftAddress, type AttentionQuestionDraftOwner } from '../../../shared/attention-question-draft'
import { api } from './api'

type DraftSnapshot = {
  answers: ReadonlyMap<string, AgentMuxQuestionAnswer>
  changedVersion: boolean
  restored: boolean
  issue: 'read' | 'write' | null
}

const empty: DraftSnapshot = { answers: new Map(), changedVersion: false, restored: false, issue: null }
const entries = new Map<string, AttentionQuestionDraftEntry>()
const dirtyEntries = new Set<AttentionQuestionDraftEntry>()
const emptySnapshot = () => empty
const emptySubscribe = () => () => {}

class AttentionQuestionDraftEntry {
  private snapshot = empty
  private readonly listeners = new Set<() => void>()
  private readonly edits = new Map<string, AgentMuxQuestionAnswer>()
  private loaded = false
  private reading: Promise<void> | undefined
  private writing: Promise<void> | undefined
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly owner: AttentionQuestionDraftOwner, private readonly key: string) {}

  get = () => this.snapshot
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    entries.set(this.key, this)
    return () => {
      this.listeners.delete(listener)
      if (!this.listeners.size && this.edits.size && !this.snapshot.issue) void this.flush().catch(() => {})
      this.release()
    }
  }

  private release() {
    if (!this.listeners.size && !this.edits.size && !this.reading && !this.writing && entries.get(this.key) === this) entries.delete(this.key)
  }

  private publish(value: DraftSnapshot) {
    this.snapshot = value
    for (const listener of this.listeners) listener()
  }

  private mergedAnswers(original: AgentMuxQuestionAnswer[]) {
    return new Map([...original.map(answer => [answer.questionId, answer] as const), ...this.edits])
  }

  load(): Promise<void> {
    if (this.loaded) return Promise.resolve()
    if (this.reading) return this.reading
    const reading = Promise.resolve().then(async () => {
      try {
        const { answers, changedVersion } = await api.ui.readAttentionQuestionDraft(this.owner)
        this.loaded = true
        // A local edit can win the race with the initial read. Only describe answers actually restored.
        const restored = answers.some(answer => !this.edits.has(answer.questionId) &&
          (answer.optionId !== undefined || Boolean(answer.text)))
        this.publish({ answers: this.mergedAnswers(answers), changedVersion, restored, issue: null })
      } catch (error) {
        this.publish({ ...this.snapshot, issue: 'read' })
        throw error
      }
    })
    this.reading = reading.finally(() => { this.reading = undefined; this.release() })
    return this.reading
  }

  edit = (answer: AgentMuxQuestionAnswer) => {
    this.edits.set(answer.questionId, answer)
    dirtyEntries.add(this)
    this.publish({ ...this.snapshot, restored: false, answers: new Map(this.snapshot.answers).set(answer.questionId, answer) })
    if (!this.timer && !this.writing && !this.snapshot.issue) {
      this.timer = setTimeout(() => { void this.flush().catch(() => {}) }, 180)
    }
  }

  flush = (): Promise<void> => {
    if (this.writing) return this.writing
    clearTimeout(this.timer)
    this.timer = undefined
    const writing = this.load().then(async () => {
      while (this.edits.size) {
        const delta = [...this.edits.values()]
        try {
          const answers = await api.ui.editAttentionQuestionDraft(this.owner, delta)
          for (const answer of delta) {
            if (this.edits.get(answer.questionId) === answer) this.edits.delete(answer.questionId)
          }
          this.publish({ ...this.snapshot, answers: this.mergedAnswers(answers), issue: null })
        } catch (error) {
          this.publish({ ...this.snapshot, issue: 'write' })
          throw error
        }
      }
      dirtyEntries.delete(this)
    })
    this.writing = writing.finally(() => { this.writing = undefined; this.release() })
    return this.writing
  }
}

export function useAttentionQuestionDraft(owner: AttentionQuestionDraftOwner | undefined) {
  const key = useMemo(() => {
    if (!owner) return undefined
    const { original, version } = attentionQuestionDraftAddress(owner)
    return original + version
  }, [owner])
  const entry = useMemo(() => {
    if (!key || !owner) return undefined
    const existing = entries.get(key)
    if (existing) return existing
    const created = new AttentionQuestionDraftEntry(owner, key)
    entries.set(key, created)
    return created
  }, [key, owner])
  const snapshot = useSyncExternalStore(entry?.subscribe ?? emptySubscribe, entry?.get ?? emptySnapshot)
  useEffect(() => { void entry?.load().catch(() => {}) }, [entry])
  return { key, entry, ...snapshot }
}

export const attentionQuestionDraftsPending = () => dirtyEntries.size > 0

export async function checkpointAttentionQuestionDrafts(): Promise<void> {
  const results = await Promise.allSettled([...dirtyEntries].map(entry => entry.flush()))
  const failed = results.find(result => result.status === 'rejected')
  if (failed) throw failed.reason
}
