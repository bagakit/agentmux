import { mintObjectId } from '@agentmux/core/object-id'
import { automationRuleKey, parseAutomationParams, type BatchApply, type BatchPlan, type BatchPreview, type BatchReceipt, type Row } from '@agentmux/automation'
import type { AutomationBatchAction, AutomationBatchController, AutomationPreview, AutomationReceipt } from '@agentmux/client-ui/automation'
import type { AgentMuxDesktopApi } from '../../../shared/contracts'

type Call = AgentMuxDesktopApi['automation']['workspace']
type Selection = BatchPreview['items'][number] & { operationId: string; target: Pick<Row['target'], 'kind' | 'id'> }
type Group = { hostId: string; request: BatchApply; selected: Selection[] }
type Saved = { id: string; action: AutomationBatchAction; groups: Group[] }
type Journal = { load(): Promise<Saved[]>; save(entries: Saved[]): Promise<void> }
type Item = AutomationReceipt['items'][number]
const undispatched = (reason: string) => Object.assign(new Error(reason), { undispatched: true })

/** Only routing keys survive a restart. Never persist a title, message, permission or an executable callback. */
export function parseBatchJournal(raw: string | null): Saved[] {
  if (raw === null) return []
  const batches = JSON.parse(raw)
  if (!Array.isArray(batches) || batches.some(batch => !Array.isArray(batch?.groups) || !batch.groups.length ||
      new Set(batch.groups.map((g: Group) => g.hostId)).size !== batch.groups.length) ||
      new Set(batches.map(batch => batch.id)).size !== batches.length) throw new Error('Invalid Automation batch history.')
  return batches.map(({ id, action, groups }: Saved) => ({
    id, action, groups: groups.map(({ hostId, request, selected }) => {
      const apply = parseAutomationParams('automation.batch.apply', request)
      const refs = parseAutomationParams('automation.batch.preview', {
        batchId: id, action, items: selected.map(({ itemId, ref, basis }) => ({ itemId, ref, basis }))
      })
      if (apply.batchId !== id || refs.items.length !== apply.items.length || typeof hostId !== 'string' || !hostId ||
        refs.items.some((item, i) => {
          const target = selected[i]!.target
          return item.ref.hostId !== hostId || item.itemId !== apply.items[i]!.itemId ||
            !['agent', 'thread', 'mote', 'legacy'].includes(target?.kind) || typeof target?.id !== 'string' || !target.id
        })) {
        throw new Error('Original Automation batch keys do not match.')
      }
      return { hostId, request: apply, selected: refs.items.map((item, i) => ({ ...item, target: { kind: selected[i]!.target.kind, id: selected[i]!.target.id }, operationId: apply.items[i]!.operationId })) }
    })
  }))
}

function recovered(row: Selection): Row {
  return { ref: row.ref, title: row.itemId, basis: row.basis, state: 'unknown', ruleLabel: '', origin: 'other', actions: [],
    target: { id: row.itemId, label: row.ref.hostId, kind: 'legacy' } }
}

