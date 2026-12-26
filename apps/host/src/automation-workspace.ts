import type { AutomationMethod, AutomationParamsMap, AutomationResultMap, BatchPreview, RuleRef } from '@agentmux/automation'
import { AutomationPlans, type Selection } from '@agentmux/automation/runtime'
import { AgentMuxError, continuousProgressRequestDigest as digest, mintObjectId, type AgentMuxClient, type AgentMuxRpcCallContext, type AgentMuxSpatialStateStore, type AutomationPort } from '@agentmux/core'
import { changeNames, previewNames } from './automation-naming.js'
import { AutomationBatches, type BatchMutation } from './automation-batches.js'
import { AutomationCatalog, executionTarget, qualify, type ReadSharing } from './automation-catalog.js'
import type { ContinuousProgressLoopManager } from './continuous-progress-loop-manager.js'
import type { ContinuousProgressLoopStore } from './continuous-progress-loop-store.js'

type Options = {
  progress: ContinuousProgressLoopManager
  store: ContinuousProgressLoopStore
  readSharing?: ReadSharing
  readAgentIdentity?: AgentMuxClient['readAgentIdentity']
  readLocalAgentDisplayNames?: AgentMuxSpatialStateStore['readLocalAgentDisplayNames']
  now?: () => number
}

function changed(): never {
  throw new AgentMuxError('Inspect the original Automation item and preview again.', 'SCHEDULE_REVISION_CONFLICT')
}

