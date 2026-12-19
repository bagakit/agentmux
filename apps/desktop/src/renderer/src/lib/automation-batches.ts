import { mintObjectId } from '@agentmux/core/object-id'
import { automationRuleKey, parseAutomationOperationKeys, parseAutomationParams, type BatchApply, type BatchPlan, type BatchPreview, type BatchReceipt, type Row } from '@agentmux/automation'
import type { AutomationBatchAction, AutomationBatchController, AutomationPreview, AutomationReceipt } from '@agentmux/client-ui/automation'
import { sameHostConnectionConfiguration } from '@agentmux/host/host-configuration'
import type { AgentMuxDesktopApi, AutomationConnection } from '../../../shared/contracts'
import type { desktopUserFragments } from './desktop-user-state'

type Call = AgentMuxDesktopApi['automation']['workspace']
type Selection = BatchPreview['items'][number] & { target: Pick<Row['target'], 'kind' | 'id'> } &
  ({ operationId: string; excluded?: never } | { excluded: Exclusion; operationId?: never })
type Routing = {
  current(hostId: string): AutomationConnection | undefined
  origin(ref: Row['ref']): AutomationConnection | undefined
}
type Group = { hostId: string; runtimeId?: string; selected: Selection[] }
// Retention hint only. Cold reads still need the original Host for outcomes.
type Saved = { id: string; action: AutomationBatchAction; groups: Group[]; settled?: true }
type Prepared = { batch: Saved; requests: Map<string, BatchApply> }
type Journal = { load(): Promise<Saved[]>; save(entries: Saved[], mode: 'checkpoint' | 'stage'): Promise<void> }
type Item = AutomationReceipt['items'][number]
export type BatchChange = (receipts: AutomationReceipt[], owner?: Pick<Group, 'hostId' | 'runtimeId'>) => void
export type AutomationPages = ReadonlyMap<string, ReadonlyMap<string, Row>>
const routeArgs = (route?: AutomationConnection): [] | [AutomationConnection] => route ? [route] : []
const undispatched = (reason: string) => Object.assign(new Error(reason), { undispatched: true })

export function desktopBatchJournal(fragments: Pick<typeof desktopUserFragments, 'load' | 'write' | 'checkpoint'>): Journal {
  const member = 'automationBatches'
  return {
    load: async () => parseBatchJournal(await fragments.load(member, parseBatchJournal)),
    async save(entries, mode) {
      fragments.write(member, JSON.stringify(entries))
      if (mode === 'checkpoint') await fragments.checkpoint(member)
    }
  }
}

// Store only known exclusion codes. An RPC diagnostic can contain private
// text, and an excluded item must never acquire an operation ID.
const exclusions = {
  'host-changed': 'Original Host changed or disconnected. Check the original connection.',
  'preview-denied': 'Preview permission denied',
  'preview-unavailable': 'Preview unavailable',
  'preview-invalid': 'Preview did not match the selection',
  'original-owner-required': 'Manage at the original source',
  'wrong-host': 'Different Host',
  'may-deliver': 'Resuming could send input immediately',
  ended: 'Already ended', unsettled: 'An earlier change is unconfirmed', unavailable: 'Rule unavailable',
  changed: 'Rule changed', conflict: 'Rule changed', denied: 'Permission denied', unknown: 'Eligibility unconfirmed',
  managed: 'Managed at source', unchanged: 'No change needed'
}
type Exclusion = keyof typeof exclusions
const knownExclusion = (value: unknown): value is Exclusion => typeof value === 'string' && Object.hasOwn(exclusions, value)
const codeOf = (error: unknown) => error && typeof error === 'object' && 'code' in error ? error.code : undefined

function receiptReason({ reasonCode, status }: BatchReceipt['items'][number]) {
  if (knownExclusion(reasonCode)) return exclusions[reasonCode]
  if (reasonCode === 'AGENT_IDENTITY_UNCONFIRMED') return 'Original Agent unconfirmed'
  if (status === 'denied' || status === 'unchanged') return exclusions[status]
  if (status === 'unsubmitted') return 'Not submitted'
  if (status === 'unknown') return 'Check the original request again.'
}

