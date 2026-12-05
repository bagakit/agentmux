import type { ComposerDocument } from './composer-document.js'

/** One native composition. An external replacement owns its value until the DOM finishes composing. */
export class ComposerPreedit {
  private base: string
  private readonly before: string
  private readonly after: string
  private external: string | undefined
  text = ''

  constructor(draft: ComposerDocument, from: number, to: number) {
    this.base = draft.text
    this.before = draft.text.slice(0, draft.offsetAt(from))
    this.after = draft.text.slice(draft.offsetAt(to))
  }

  observe(value: string) {
    this.external = value === this.base ? undefined : value
  }

  /** Keep normal preedit writeback until a competing draft arrives. Never overwrite it with partial IME text. */
  publish(value: string): boolean {
    if (this.external !== undefined) return false
    this.base = value
    return true
  }

  // Only a verbatim, nonempty original prefix proves an append. Never splice an unrelated replacement.
  get pending() {
    if (this.external === undefined) return
    return this.base && this.external.startsWith(this.base)
      ? { kind: 'append' as const, suffix: this.external.slice(this.base.length) }
      : { kind: 'replace' as const }
  }

  interrupted() {
    const pending = this.pending
    if (!this.text || pending?.kind === 'replace') return
    return { base: this.external ?? this.base, draft: this.before + this.text + this.after + (pending?.suffix ?? '') }
  }
}