export function createAutomationPort({ progress, store, readSharing, readAgentIdentity, readLocalAgentDisplayNames, now = Date.now }: Options): AutomationPort {
  const timing = () => progress.timingSource()
  const catalog = new AutomationCatalog(timing, readSharing)
  const plans = new AutomationPlans('local', mintObjectId, now)
  const batches = new AutomationBatches(store)
  async function readSessionNames(kind?: RuleRef['kind']) {
    if (kind === 'event' || kind === 'recording') return
    // Only a rule that needs this snapshot can make title coverage partial.
    try { return await readLocalAgentDisplayNames?.() } catch { return null }
  }
  function read({ ref }: BatchPreview['items'][number]) {
    if (ref.hostId !== 'local') return
    if (ref.kind === 'schedule') return timing()?.get(ref.scheduleId)
    if (ref.kind === 'progress') return timing()?.get(ref.loopId)
  }

  return {
    async call<M extends AutomationMethod>(method: M, params: AutomationParamsMap[M], context: AgentMuxRpcCallContext) {
      // Core authenticates the Session. Recheck its persistent binding here before reading the catalog.
      const caller = context.caller
      if (context.routeDelegation || context.principal?.kind !== 'user')
        throw new AgentMuxError('The original local user is required.', 'CONTROL_PERMISSION_DENIED')
      if (caller) {
        const scope = method === 'automation.list' && 'scope' in params ? params.scope : undefined
        if (context.transport !== 'unix' || !context.assertCurrent || scope?.kind !== 'agent' ||
            (await readAgentIdentity?.(scope.id))?.currentSessionId !== caller.agentSessionId)
          throw new AgentMuxError('Only your own current local Agent may read its rules.', 'CONTROL_PERMISSION_DENIED')
      }
      const actor = caller ? JSON.stringify(['agent',caller.agentSessionId]) : context.principal.id
      const authorize = async () => { context.signal?.throwIfAborted(); await context.assertCurrent?.() }
      await authorize()
      const run = async () => {
        if (method === 'automation.list') {
          const query = params as AutomationParamsMap['automation.list']
          const [titles, sessionName] = await Promise.all([store.titles.read().catch(() => undefined),
            query.scope.kind === 'thread' ? undefined : readSessionNames(query.kind)])
          const page = catalog.list(actor, query, now(), titles, sessionName)
          if (!titles) page.coverage.push({ source: 'titles', state: 'partial', issue: 'automation-titles-unconfirmed' })
          else if (!caller && store.hasWriter) for (const row of page.rows) row.actions = [...row.actions, 'rename', 'naming']
          const sessions = new Map<string, string | undefined>()
          if (readAgentIdentity) for (const row of page.rows) {
            if (row.target.kind !== 'agent' || row.goalId) continue
            if (row.ref.kind !== 'event' && row.targetHostId !== 'local') continue
            const id = row.target.id
            if (!sessions.has(id)) {
              context.signal?.throwIfAborted()
              try {
                const binding = await readAgentIdentity(id)
                sessions.set(id, binding?.agentId === id ? binding.currentSessionId : undefined)
              } catch {
                sessions.set(id, undefined)
              }
            }
            const sid = sessions.get(id)
            if (sid && row.ref.kind === 'event') row.agentSessionId = sid
            else if (sid) row.currentAgentSessionId = sid
          }
          return page
        }
        if (method === 'automation.rename' || method === 'automation.naming.preview' ||
            method === 'automation.naming.apply' || method === 'automation.naming.undo') {
          const input = params as AutomationParamsMap['automation.rename' | 'automation.naming.preview' |
            'automation.naming.apply' | 'automation.naming.undo']
          if ('items' in input && input.items.some(item => item.ref.hostId !== 'local'))
            throw new AgentMuxError('Name rules on the original Host.', 'CONTROL_PERMISSION_DENIED')
          // Re-read inside the original writer queue so a name changed since
          // listing (or while waiting for a write) cannot satisfy expectedTitle.
          let sessionName: Awaited<ReturnType<typeof readSessionNames>>
          // Each selection runs synchronously in one snapshot. Check its
          // revision once at first use instead of statting the file per row.
          let current: boolean | undefined
          const checkedName = (id: string) => {
            if (sessionName === null && method !== 'automation.rename')
              throw new AgentMuxError('Original Agent names are unavailable.', 'CONTROL_UNAVAILABLE')
            if (sessionName && !(current ??= sessionName.isCurrent()))
              throw new AgentMuxError('Refresh the original rule before renaming it.', 'SCHEDULE_REVISION_CONFLICT')
            return sessionName?.(id)
          }
          const refresh = async () => {
            current = undefined
            sessionName = await readSessionNames('ref' in input ? input.ref.kind : undefined)
            await authorize()
            context.signal?.throwIfAborted()
          }
          const prepare = async () => {
            await refresh()
            // Another Session can change the same spatial file. Refresh once
            // so only a change to this rule's effective title causes conflict.
            if (sessionName && !sessionName.isCurrent()) await refresh()
          }
          if ('ref' in input) return store.titles.rename(actor, input, (saved, hasTitle) =>
            catalog.current(input.ref, now(), saved, hasTitle ? undefined : checkedName), prepare)
          const naming = { actor, store, catalog, now, name: checkedName, prepare }
          if (method === 'automation.naming.preview') return previewNames(naming, input.items)
          return changeNames(naming, (params as AutomationParamsMap['automation.naming.apply' | 'automation.naming.undo']).items)
        }
        if (method === 'automation.batch.preview') {
          const input = params as BatchPreview
          if (input.items.some(item => item.ref.hostId !== 'local'))
            throw new AgentMuxError('Preview the selection on its original Host.', 'CONTROL_PERMISSION_DENIED')
          return plans.preview(actor, input, (item, action) => qualify(read(item), item, action, now()))
        }
        if (method === 'automation.batch.inspect')
          return batches.inspect(actor, (params as AutomationParamsMap['automation.batch.inspect']).batchId)
        const input = params as AutomationParamsMap['automation.batch.apply']
        return batches.apply(actor, input, () => plans.select(actor, input), authorize, async ({ action }: Selection, item, commit) => {
          const loop = read(item)
          const { eligibility, reasonCode } = qualify(loop, item, action, now())
          if (!loop || eligibility !== 'ready')
            return { status: eligibility === 'unchanged' ? 'unchanged' : eligibility === 'unknown' ? 'unknown' : 'conflict', reasonCode }
          const { operationId } = item
          const expectedRevision = loop.revision ?? 0
          const target = executionTarget(loop)
          const mutation = action === 'pause' ? 'pause' : 'resume'
          const pause = { target, loopId: loop.loopId, operationId, action: 'pause' as const, expectedLoop: loop }
          let started = false
          try {
            await authorize()
            const batch: BatchMutation = {
              check(current) {
                context.signal?.throwIfAborted()
                if (current.lastMutation?.operationId === operationId || qualify(current, item, action, now()).eligibility !== 'ready') changed()
                started = true
              },
              confirm(current, db) {
                const receipt = current.lastMutation
                if (!started || current.loopId !== loop.loopId || receipt?.operationId !== operationId ||
                  current.targetAgentId !== loop.targetAgentId || digest(executionTarget(current)) !== digest(target) ||
                  receipt.action !== mutation || receipt.expectedRevision !== expectedRevision || receipt.phase !== 'settled' ||
                  current.revision !== expectedRevision + 1 || current.status !== (mutation === 'pause' ? 'paused' : 'active') ||
                  item.ref.kind === 'progress' && receipt.requestDigest !== digest(pause)) changed()
                commit(db)
              },
              async committed() {
                // Only confirm() above can settle this exact operation, in the same
                // transaction as its validated target, revision and owner action.
                const receipt = await batches.inspect(actor, input.batchId)
                return receipt?.items.some(entry => entry.itemId === item.itemId &&
                  entry.operationId === operationId && entry.status === 'confirmed') === true
              }
            }
            const checked = { ...context, batch }
            if (item.ref.kind === 'schedule')
              await progress.call(mutation === 'pause' ? 'schedule.pause' : 'schedule.resume',
                { scheduleId: loop.loopId, expectedRevision, operationId }, checked)
            else await progress.callProgress('agent.progress.action', pause, checked)
            return { status: 'confirmed' }
          } catch (error) {
            const reasonCode = error instanceof AgentMuxError ? error.code : 'unconfirmed'
            if (!started && ['SCHEDULE_REVISION_CONFLICT', 'SCHEDULE_OPERATION_CONFLICT', 'CONTROL_REQUEST_CONFLICT'].includes(reasonCode))
              return { status: 'conflict', reasonCode }
            if (!started && reasonCode === 'CONTROL_PERMISSION_DENIED') return { status: 'denied', reasonCode }
            if (!started && context.signal?.aborted) return { status: 'unsubmitted' }
            return { status: 'unknown', reasonCode }
          }
        })
      }
      return await run() as AutomationResultMap[M]
    }
  }
}