/** Earlier journals contain only submitted items. Never infer missing exclusions or replay an operation. */
export function parseBatchJournal(raw: string | null): Saved[] {
  if (raw === null) return []
  const batches = JSON.parse(raw)
  if (!Array.isArray(batches) || batches.some(batch => !Array.isArray(batch?.groups) || !batch.groups.length ||
      new Set(batch.groups.map((g: Group) => g.hostId)).size !== batch.groups.length) ||
      new Set(batches.map(batch => batch.id)).size !== batches.length) throw new Error('Invalid Automation batch history.')
  return batches.map(({ id, action, groups, settled }: Saved) => ({
    id, action, ...(settled === true && { settled }), groups: groups.map(({ hostId, runtimeId, request, selected }: Group & { request?: unknown }) => {
      if (runtimeId !== undefined && (typeof runtimeId !== 'string' || !runtimeId.trim()))
        throw new Error('Invalid Automation batch Host.')
      const apply = request === undefined ? undefined : parseAutomationParams('automation.batch.apply', request)
      const refs = parseAutomationParams('automation.batch.preview', {
        batchId: id, action, items: selected.map(({ itemId, ref, basis }) => ({ itemId, ref, basis }))
      })
      const submitted = selected.filter(item => item.excluded === undefined).map(({ itemId, operationId }) => ({ itemId, operationId }))
      if (apply) {
        if (apply.batchId !== id || submitted.length !== apply.items.length || submitted.some((item, index) =>
          item.itemId !== apply.items[index]!.itemId || item.operationId !== apply.items[index]!.operationId))
          throw new Error('Original Automation batch keys do not match.')
      } else if (submitted.length) parseAutomationOperationKeys(submitted)
      const entries = refs.items.map((item, i): Selection => {
        const { target, operationId, excluded } = selected[i]!
        if (item.ref.hostId !== hostId || !['agent', 'thread', 'mote', 'legacy'].includes(target?.kind) ||
            typeof target?.id !== 'string' || !target.id) throw new Error('Invalid Automation batch target.')
        const original = { ...item, target: { kind: target.kind, id: target.id } }
        if (knownExclusion(excluded) && operationId === undefined) return { ...original, excluded }
        if (excluded !== undefined || !operationId) throw new Error('Original Automation batch keys do not match.')
        return { ...original, operationId }
      })
      return { hostId, ...(runtimeId && { runtimeId }), selected: entries }
    })
  }))
}

function recovered(row: Selection): Row {
  return { ref: row.ref, title: row.itemId, basis: row.basis, state: 'unknown', ruleLabel: '', origin: 'other', actions: [],
    target: { id: row.itemId, label: row.ref.hostId, kind: 'legacy' } }
}

