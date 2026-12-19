import { useCallback, useEffect, useMemo, useState } from 'react'
import type { AgentMuxSpaceAgentTarget } from '@agentmux/core'
import type { AgentOpenDescription } from '@agentmux/core/agent-open-contract'
import type { AgentMuxHostExecutorInventory, AgentMuxHostExecutorDescriptor } from '@agentmux/core/executor-contract'
import { configValuesEqual } from '../../../shared/config-edit'
import { hostExecutorChoice } from '../lib/executors'
import type { LauncherSourceExecution } from '../lib/launcher-source'
import { api } from '../lib/api'
import { presentError } from '@agentmux/client-ui/error-presentation'

class ChangedExecutionTarget extends Error {}

type Check = Pick<AgentMuxHostExecutorDescriptor, 'availability' | 'cause'>
const identity = (item: AgentMuxHostExecutorDescriptor) => JSON.stringify([item.providerId, item.executorId, item.configRevision])

/** Declarations and observations have different lifetimes. Only the execution owner can confirm either. */
export function useSourceLauncher(selection: LauncherSourceExecution | undefined, active: boolean) {
  const execution = useMemo(() => {
    if (!selection) return undefined
    const source = { hostId: selection.target.hostId, expectedRuntimeId: selection.target.reference.runtimeId }
    if (selection.kind === 'source-coordinator') {
      const { hostId, runtimeId, homeDirectory } = selection.coordinator
      const agentTarget: AgentMuxSpaceAgentTarget = { hostId: 'local', runtimeId }
      return { source, carrier: { hostId, expectedRuntimeId: runtimeId }, agentTarget, workspacePath: homeDirectory }
    }
    const { agentTarget } = selection
    return { source, carrier: source, agentTarget, workspacePath: agentTarget.runtimeId === source.expectedRuntimeId ? selection.project.path : null }
  }, [selection])
  const sourceKey = JSON.stringify(execution?.source ?? null)
  const reach = selection?.kind === 'source-coordinator'
  const targetScope = JSON.stringify([execution?.source, execution?.carrier, execution?.agentTarget, selection?.target.reference.spaceId])
  const [contractRead, setDescription] = useState<{ key: string; value: AgentOpenDescription }>(), [contractError, setContractIssue] = useState<{ key: string; message: string }>()
  const [inventoryRead, setInventory] = useState<{ key: string; value: AgentMuxHostExecutorInventory }>(), [inventoryError, setInventoryIssue] = useState<{ key: string; message: string }>()
  const [selectedRead, setSelectedInventory] = useState<{ key: string; value: AgentMuxHostExecutorInventory }>(), [selectedError, setSelectedIssue] = useState<{ key: string; message: string }>()
  const description = contractRead && contractRead.key === sourceKey ? contractRead.value : undefined
  const inventory = inventoryRead && inventoryRead.key === targetScope ? inventoryRead.value : undefined
  const [observations, setObservations] = useState<{ scope: string; results: Map<string, Check> }>()
  const results = observations?.scope === targetScope ? observations.results : undefined
  const choices = useMemo(() => (inventory?.executors ?? []).map(item => {
    const observation = results?.get(identity(item))
    return observation ? { ...item, ...observation } : item
  }), [inventory, results])
  const [refresh, setRefresh] = useState(0)
  // Background checks update evidence, never the user's choice or the owner of a draft.
  const executorId = selection?.executorId
    ?? inventory?.executors.find(item => item.source !== 'provider-default' && item.availability === 'available')?.executorId
    ?? inventory?.executors.find(item => item.source !== 'provider-default' && (item.rotation || item.availability !== 'missing'))?.executorId
    ?? inventory?.executors.find(item => item.availability === 'available')?.executorId
  const selectedScope = JSON.stringify([targetScope, executorId])
  const selectedInventory = selectedRead && selectedRead.key === selectedScope ? selectedRead.value : undefined
  const inventoryIssue = inventoryError?.key === targetScope ? inventoryError.message : undefined
  const inventoryState = !selection || !active ? 'idle' : inventory ? 'ready' : inventoryIssue ? 'unavailable' : 'pending'
  useEffect(() => {
    setDescription(undefined); setContractIssue(undefined)
    if (!active || !execution) return
    const controller = new AbortController()
    void api.spaceMounts.call('describe', execution.source, controller.signal).then(value => {
      if (controller.signal.aborted) return
      if (value.sourceIssue) { setContractIssue({ key: sourceKey, message: value.sourceIssue.message }); return }
      setDescription({ key: sourceKey, value })
    })
      .catch(error => { if (!controller.signal.aborted) setContractIssue({ key: sourceKey, message: presentError(error) }) })
    return () => controller.abort()
  }, [active, sourceKey, refresh])
  function read(selected?: string, signal?: AbortSignal, checkAvailability?: true) {
    if (!execution) throw Error('Choose the original project and Agent target.')
    const { carrier, agentTarget } = execution
    const executor = { ...(selected === undefined ? {} : { executorId: selected }), ...(checkAvailability ? { checkAvailability } : {}) }
    return agentTarget.adoptedRoute
      ? api.spaceMounts.call('routeExecutors', { ...carrier, agentTarget: { ...agentTarget, adoptedRoute: agentTarget.adoptedRoute }, ...executor }, signal).then(reply => {
        if (!configValuesEqual(reply.agentTarget, agentTarget)) throw new ChangedExecutionTarget('The original execution route changed. Your selection and draft are retained.')
        return reply.inventory
      })
      : api.spaceMounts.call('executors', { ...carrier, agentHostId: agentTarget.hostId, ...executor }, signal)
  }
  const readSkills = useCallback(async (executorId: string, providerId: string, executorRevision: string | undefined) => {
    if (!execution || !executorRevision) throw Error('The original Source Executor is unavailable for Skills discovery.')
    const { carrier, agentTarget, workspacePath } = execution
    const page = await api.spaceMounts.call('skills', { ...carrier, selection: {
      hostId: agentTarget.hostId, expectedRuntimeId: agentTarget.runtimeId, workspacePath, executorId, executorRevision,
      ...(agentTarget.adoptedRoute ? { adoptedRoute: agentTarget.adoptedRoute } : {})
    } })
    if (page.providerId !== providerId) throw Error('The original Executor Provider changed. Reselect it to read Skills.')
    return page.skills
  }, [execution])
  useEffect(() => {
    setInventoryIssue(undefined)
    if (!active || !execution) return
    const controller = new AbortController()
    void read(undefined, controller.signal).then(value => {
      if (value.runtimeId !== execution.agentTarget.runtimeId) throw Error('The original Agent Runtime changed. Your draft and saved target are retained.')
      if (controller.signal.aborted) return
      setInventory({ key: targetScope, value })
      // Nothing else to probe when the selected declaration covers the entire configured roster.
      const configured = value.executors.filter(item => item.source !== 'provider-default')
      if (!configured.some(item => item.executorId !== (selection?.executorId ?? configured[0]?.executorId))) return
      const initial = observations?.scope === targetScope ? observations.results : undefined
      return read(undefined, controller.signal, true).then(batch => {
        if (controller.signal.aborted) return
        if (batch.runtimeId !== execution.agentTarget.runtimeId) throw Error('The Agent device changed. Refresh its configurations.')
        const valid = new Set(configured.map(identity))
        setObservations(previous => {
          const prior = previous?.scope === targetScope ? previous.results : undefined
          const results = new Map<string, Check>()
          for (const item of batch.executors) {
            const id = identity(item)
            if (!valid.has(id)) continue
            const current = prior?.get(id)
            // An individual check completed while the roster was in flight.
            results.set(id, current && current !== initial?.get(id) ? current : { availability: item.availability, ...(item.cause ? { cause: item.cause } : {}) })
          }
          return { scope: targetScope, results }
        })
      })
    }).catch(error => { if (!controller.signal.aborted) setInventoryIssue({ key: targetScope, message: presentError(error) }) })
    return () => controller.abort()
  }, [active, targetScope, refresh])
  useEffect(() => {
    setSelectedIssue(undefined)
    if (!active || !execution || !executorId) return
    const controller = new AbortController()
    void read(executorId, controller.signal).then(value => {
      if (value.runtimeId !== execution.agentTarget.runtimeId) throw new ChangedExecutionTarget('The selected declaration belongs to another Agent Runtime. The original input is retained.')
      if (!controller.signal.aborted) setSelectedInventory({ key: selectedScope, value })
    }).catch(error => {
      if (controller.signal.aborted) return
      if (error instanceof ChangedExecutionTarget) setSelectedInventory(undefined)
      setSelectedIssue({ key: selectedScope, message: presentError(error) })
    })
    return () => controller.abort()
  }, [active, targetScope, executorId, refresh])
  // Options and launch authority come from the exact declaration. Checking a command
  // can require refreshing the remote shell environment. Do not hold that read over the draft.
  const declaration = selectedInventory?.executors.find(item => item.executorId === executorId)
  const [changed, setChanged] = useState<typeof selectedRead>()
  const [attempt, setAttempt] = useState(0)
  const [check, setCheck] = useState<{ owner: typeof selectedRead; result?: Check; pending: boolean }>()
  useEffect(() => {
    if (!active || !execution || !declaration || !selectedRead) return
    const owner = selectedRead, controller = new AbortController()
    const finish = (result: Check) => {
      if (controller.signal.aborted) return
      setCheck({ owner, pending: false, result })
      setObservations(previous => {
        const results = new Map(previous?.scope === targetScope ? previous.results : undefined)
        results.set(identity(declaration), result)
        return { scope: targetScope, results }
      })
    }
    setCheck(prior => ({ ...(prior?.owner === owner ? prior : {}), owner, pending: true }))
    void read(declaration.executorId, controller.signal, true).then(value => {
      const item = value.executors.find(candidate => candidate.executorId === declaration.executorId)
      if (value.runtimeId !== execution.agentTarget.runtimeId || !item || item.configRevision !== declaration.configRevision ||
          item.providerId !== declaration.providerId) {
        if (!controller.signal.aborted) {
          setChanged(owner)
          setCheck({ owner, pending: false })
        }
        return
      }
      finish({ availability: item.availability, ...(item.cause ? { cause: item.cause } : {}) })
    }).catch(error => {
      if (error instanceof ChangedExecutionTarget) {
        if (!controller.signal.aborted) setChanged(owner)
        return
      }
      finish({ availability: 'check-failed', cause: { code: 'EXECUTOR_CHECK_FAILED', message: presentError(error) } })
    })
    return () => controller.abort()
  }, [active, selectedRead, declaration, targetScope, attempt])
  const changedSelection = !!selectedRead && changed === selectedRead
  const checked = check && check.owner === selectedRead ? check : undefined
  const selected = useMemo(() => {
    if (!declaration) return undefined
    const result = checked?.result ?? results?.get(identity(declaration))
    if (!result) return declaration
    const { cause: _prior, ...config } = declaration
    return { ...config, ...result }
  }, [declaration, checked?.result, results])
  const executors = useMemo(() => {
    const roster = choices.map(item => hostExecutorChoice(item.executorId === selected?.executorId ? selected : item))
    if (selected && !choices.some(item => item.executorId === selected.executorId)) roster.push(hostExecutorChoice(selected))
    return roster
  }, [choices, selected])
  const hasAlternative = executors.some(item => item.id !== executorId && item.detection?.state !== 'missing' &&
    (item.source !== 'provider-default' || item.detection?.state === 'ready'))
  return { executors, executorId, selected, description, inventoryState, inventoryIssue, readSkills, hasAlternative,
    checking: Boolean(active && declaration && (!checked || checked.pending)), checkAgain: () => setAttempt(n => n + 1),
    issue: changedSelection ? 'The selected Agent device or configuration changed. Refresh configurations to review the current choice. Your draft is kept.'
      : selectedInventory && !declaration ? 'This configuration is no longer registered on the selected Agent device. Refresh or choose another configuration.'
      : (contractError && contractError.key === sourceKey ? contractError.message : undefined) ?? (selectedError && selectedError.key === selectedScope ? selectedError.message : undefined),
    ready: !changedSelection && !!selected && (selected.rotation || selected.availability !== 'missing') && (reach ? description?.contracts.externalAssociation !== null : description?.contracts.ordinaryLaunch !== null) && selected.creationContract?.ordinaryLaunch === 1,
    refresh: () => setRefresh(value => value + 1) }
}
