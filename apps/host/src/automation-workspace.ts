import type { AutomationMethod, AutomationParamsMap, AutomationResultMap, BatchPreview } from '@agentmux/automation'
import { AutomationPlans, type Selection } from '@agentmux/automation/runtime'
import { AgentMuxError, continuousProgressRequestDigest as digest, mintObjectId, type AgentMuxClient, type AgentMuxRpcCallContext, type AutomationPort } from '@agentmux/core'
import { AutomationBatches, type BatchMutation } from './automation-batches.js'
import { AutomationCatalog, executionTarget, qualify, type ReadSharing } from './automation-catalog.js'
import type { ContinuousProgressLoopManager } from './continuous-progress-loop-manager.js'
import type { ContinuousProgressLoopStore } from './continuous-progress-loop-store.js'

type Options = {
  progress: ContinuousProgressLoopManager
  store: ContinuousProgressLoopStore
  readSharing?: ReadSharing
  readAgentIdentity?: AgentMuxClient['readAgentIdentity']
  now?: () => number
}

function changed(): never {
  throw new AgentMuxError('Inspect the original Automation item and preview again.', 'SCHEDULE_REVISION_CONFLICT')
}

export function createAutomationPort({ progress, store, readSharing, readAgentIdentity, now = Date.now }: Options): AutomationPort {
  const timing = () => progress.timingSource()
  const catalog = new AutomationCatalog(timing, readSharing)
  const plans = new AutomationPlans('local', mintObjectId, now)
  const batches = new AutomationBatches(store)
  function read({ ref }: BatchPreview['items'][number]) {
    if (ref.hostId !== 'local') return
    if (ref.kind === 'schedule') return timing()?.get(ref.scheduleId)
    if (ref.kind === 'progress') return timing()?.get(ref.loopId)
  }

  return {
    async call<M extends AutomationMethod>(method: M, params: AutomationParamsMap[M], context: AgentMuxRpcCallContext) {
      // The public Core boundary fences the original local user and supplies
      // assertCurrent for authority changes while a batch is in flight.
      if (context.caller || context.routeDelegation || context.principal?.kind !== 'user')
        throw new AgentMuxError('The original local user is required.', 'CONTROL_PERMISSION_DENIED')
      const actor = context.principal.id
      const authorize = async () => { context.signal?.throwIfAborted(); await context.assertCurrent?.() }
      await authorize()
      const run = async () => {
        if (method === 'automation.list') {
          const page = catalog.list(actor, params as AutomationParamsMap['automation.list'], now())
          // Events address a durable Agent. Resolve only the selected page's local
          // bindings for display. A receipt's previous Session is not a current binding.
          const sessions = new Map<string, string | undefined>()
          if (readAgentIdentity) for (const row of page.rows) {
            if (row.ref.kind !== 'event' || row.target.kind !== 'agent' || row.agentSessionId !== undefined) continue
            const id = row.target.id
            if (!sessions.has(id)) {
              context.signal?.throwIfAborted()
              let sid: string | undefined
              try {
                const binding = await readAgentIdentity(id)
                if (binding?.agentId === id) sid = binding.currentSessionId
              } catch { /* Keep the original event available when its display identity is unknown. */ }
              sessions.set(id, sid)
            }
            const sid = sessions.get(id)
            if (sid) row.agentSessionId = sid
          }
          return page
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