/** One coordinator per window. The Host alone admits mutations and owns their outcomes. */
export function createAutomationBatches(call: Call, journal: Journal, changed: BatchChange, routing?: Routing) {
  // Keep full connection settings in memory only. Receipts survive reconnection
  // using the authenticated Runtime, not a mutable Host alias.
  function route(group: Group, selected?: readonly Pick<Row, 'ref'>[]): AutomationConnection | false | undefined {
    if (group.hostId === 'local') return undefined
    const current = routing?.current(group.hostId)
    if (!current || !group.runtimeId || (current.runtimeId && group.runtimeId !== current.runtimeId)) return false
    if (selected?.some(item => {
      const source = routing?.origin(item.ref)
      return !source || !sameHostConnectionConfiguration(source.host, current.host) || source.runtimeId !== group.runtimeId
    })) return false
    return { host: current.host, runtimeId: group.runtimeId }
  }
  const plans = new WeakMap<AutomationPreview, Prepared>()
  const history = new Map<string, AutomationReceipt>()
  const flights = new Map<string, Promise<AutomationReceipt>>()
  let saved: Saved[] | undefined
  let loading: Promise<Saved[]> | undefined
  let serial = Promise.resolve()
  // Keep this warning across view changes until a full journal save succeeds.
  const unsaved = new Set<string>()
  async function checkpoint(entries: Saved[], previous?: Saved[]) {
    try {
      await journal.save(entries, 'checkpoint')
    } catch (error) {
      // A failed checkpoint still lives in the shared writer's retry queue.
      // Supersede just this unsent insertion, never a post-dispatch correction.
      if (previous) await journal.save(previous, 'stage')
      throw error
    }
    unsaved.clear()
  }
  function exclusionReason(id: string, code: Exclusion) {
    return exclusions[code] + (unsaved.has(id) ? ' Could not save this exclusion to history.' : '')
  }
  async function load() {
    if (saved) return saved
    loading ??= journal.load().then(entries => saved = entries).finally(() => { loading = undefined })
    return loading
  }

  function snapshot(batch: Saved, current?: (hostId: string, key: string) => Row | undefined): AutomationReceipt {
    const prior = new Map(history.get(batch.id)?.items.map(item => [automationRuleKey(item.row.ref), item]))
    function restoreItem(group: Group, item: Selection): Item {
      const id = automationRuleKey(item.ref)
      const observed = current?.(group.hostId, id)
      const candidate = group.hostId === 'local' ||
        (observed && group.runtimeId && routing?.origin(observed.ref)?.runtimeId === group.runtimeId) ? observed : undefined
      const row = candidate?.target.kind === item.target.kind && candidate.target.id === item.target.id ? candidate : undefined
      if (item.excluded) return { row: row ?? recovered(item), status: 'skipped', reason: exclusionReason(item.itemId, item.excluded) }
      const result = prior.get(id)
      return { row: row ?? recovered(item), status: result?.status ?? 'unknown', reason: result?.reason }
    }
    return { id: batch.id, action: batch.action, items: batch.groups.flatMap(group => group.selected.map(item => restoreItem(group, item))) }
  }
  async function restore(rows: readonly Row[] | AutomationPages, previous?: AutomationPages) {
    const entries = await load()
    if (!entries.length) return []
    if ('get' in rows) {
      for (const entry of entries) {
        if (previous && history.has(entry.id) && entry.groups.every(({ hostId }) => previous.get(hostId) === rows.get(hostId))) continue
        history.set(entry.id, snapshot(entry, (hostId, key) => rows.get(hostId)?.get(key)))
      }
    } else {
      const current = new Map(rows.map(row => [automationRuleKey(row.ref), row]))
      for (const entry of entries) history.set(entry.id, snapshot(entry, (_, key) => current.get(key)))
    }
    return [...history.values()].reverse()
  }

  async function preview(action: AutomationBatchAction, rows: readonly Row[]): Promise<AutomationPreview> {
    const id = mintObjectId()
    const groups = new Map<string, Row[]>()
    const requests = new Map<string, BatchApply>()
    for (const row of rows) {
      const host = row.ref.hostId
      if (!groups.has(host)) groups.set(host, [])
      groups.get(host)!.push(row)
    }
    const prepared = await Promise.all([...groups].map(async ([hostId, selected]) => {
      const items = selected.map(row => ({ itemId: mintObjectId(), ref: { ...row.ref, hostId: 'local' }, basis: row.basis }))
      const runtimeId = routing?.origin(selected[0]!.ref)?.runtimeId
      const group: Group = { hostId, ...(runtimeId && { runtimeId }), selected: [] }
      const source = route(group, selected)
      let plan: BatchPlan | undefined
      let issue: Exclusion = 'preview-invalid'
      try {
        if (source === false) issue = 'host-changed'
        else plan = await call(hostId, 'automation.batch.preview', { batchId: id, action, items }, ...routeArgs(source))
      } catch (error) {
        const code = codeOf(error)
        issue = code === 'RUNTIME_OWNER_MISMATCH' ? 'host-changed' : code === 'CONTROL_PERMISSION_DENIED' ? 'preview-denied'
          : code === 'CONTROL_PROTOCOL_ERROR' ? 'preview-invalid' : 'preview-unavailable'
      }
      if (plan && route(group, selected) === false) { plan = undefined; issue = 'host-changed' }
      const answers = new Map(plan?.items.map(answer => [answer.itemId, answer]))
      const result = selected.map((row, index) => {
        const item = items[index]!, answer = answers.get(item.itemId)
        const original = { ...item, ref: row.ref, target: { kind: row.target.kind, id: row.target.id } }
        if (plan?.hostId === 'local' && plan.batchId === id && answer?.eligibility === 'ready'
          && answer.effect === (action === 'pause' ? 'pause-future' : 'resume-schedule')) {
          const operationId = mintObjectId()
          const request = requests.get(hostId) ?? { batchId: id, planId: plan.planId, items: [] }
          request.items.push({ itemId: item.itemId, operationId })
          requests.set(hostId, request)
          group.selected.push({ ...original, operationId })
          return { row, ready: true }
        }
        const excluded = knownExclusion(answer?.reasonCode) ? answer.reasonCode :
          knownExclusion(answer?.eligibility) ? answer.eligibility : issue
        group.selected.push({ ...original, excluded })
        return { row, ready: false, reason: exclusions[excluded] }
      })
      return { result, group }
    }))
    const result: AutomationPreview = { id, action, items: prepared.flatMap(entry => entry.result) }
    plans.set(result, { batch: { id, action, groups: prepared.map(entry => entry.group) }, requests })
    return result
  }

  function excludeUnsent(group: Group, keys: Map<string, string>) {
    // We still own these keys. Once an RPC starts only its Host may resolve them.
    group.selected = group.selected.map(item => {
      if (item.excluded) return item
      keys.set(automationRuleKey(item.ref), item.itemId)
      const { operationId: _, ...original } = item
      return { ...original, excluded: 'host-changed' }
    })
  }

  async function readOrApply(batch: Saved, initial: AutomationReceipt, requests?: ReadonlyMap<string, BatchApply>): Promise<AutomationReceipt> {
    const unresolved = new Set(initial.items.filter(item => item.status === 'unknown' || item.status === 'pending')
      .map(item => item.row.ref.hostId))
    function publish(updates: ReadonlyMap<string, Omit<Item, 'row'>>, group?: Group) {
      const previous = history.get(batch.id) ?? initial
      let confirmed = false
      const items = previous.items.map(item => {
        if (group && item.status !== 'unknown' && item.status !== 'pending') return item
        const update = updates.get(automationRuleKey(item.row.ref))
        if (!update) return item
        if (update.status === 'confirmed') confirmed = true
        return { ...item, ...update }
      })
      history.set(batch.id, { ...previous, items })
      changed([...history.values()].reverse(), confirmed ? group : undefined)
    }
    const unsent = new Map<string, string>()
    const pending = batch.groups.map(async group => {
      const { hostId, selected } = group
      if (!unresolved.has(hostId)) return
      const request = requests?.get(hostId)
      let receipt: BatchReceipt | null = null
      let issue: string | undefined
      const source = route(group, request ? selected : undefined)
      if (request && source === false) {
        excludeUnsent(group, unsent)
        return
      }
      try {
        if (source === false) issue = group.runtimeId ? exclusions['host-changed']
          : 'This earlier batch has no original Runtime identity. Check its records on the original Host.'
        else receipt = request ? await call(hostId, 'automation.batch.apply', request, ...routeArgs(source))
          : await call(hostId, 'automation.batch.inspect', { batchId: batch.id }, ...routeArgs(source))
        if (!receipt) issue ??= 'No receipt found. Check the original request again.'
        else if (receipt.hostId !== 'local' || receipt.batchId !== batch.id) issue = 'Receipt belongs to another Host or batch.'
      } catch (error) {
        const code = codeOf(error)
        const step = request ? 'Submission' : 'Receipt check'
        issue = code === 'RUNTIME_OWNER_MISMATCH' ? exclusions['host-changed']
          : request && code === 'CONTROL_REQUEST_CONFLICT' ? 'Preview expired or selection changed. Check the original batch before reviewing again.'
          : code === 'CONTROL_PERMISSION_DENIED' ? step + ' permission denied. Check access on the original Host.'
          : code === 'CONTROL_PROTOCOL_ERROR' ? step + ' returned a mismatched receipt.'
          : step + ' unavailable. Check the original request when the Host reconnects.'
      }
      const updates = new Map<string, Omit<Item, 'row'>>()
      const answers = new Map(receipt?.items.map(answer => [answer.itemId, answer]))
      for (const item of selected) {
        if (item.excluded) continue
        const answer = answers.get(item.itemId)
        if (issue || !answer || answer.operationId !== item.operationId) {
          updates.set(automationRuleKey(item.ref), { status: 'unknown',
            reason: issue ?? 'No matching operation in this receipt.' })
          continue
        }
        const status = answer.status
        updates.set(automationRuleKey(item.ref), {
          status: status === 'denied' || status === 'unsubmitted' || status === 'unchanged' ? 'skipped' : status,
          reason: receiptReason(answer)
        })
      }
      publish(updates, group)
    })
    // The route can change while the original keys are being saved. Checkpoint
    // only these proven non-submissions, independently of other Hosts' replies.
    if (unsent.size) {
      serial = serial.then(async () => checkpoint(await load())).catch(() => {
        for (const id of unsent.values()) unsaved.add(id)
      })
      await serial
      const updates = new Map<string, Omit<Item, 'row'>>()
      for (const [key, id] of unsent) updates.set(key, { status: 'skipped', reason: exclusionReason(id, 'host-changed') })
      publish(updates)
    }
    if (!unresolved.size) publish(new Map())
    await Promise.all(pending)
    const result = history.get(batch.id) ?? initial
    if (!batch.settled && result.items.every(item => item.status !== 'pending' && item.status !== 'unknown')) {
      // Coalesce this hint with ordinary document writes. A slow disk cannot
      // delay a Host receipt, and a lost hint only retains history longer.
      batch.settled = true
      serial = serial.then(async () => journal.save(await load(), 'stage')).catch(() => { delete batch.settled })
    }
    return result
  }

  function track(id: string, work: Promise<AutomationReceipt>) {
    flights.set(id, work)
    return work.finally(() => flights.delete(id))
  }

  const controller: AutomationBatchController = {
    preview,
    async apply(plan) {
      const prepared = plans.get(plan)
      if (!prepared?.requests.size) throw undispatched('Preview unavailable. Preview again.')
      const { batch, requests } = prepared
      plans.delete(plan)
      const retired = new Map<string, string>()
      const persist = serial.then(async () => {
        const previous = await load()
        for (const group of batch.groups) {
          if (requests.has(group.hostId) && route(group, group.selected) === false) {
            requests.delete(group.hostId)
            excludeUnsent(group, retired)
          }
        }
        // Limit recent settled history. Never drop an unconfirmed key for display capacity.
        const entries = previous.filter((entry, index) => !entry.settled || index >= previous.length - 19)
        entries.push(batch)
        await checkpoint(entries, previous)
        const keep = new Set(entries.map(entry => entry.id))
        for (const key of history.keys()) if (!keep.has(key)) history.delete(key)
        saved = entries
      })
      serial = persist.catch(() => {})
      return track(batch.id, persist.then(() => {
        const initial: AutomationReceipt = { id: batch.id, action: batch.action, items: plan.items.map(({ row, ready, reason }) =>
          retired.has(automationRuleKey(row.ref)) ? { row, status: 'skipped', reason: exclusions['host-changed'] } :
            { row, status: ready ? 'unknown' : 'skipped', reason }) }
        history.set(batch.id, initial)
        return readOrApply(batch, initial, requests)
      }, () => { throw undispatched('Could not save the original batch keys. No actions were submitted.') }))
    },
    async inspect(id) {
      if (flights.has(id)) return flights.get(id)!
      return track(id, load().then(entries => {
        const batch = entries.find(entry => entry.id === id)
        if (!batch) throw new Error('The original batch keys are unavailable. No actions have been repeated.')
        return readOrApply(batch, history.get(id) ?? snapshot(batch))
      }))
    }
  }
  return { controller, restore }
}
