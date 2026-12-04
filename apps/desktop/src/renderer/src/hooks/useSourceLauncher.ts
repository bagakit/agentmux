import { useCallback, useEffect, useMemo, useState } from 'react'
import type { AgentMuxSpaceAgentTarget } from '@agentmux/core'
import type { AgentOpenDescription } from '@agentmux/core/agent-open-contract'
import type { AgentMuxHostExecutorInventory } from '@agentmux/core/executor-contract'
import { configValuesEqual } from '../../../shared/config-edit'
import type { ExecutorChoice } from '../lib/executors'
import type { LauncherSourceExecution } from '../lib/launcher-source'
import { api } from '../lib/api'
import { presentError } from '@agentmux/client-ui/error-presentation'

/** Visible selected-source reads only. Declarations never imply Native qualification. */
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
  const targetScope = JSON.stringify([execution?.carrier, execution?.agentTarget])
  const [contractRead, setDescription] = useState<{ key: string; value: AgentOpenDescription }>(), [contractError, setContractIssue] = useState<{ key: string; message: string }>()
  const [inventoryRead, setInventory] = useState<{ key: string; value: AgentMuxHostExecutorInventory }>(), [inventoryError, setInventoryIssue] = useState<{ key: string; message: string }>()
  const [selectedRead, setSelectedInventory] = useState<{ key: string; value: AgentMuxHostExecutorInventory }>(), [selectedError, setSelectedIssue] = useState<{ key: string; message: string }>()
  const description = contractRead && contractRead.key === sourceKey ? contractRead.value : undefined
  const inventory = inventoryRead && inventoryRead.key === targetScope ? inventoryRead.value : undefined
  const [refresh, setRefresh] = useState(0)
  const executorId = selection?.executorId
    ?? inventory?.executors.find(item => item.source !== 'provider-default' && item.availability !== 'missing')?.executorId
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
    const executor = selected === undefined ? {} : { executorId: selected, ...(checkAvailability ? { checkAvailability } : {}) }
    return agentTarget.adoptedRoute
      ? api.spaceMounts.call('routeExecutors', { ...carrier, agentTarget: { ...agentTarget, adoptedRoute: agentTarget.adoptedRoute }, ...executor }, signal).then(reply => {
        if (!configValuesEqual(reply.agentTarget, agentTarget)) throw Error('The original execution route changed. Your selection and draft are retained.')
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
    setInventory(undefined); setInventoryIssue(undefined)
    if (!active || !execution) return
    const controller = new AbortController()
    void read(undefined, controller.signal).then(value => {
      if (value.runtimeId !== execution.agentTarget.runtimeId) throw Error('The original Agent Runtime changed. Your draft and saved target are retained.')
      if (!controller.signal.aborted) setInventory({ key: targetScope, value })
    }).catch(error => { if (!controller.signal.aborted) setInventoryIssue({ key: targetScope, message: presentError(error) }) })
    return () => controller.abort()
  }, [active, targetScope, refresh])
  useEffect(() => {
    setSelectedInventory(undefined); setSelectedIssue(undefined)
    if (!active || !execution || !executorId) return
    const controller = new AbortController()
    void read(executorId, controller.signal).then(value => {
      if (value.runtimeId !== execution.agentTarget.runtimeId) throw Error('The selected declaration belongs to another Agent Runtime. The original input is retained.')
      if (!controller.signal.aborted) setSelectedInventory({ key: selectedScope, value })
    }).catch(error => { if (!controller.signal.aborted) setSelectedIssue({ key: selectedScope, message: presentError(error) }) })
    return () => controller.abort()
  }, [active, targetScope, executorId, refresh])
  // Options and launch authority come from the exact declaration. Checking a command
  // can require refreshing the remote shell environment. Do not hold that read over the draft.
  const declaration = selectedInventory?.executors.find(item => item.executorId === executorId)
  type Check = Pick<NonNullable<typeof declaration>, 'availability' | 'cause'>
  const [changed, setChanged] = useState<typeof selectedRead>()
  const [attempt, setAttempt] = useState(0)
  const [check, setCheck] = useState<{ owner: typeof selectedRead; result?: Check; pending: boolean }>()
  useEffect(() => {
    if (!active || !execution || !declaration || !selectedRead) return
    const owner = selectedRead, controller = new AbortController()
    const finish = (result: Check) => {
      if (!controller.signal.aborted) setCheck({ owner, pending: false, result })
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
    }).catch(error => finish({ availability: 'check-failed', cause: { code: 'EXECUTOR_CHECK_FAILED', message: presentError(error) } }))
    return () => controller.abort()
  }, [active, selectedRead, declaration, targetScope, attempt])
  const changedSelection = !!selectedRead && changed === selectedRead
  const checked = check && check.owner === selectedRead ? check : undefined
  const selected = useMemo(() => {
    if (!declaration || !checked?.result) return declaration
    const { cause: _prior, ...config } = declaration
    return { ...config, ...checked.result }
  }, [declaration, checked?.result])
  const executors = useMemo<ExecutorChoice[]>(() => {
    const entries = inventory?.executors ?? []
    // The exact selected read owns its Provider/revision even while the optional
    // catalogue is pending or still shows an earlier registration observation.
    const current = selected ? [selected, ...entries.filter(item => item.executorId !== selected.executorId)] : entries
    return current.map(item => ({ id: item.executorId, label: item.label, command: item.command, providerId: item.providerId, executorRevision: item.configRevision,
      source: item.source, detection: {
        state: item.availability === 'available' ? 'ready' : item.availability === 'missing' ? 'missing' : item.availability === 'check-failed' ? 'error' : 'idle',
        ...(item.cause ? { cause: item.cause, detail: `${item.cause.code}: ${item.cause.message}` } : {}),
      } }))
  }, [inventory, selected])
  return { executors, executorId, selected, description, inventoryState, inventoryIssue, readSkills,
    checking: Boolean(active && declaration && (!checked || checked.pending)), checkAgain: () => setAttempt(n => n + 1),
    issue: changedSelection ? 'The selected Agent device or configuration changed. Refresh configurations to review the current choice. Your draft is kept.'
      : (contractError && contractError.key === sourceKey ? contractError.message : undefined) ?? (selectedError && selectedError.key === selectedScope ? selectedError.message : undefined),
    ready: !changedSelection && !!selected && selected.availability !== 'missing' && (reach ? description?.contracts.externalAssociation !== null : description?.contracts.ordinaryLaunch !== null) && selected.creationContract?.ordinaryLaunch === 1,
    refresh: () => setRefresh(value => value + 1) }
}