/** One coordinator per window. The Host alone admits mutations and owns their outcomes. */
export function createAutomationBatches(call: Call, journal: Journal, changed: () => void) {
  const plans = new WeakMap<AutomationPreview, Saved>()
  const history = new Map<string, AutomationReceipt>()
  const flights = new Map<string, Promise<AutomationReceipt>>()
  let saved: Saved[] | undefined
  let serial = Promise.resolve()
  async function load() {
    if (!saved) {
      const restored = await journal.load()
      saved ??= restored
    }
    return saved
  }

  function snapshot(batch: Saved, current: ReadonlyMap<string, Row>): AutomationReceipt {
    const prior = new Map(history.get(batch.id)?.items.map(item => [automationRuleKey(item.row.ref), item]))
    function restoreItem(item: Selection): Item {
      const id = automationRuleKey(item.ref), candidate = current.get(id)
      const row = candidate?.target.kind === item.target.kind && candidate.target.id === item.target.id ? candidate : undefined
      const result = prior.get(id)
      return { row: row ?? recovered(item), status: result?.status ?? 'unknown', reason: row && result?.reason }
    }
    return { id: batch.id, action: batch.action, items: batch.groups.flatMap(group => group.selected.map(restoreItem)) }
  }
  async function restore(rows: readonly Row[]) {
    const entries = await load()
    const current = new Map(rows.map(row => [automationRuleKey(row.ref), row]))
    for (const entry of entries) history.set(entry.id, snapshot(entry, current))
    return [...history.values()].reverse()
  }

  async function preview(action: AutomationBatchAction, rows: readonly Row[]): Promise<AutomationPreview> {
    const id = mintObjectId()
    const groups = new Map<string, Row[]>()
    for (const row of rows) {
      const host = row.ref.hostId
      if (!groups.has(host)) groups.set(host, [])
      groups.get(host)!.push(row)
    }
    const prepared = await Promise.all([...groups].map(async ([hostId, selected]) => {
      const items = selected.map(row => ({ itemId: mintObjectId(), ref: { ...row.ref, hostId: 'local' }, basis: row.basis }))
      let plan: BatchPlan | undefined
      try { plan = await call(hostId, 'automation.batch.preview', { batchId: id, action, items }) }
      catch { /* A missing permission or unavailable Host blocks only its own group. */ }
      const answers = new Map(plan?.items.map(answer => [answer.itemId, answer]))
      const group: Group = { hostId, request: { batchId: id, planId: plan?.planId ?? '', items: [] }, selected: [] }
      const result = selected.map((row, index) => {
        const item = items[index]!, answer = answers.get(item.itemId)
        const ready = plan?.hostId === 'local' && plan.batchId === id && answer?.eligibility === 'ready'
          && answer.effect === (action === 'pause' ? 'pause-future' : 'resume-schedule')
        if (ready) {
          const operationId = mintObjectId()
          group.request.items.push({ itemId: item.itemId, operationId })
          group.selected.push({ ...item, ref: row.ref, operationId, target: { kind: row.target.kind, id: row.target.id } })
        }
        return { row, ready, reason: ready ? undefined : answer?.reasonCode ?? answer?.eligibility ?? 'Host unavailable' }
      })
      return { result, group, expiresAt: group.selected.length ? plan!.expiresAt : Infinity }
    }))
    const result: AutomationPreview = { id, action, items: prepared.flatMap(g => g.result),
      expiresAt: Math.min(...prepared.map(g => g.expiresAt)) }
    plans.set(result, { id, action, groups: prepared.map(g => g.group).filter(g => g.selected.length) })
    return result
  }

  async function readOrApply(batch: Saved, initial: AutomationReceipt, apply: boolean): Promise<AutomationReceipt> {
    const updates = new Map<string, Omit<Item, 'row'>>()
    await Promise.all(batch.groups.map(async ({ hostId, request, selected }) => {
      let receipt: BatchReceipt | null
      try {
        receipt = apply ? await call(hostId, 'automation.batch.apply', request)
          : await call(hostId, 'automation.batch.inspect', { batchId: batch.id })
      } catch { return }
      if (!receipt || receipt.hostId !== 'local' || receipt.batchId !== batch.id) return
      for (const item of selected) {
        const answer = receipt.items.find(a => a.itemId === item.itemId && a.operationId === item.operationId)
        if (!answer) continue
        const status = answer.status
        updates.set(automationRuleKey(item.ref), {
          status: status === 'denied' || status === 'unsubmitted' || status === 'unchanged' ? 'skipped' : status,
          reason: answer.reasonCode ?? (status === 'denied' || status === 'unsubmitted' || status === 'unchanged' ? status : undefined)
        })
      }
    }))
    const result = { ...initial, items: initial.items.map(item => {
      const update = updates.get(automationRuleKey(item.row.ref))
      return update && (item.status === 'unknown' || item.status === 'pending') ? { ...item, ...update } : item
    }) }
    history.set(batch.id, result)
    changed()
    return result
  }

  function track(id: string, work: Promise<AutomationReceipt>) {
    flights.set(id, work)
    return work.finally(() => flights.delete(id))
  }

  const controller: AutomationBatchController = {
    preview,
    async apply(plan) {
      const batch = plans.get(plan)
      if (!batch?.groups.length || plan.expiresAt <= Date.now()) throw undispatched('Preview unavailable or expired. Preview again.')
      plans.delete(plan)
      const persist = serial.then(async () => {
        const previous = await load()
        // Limit recent settled history. Never drop an unconfirmed key for display capacity.
        const recent = new Set(previous.slice(-19))
        const entries = previous.filter(entry => {
          const prior = history.get(entry.id)
          return recent.has(entry) || !prior || prior.items.some(i => i.status === 'pending' || i.status === 'unknown')
        })
        entries.push(batch)
        await journal.save(entries)
        const keep = new Set(entries.map(entry => entry.id))
        for (const key of history.keys()) if (!keep.has(key)) history.delete(key)
        saved = entries
      })
      serial = persist.catch(() => {})
      return track(batch.id, persist.then(() => {
        const initial: AutomationReceipt = { id: batch.id, action: batch.action, items: plan.items.map(({ row, ready, reason }) =>
          ({ row, status: ready ? 'unknown' : 'skipped', reason })) }
        history.set(batch.id, initial)
        return readOrApply(batch, initial, true)
      }, () => { throw undispatched('Could not save the original batch keys. No actions were submitted.') }))
    },
    async inspect(id) {
      if (flights.has(id)) return flights.get(id)!
      const batch = (await load()).find(entry => entry.id === id)
      if (!batch) throw new Error('The original batch keys are unavailable. No actions have been repeated.')
      return track(id, readOrApply(batch, history.get(id) ?? snapshot(batch, new Map()), false))
    }
  }
  return { controller, restore }
}
