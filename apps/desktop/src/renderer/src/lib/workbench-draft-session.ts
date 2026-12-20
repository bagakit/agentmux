import { createBatchedPersistentStorage } from './persisted-ui-writer.js'

type DraftSnapshot<Draft> = { draft: Draft | null; issue: string | null; busy: 'saving' | 'checking' | null }

// Keep the shared editor contract independent of the private persistence queue.
export interface DraftSession<Draft> {
  readonly key: string
  get(): DraftSnapshot<Draft>
  subscribe(listener: () => void): () => void
  openEditor(): void
  closeEditor(): void
  load(): Promise<void>
  begin(busy: NonNullable<DraftSnapshot<Draft>['busy']>): boolean
  end(): void
  edit(draft: Draft | null): void
  retry(): Promise<void>
  checkpoint(): Promise<void>
  clear(): Promise<boolean>
}

/** A private Workbench row, keyed by an editor's exact owner. Native writes
 * compare revisions. Failed replies are reconciled before another edit. */
export function createWorkbenchDraftSessions<Draft, Port>(
  read: (port: Port, key: string) => Promise<{ revision: string; draft: Draft } | null>,
  write: (port: Port, key: string, expected: string | null, next: { revision: string; draft: Draft } | null) => Promise<string | null>
): {
  Session: new (key: string, port: Port) => DraftSession<Draft>
  open(key: string, port: Port): DraftSession<Draft>
  checkpointAll(): Promise<void>
  pending(): boolean
} {
  type Saved = { revision: string; draft: Draft }
  type Value = Draft | null
  type Snapshot = DraftSnapshot<Draft>
  const sessions = new Map<string, Session>()
  const dirty = new Set<Session>()

  /** Only mounted or unresolved rows stay live. The original native row owns recovery across processes. */
  function open(key: string, port: Port) {
    return sessions.get(key) ?? new Session(key, port)
  }

  class Session {
    private state: Snapshot = { draft: null, issue: null, busy: null }
    private listeners = new Set<() => void>()
    private saved: Saved | null | undefined
    private attempted: Saved | null | undefined
    private loading: Promise<void> | undefined
    private conflict = false
    private openedWithoutRead = false
    private attempt = 0
    private batch = createBatchedPersistentStorage<Value>({
      getItem: () => null,
      removeItem: () => this.persist(null),
      writeProjection: (_, value) => this.persist(value.state)
    }, undefined, cause => this.fail(cause))

    constructor(readonly key: string, private readonly port: Port) {}

    get = () => this.state
    subscribe = (listener: () => void) => {
      this.listeners.add(listener)
      sessions.set(this.key, this)
      return () => { this.listeners.delete(listener); this.release() }
    }

    private release() {
      if (!this.listeners.size && !dirty.has(this) && !this.state.busy && sessions.get(this.key) === this) sessions.delete(this.key)
    }

    private publish(patch: Partial<Snapshot>) {
      this.state = { ...this.state, ...patch }
      for (const listener of this.listeners) listener()
    }

    private fail(error: unknown) {
      this.publish({ issue: 'Local draft not confirmed. ' + (error instanceof Error ? error.message : String(error)) })
    }

    // An editor may open before its original row can be observed. Starting
    // fresh must not bind later typed input to a delayed, unrelated identity.
    openEditor() { this.openedWithoutRead = this.saved === undefined }

    closeEditor() {
      this.openedWithoutRead = false
      if (this.conflict && !dirty.has(this)) {
        this.conflict = false
        this.saved = undefined
        void this.load()
      }
    }

    async load(): Promise<void> {
      if (this.loading) return this.loading
      if (this.saved !== undefined) return
      this.loading = Promise.resolve().then(() => read(this.port, this.key)).then(saved => {
        // A late first read can hydrate a pristine editor only.
        this.saved = saved
        if (saved && (this.openedWithoutRead || dirty.has(this))) {
          this.conflict = true
          throw new Error('Another saved draft is here. Copy your edits, then discard this local edit to reopen the saved draft.')
        }
        this.publish({ issue: null, ...(!dirty.has(this) && saved ? { draft: saved.draft } : {}) })
      }).catch(cause => this.fail(cause)).finally(() => { this.loading = undefined })
      return this.loading
    }

    begin(busy: NonNullable<Snapshot['busy']>) {
      if (this.state.busy) return false
      this.publish({ busy })
      return true
    }

    end() { this.publish({ busy: null }); this.release() }

    edit(draft: Value) {
      this.publish({ draft })
      dirty.add(this)
      this.batch.storage.setItem(this.key, { state: draft })
    }

    private async persist(draft: Value): Promise<void> {
      const attempt = ++this.attempt
      await this.load()
      if (this.attempt !== attempt) return
      // Discarding an in-memory conflict must leave the other author's row intact.
      if (draft === null && this.conflict) {
        this.conflict = false
        this.saved = undefined
        this.attempted = undefined
        if (this.state.draft === null) {
          dirty.delete(this)
          await this.load()
          this.release()
        }
        return
      }
      if (this.conflict) throw new Error('This draft changed elsewhere. Copy your edits before discarding the local edit.')
      if (this.saved === undefined) throw new Error(this.state.issue ?? 'The original draft is not yet readable.')
      if (this.attempted !== undefined) {
        const observed = await read(this.port, this.key)
        if (this.attempt !== attempt) return
        if ((observed?.revision ?? null) === (this.attempted?.revision ?? null)) this.saved = observed
        else if (observed?.revision !== this.saved?.revision) {
          this.conflict = true
          if (draft === null) return this.persist(null)
          throw new Error('This draft changed in another view. Its saved text is retained.')
        }
        this.attempted = undefined
      }
      if (JSON.stringify(this.saved?.draft ?? null) !== JSON.stringify(draft)) {
        const value = draft ? { revision: crypto.randomUUID(), draft } : null
        this.attempted = value
        const revision = await write(this.port, this.key, this.saved?.revision ?? null, value)
        if (this.attempt !== attempt) return
        if (this.attempted !== value || revision !== (value?.revision ?? null)) throw new Error('The original draft write is unconfirmed.')
        this.saved = value
        this.attempted = undefined
      }
      if (this.state.draft === draft) dirty.delete(this)
      if (this.state.issue) this.publish({ issue: null })
      this.release()
    }

    async retry() {
      if (!dirty.has(this)) return this.load()
      try { await this.batch.flush() } catch (error) { this.fail(error); throw error }
    }

    async checkpoint() {
      await this.batch.checkpoint(this.key, { state: this.state.draft })
    }

    /** Delete only after durable confirmation. Text typed during deletion remains a pending replacement. */
    async clear() {
      const current = this.state.draft
      if (!current && !dirty.has(this)) return true
      await this.batch.checkpoint(this.key, { state: null })
      if (this.state.draft !== current) return false
      dirty.delete(this)
      this.publish({ draft: null, issue: null })
      this.release()
      return true
    }
  }

  async function checkpointAll() {
    const results = await Promise.allSettled([...dirty].map(session => session.retry()))
    const failed = results.find(result => result.status === 'rejected')
    if (failed) throw failed.reason
  }
  return { Session, open, checkpointAll, pending: () => dirty.size > 0 }
}
