import type { DatabaseSync } from 'node:sqlite'
import { automationRuleKey, normalizeAutomationTitle, type AutomationParamsMap, type AutomationResultMap } from '@agentmux/automation'
import { AgentMuxError, continuousProgressRequestDigest as digest } from '@agentmux/core'
import type { AutomationCatalog } from './automation-catalog.js'
import { automationNameSuggestion } from './automation-default-name.js'
import { automationTitleKey } from './automation-titles.js'
import type { ContinuousProgressLoopStore } from './continuous-progress-loop-store.js'

type Selection = AutomationParamsMap['automation.naming.preview']['items'][number]
type Preview = AutomationResultMap['automation.naming.preview']['items'][number]
type Change = AutomationParamsMap['automation.naming.apply' | 'automation.naming.undo']['items'][number]
type Receipt = AutomationResultMap['automation.naming.apply']['items'][number]
type Context = {
  actor: string
  store: ContinuousProgressLoopStore
  catalog: AutomationCatalog
  now: () => number
  name: (id: string) => string | undefined
  prepare: () => Promise<void>
}

// Read just the selected metadata. Older databases may not have any title
// tables yet. A preview must not initialize or migrate the arrangement store.
function inspect({ actor, store, catalog, name, now }: Context, db?: DatabaseSync, writing = false) {
  const exists = db?.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?")
  const titles = exists?.get('automation_titles') && db?.prepare('SELECT title FROM automation_titles WHERE ref=?')
  const applications = exists?.get('automation_title_applications') && db?.prepare(`
    SELECT a.operation, a.basis, r.actor FROM automation_title_applications a
    JOIN automation_renames r ON r.operation=a.operation WHERE a.ref=?`)
  const saved = writing && db ? (id: string) => store.readArrangement(db, id) : undefined
  const asOf = now()
  return ({ ref, basis, expectedTitle }: Selection): Preview => {
    const target = { ref, basis, expectedTitle }
    if (ref.kind === 'recording' || ref.kind === 'event') return { ...target, status: 'protected' }
    const key = automationRuleKey(ref)
    const titleKey = automationTitleKey(ref)
    const override = titles?.get(titleKey) ?? (titleKey === key ? undefined : titles?.get(key))
    const application = override && applications?.get(titleKey)
    const undoable = application?.actor === actor && application.basis === basis
    let current
    try {
      current = catalog.currentTiming(ref, asOf, override && !undoable ? undefined : name, saved)
    } catch (error) {
      return { ...target, status: error instanceof AgentMuxError && error.code === 'SCHEDULE_REVISION_CONFLICT'
        ? 'conflict' : 'unavailable' }
    }
    if (!current || automationRuleKey(current.row.ref) !== key || current.row.basis !== basis ||
        (override?.title ?? current.row.title) !== expectedTitle) return { ...target, status: 'conflict' }
    if (current.loop.displayTitle !== undefined || current.loop.subscription || (override && !undoable))
      return { ...target, status: 'protected' }
    if (undoable && typeof application.operation === 'string')
      return { ...target, status: 'undoable', appliedOperationId: application.operation, defaultTitle: current.row.title }
    return { ...target, status: 'ready', ...automationNameSuggestion(current.loop, current.label) }
  }
}

export async function previewNames(context: Context, items: Selection[]) {
  await context.prepare()
  const unavailable = () => items.map(item => ({ ...item, status: 'unavailable' as const }))
  if (!context.store.hasWriter) return { items: unavailable() }
  try {
    const results = await context.store.readReceipt(db => items.map(inspect(context, db)))
    return { items: results ?? items.map(inspect(context)) }
  } catch {
    return { items: unavailable() }
  }
}

function receipt({ ref, basis, expectedTitle, operationId }: Change, status: Receipt['status']): Receipt {
  return { ref, basis, expectedTitle, operationId, status }
}

export async function changeNames(context: Context, items: Change[]) {
  const { actor, store, prepare } = context
  try {
    return await store.titles.edit(prepare, (db, changes) => {
      const check = inspect(context, db, true)
      const previous = db.prepare('SELECT actor, request FROM automation_renames WHERE operation=?')
      const remember = db.prepare('INSERT INTO automation_renames VALUES (?, ?, ?)')
      const insert = db.prepare('INSERT INTO automation_titles VALUES (?, ?)')
      const link = db.prepare('INSERT INTO automation_title_applications VALUES (?, ?, ?)')
      const remove = db.prepare('DELETE FROM automation_titles WHERE ref=?')
      const unlink = db.prepare('DELETE FROM automation_title_applications WHERE ref=?')
      return { items: items.map(item => {
        const { ref, basis, expectedTitle, operationId } = item
        const identity = [automationRuleKey(ref), basis, expectedTitle]
        const request = digest('title' in item ? ['apply', ...identity, item.title]
          : ['undo', ...identity, item.appliedOperationId, item.defaultTitle])
        const status = 'title' in item && expectedTitle === item.title ? 'unchanged' : 'confirmed'
        const prior = previous.get(operationId)
        if (prior) return receipt(item, prior.actor !== actor ? 'denied' : prior.request === request ? status : 'conflict')

        // Re-evaluate the source as well as the text, even if a manual edit
        // has returned the title to exactly the value seen at preview time.
        const state = check(item)
        if (state.status === 'unavailable') return receipt(item, 'unknown')
        if (state.status === 'conflict') return receipt(item, 'conflict')
        const key = automationTitleKey(ref)
        if ('title' in item) {
          if (state.status !== 'ready' || normalizeAutomationTitle(item.title) !== item.title) return receipt(item, 'denied')
          if (status === 'confirmed') {
            insert.run(key, item.title)
            link.run(key, operationId, basis)
            changes.set(key, item.title)
          }
        } else {
          if (state.status !== 'undoable' || state.appliedOperationId !== item.appliedOperationId ||
              state.defaultTitle !== item.defaultTitle) return receipt(item, 'conflict')
          remove.run(key)
          unlink.run(key)
          changes.set(key, undefined)
        }
        remember.run(operationId, actor, request)
        return receipt(item, status)
      }) }
    })
  } catch (error) {
    const denied = error instanceof AgentMuxError && error.code === 'CONTROL_PERMISSION_DENIED'
    return { items: items.map(item => receipt(item, denied ? 'denied' : 'unknown')) }
  }
}
