import { automationRuleKey, normalizeAutomationTitle, type AutomationParamsMap, type Row } from '@agentmux/automation'
import { AgentMuxError, continuousProgressRequestDigest as digest, type ContinuousProgressLoop } from '@agentmux/core'
import type { ContinuousProgressLoopStore } from './continuous-progress-loop-store.js'

type Rename = AutomationParamsMap['automation.rename']

// Keep current public names separate from executable rules. A retry needs only
// the original actor and intent digest, never a history of names or messages.
const schema = `
  CREATE TABLE IF NOT EXISTS automation_titles (ref TEXT PRIMARY KEY, title TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS automation_renames (operation TEXT PRIMARY KEY, actor TEXT NOT NULL, request TEXT NOT NULL);`

/** One lazy index per original arrangement writer, shared by all its catalogs. */
export class AutomationTitles {
  private index: Promise<Map<string, string>> | undefined
  constructor(private readonly store: ContinuousProgressLoopStore) {}

  clear() { this.index = undefined }

  async read(): Promise<ReadonlyMap<string, string>> {
    const load = this.index ??= this.store.readReceipt(db => {
      const titles = new Map<string, string>()
      if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='automation_titles'").get()) {
        for (const { ref, title } of db.prepare('SELECT ref,title FROM automation_titles').iterate()) {
          if (typeof ref !== 'string' || typeof title !== 'string' || normalizeAutomationTitle(title) !== title)
            throw new AgentMuxError('The saved Automation names are unconfirmed.', 'CONTROL_UNAVAILABLE')
          titles.set(ref, title)
        }
      }
      return titles
    }).then(index => index ?? new Map<string, string>())
    try { return await load }
    catch (error) {
      if (this.index === load) this.clear()
      throw error
    }
  }

  async rename(actor: string, { ref, basis, expectedTitle, title, operationId }: Rename,
    current: (saved: (id: string) => ContinuousProgressLoop | undefined) => Row | undefined, authorize: () => Promise<void>) {
    if (ref.hostId !== 'local') throw new AgentMuxError('Rename on the original Host.', 'CONTROL_PERMISSION_DENIED')
    if (normalizeAutomationTitle(title) !== title) throw new AgentMuxError('Choose a public name.', 'INVALID_CONTROL_REQUEST')
    const key = automationRuleKey(ref)
    const request = digest([key, basis, expectedTitle, title])
    let changed = false
    try {
      await this.store.writeBatch(db => {
        db.exec(schema)
        const prior = db.prepare('SELECT actor, request FROM automation_renames WHERE operation=?').get(operationId)
        if (prior) {
          if (prior.actor !== actor) throw new AgentMuxError('Only the original user can retry this rename.', 'CONTROL_PERMISSION_DENIED')
          if (prior.request !== request) throw new AgentMuxError('This operation ID already identifies another rename.', 'CONTROL_REQUEST_CONFLICT')
          return
        }
        const row = current(id => this.store.readArrangement(db, id))
        const saved = db.prepare('SELECT title FROM automation_titles WHERE ref=?').get(key)
        if (!row || automationRuleKey(row.ref) !== key || row.basis !== basis || (saved?.title ?? row.title) !== expectedTitle)
          throw new AgentMuxError('This rule or its name changed. Refresh Automation before renaming it.', 'SCHEDULE_REVISION_CONFLICT')
        db.prepare('INSERT INTO automation_titles VALUES (?, ?) ON CONFLICT(ref) DO UPDATE SET title=excluded.title').run(key, title)
        db.prepare('INSERT INTO automation_renames VALUES (?, ?, ?)').run(operationId, actor, request)
        changed = true
      }, authorize)
      if (changed && this.index) (await this.index).set(key, title)
    } catch (error) {
      // An interrupted commit may already be durable. Never serve a stale cache.
      if (changed) this.clear()
      throw error
    }
    return { ref, basis, title, operationId }
  }
}
