import { useLayoutEffect, useRef, useState } from 'react'
import type { AgentConfigurationInspection, AgentConfigurationReceipt, AgentMuxAgentSession } from '@agentmux/core'
import { parseAgentConfigurationInspection, parseAgentConfigurationReceipt } from '@agentmux/core/agent-configuration'
import { agentCurrentModel, agentModelOption } from '@agentmux/core/agent-information'
import { mintObjectId } from '@agentmux/core/object-id'
import { SearchChoiceDialog, SearchChoiceOption } from '@agentmux/client-ui/widgets/search-choice'
import { getDeviceWorkface } from '../recovery/device-workface'
import type { MobileModelIntent } from '../recovery/model-intents'
import { errorMessage } from './delivery'
import { mobileCapability, type MobileConversationClient } from './mobile-conversation-client'

type Inspection = Extract<AgentConfigurationInspection, { kind: 'configuration' }>
type Selection = { inspection: Inspection; baseline: string | undefined; recordId: string | null; ownerInstanceId: string }

/** Only a visible, ordinary Session owns this picker. No configuration RPC on mount or typing. */
export function MobileModelPicker({ client, session, runtimeId, writable }: {
  client: MobileConversationClient; session: AgentMuxAgentSession; runtimeId: string; writable: boolean
}) {
  const { agentSessionId, providerId, hostId } = session
  const runId = session.run.runId, nativeId = session.nativeHandle?.sessionId
  const device = getDeviceWorkface()
  const readIntent = () => device.modelIntent(runtimeId, agentSessionId)
  const [intent, showIntent] = useState(readIntent)
  const [open, setOpen] = useState(false)
  const [selection, setSelection] = useState<Selection>()
  const [feedback, setFeedback] = useState('')
  const [busy, setBusy] = useState('')
  const pending = useRef(false), mounted = useRef(false), canSet = useRef(writable)
  canSet.current = writable
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const changed = '原对话或模型列表已更新，请重新读取。'
  const confirmOwner = (expected?: string) => {
    const owner = client.runtimeOwnerIdentity?.()
    if (!mounted.current || owner?.runtimeId !== runtimeId || !owner.ownerInstanceId || expected && expected !== owner.ownerInstanceId)
      throw new Error('原 Mac 连接已变化，请返回原对话核对。')
    return { runtimeId, ownerInstanceId: owner.ownerInstanceId }
  }
  function currentSession() {
    const current = mobileCapability(client, 'agentSession')(agentSessionId)
    if (current.agentSessionId !== agentSessionId || current.hostId !== hostId || current.run.runId !== runId ||
        current.providerId !== providerId || current.nativeHandle?.sessionId !== nativeId ||
        current.nativeHandle?.kind === 'provider' && current.nativeHandle.providerId !== providerId) throw new Error(changed)
    return current
  }
  async function perform(label: string, operation: () => Promise<void>) {
    if (pending.current) return
    pending.current = true
    setBusy(label); setFeedback('')
    try { await operation() }
    catch (error) { if (mounted.current) setFeedback(errorMessage(error)) }
    finally {
      pending.current = false
      if (mounted.current) { setBusy(''); showIntent(readIntent()) }
    }
  }
  function refresh() {
    void perform('正在读取模型…', async () => {
      setSelection(undefined)
      if (readIntent()) return
      const fence = confirmOwner(), recordId = device.recordIdentity()
      const baseline = currentSession().nativeConfiguration?.revision
      const input = { hostId: 'local', agentSessionId, expectedRun: { runId } }
      const result = parseAgentConfigurationInspection(await mobileCapability(client, 'forwardRpc')('agent.configuration.inspect', input, {}, fence), input)
      confirmOwner(fence.ownerInstanceId)
      if (result.kind !== 'configuration' || result.target.providerId !== providerId || device.recordIdentity() !== recordId ||
          currentSession().nativeConfiguration?.revision !== baseline && currentSession().nativeConfiguration?.revision !== result.snapshot?.revision ||
          result.snapshot?.observation && result.snapshot.observation.nativeSessionId !== nativeId) throw new Error(changed)
      setSelection({ inspection: result, recordId, baseline, ownerInstanceId: fence.ownerInstanceId })
    })
  }
  async function accept(original: MobileModelIntent, recordId: string | null, value: AgentConfigurationReceipt | null) {
    if (!value) throw new Error('尚未查到原回执。')
    const receipt = parseAgentConfigurationReceipt(value, original.request)
    if (receipt.phase !== 'settled' || receipt.outcome === 'unknown' || receipt.diskDurability !== 'confirmed') {
      throw new Error(receipt.issue ?? '原回执尚未确认。')
    }
    await device.forgetModelIntent(receipt.operationId, recordId)
    if (mounted.current) setFeedback(receipt.outcome === 'applied' ? '原切换请求已生效，可刷新查看当前模型。' : receipt.issue ?? '原请求未生效，请刷新模型列表。')
  }
  function inspect(original: MobileModelIntent) {
    void perform('正在核对原回执…', async () => {
      const fence = confirmOwner(), recordId = device.recordIdentity()
      const input = { hostId: 'local', agentSessionId, operationId: original.request.operationId }
      const result = parseAgentConfigurationInspection(await mobileCapability(client, 'forwardRpc')('agent.configuration.inspect', input, {}, fence), input)
      await accept(original, recordId, result.kind === 'operation' ? result.operation : null)
    })
  }
  function apply(source: Selection, value: string) {
    void perform('正在切换模型…', async () => {
      const { target, snapshot } = source.inspection, model = agentModelOption(snapshot)
      const check = () => {
        const fence = confirmOwner(source.ownerInstanceId)
        const current = currentSession().nativeConfiguration
        if (!canSet.current || source.recordId !== device.recordIdentity() ||
            current?.revision !== source.baseline && current?.revision !== snapshot?.revision ||
            current?.observation?.state === 'unconfirmed' && current.revision === snapshot?.revision) throw new Error(changed)
        return fence
      }
      if (!model || !snapshot || snapshot.observation?.state === 'unconfirmed' || model.currentValue === value ||
          !model.choices.some(choice => choice.value === value)) throw new Error(changed)
      check()
      setSelection(undefined)
      const request = { target, configId: model.id, value, expectedRevision: snapshot.revision, operationId: mintObjectId() }
      const { intent: original, recordId } = await device.retainModelIntent({ runtimeId, request }, source.recordId)
      if (original.request.operationId !== request.operationId) return
      // After this point the original operation is durable. Only proof of non-dispatch or its own receipt can clear it.
      let dispatched = false, receipt: AgentConfigurationReceipt
      try {
        const fence = check()
        const forward = mobileCapability(client, 'forwardRpc')
        dispatched = true
        receipt = await forward('agent.configuration.set', original.request, {}, fence)
      } catch (error) {
        if (!dispatched || (error as { controlFailure?: { disposition?: string } } | null)?.controlFailure?.disposition === 'not_applied')
          await device.forgetModelIntent(request.operationId, recordId)
        throw error
      }
      await accept(original, recordId, receipt)
    })
  }
  const snapshot = selection?.inspection.snapshot, option = agentModelOption(snapshot)
  const current = agentCurrentModel(null, snapshot)
  const label = busy || (intent ? '待核对' : '模型')
  return <SearchChoiceDialog open={open} onOpenChange={next => { setOpen(next); if (next) refresh() }}
    label="下一轮模型" searchLabel="查找模型" clearLabel="清除模型查询" className="mobile-command-menu mobile-model-menu"
    trigger={<button type="button" className="composer-tool mobile-model-picker" aria-label="下一轮模型" data-pending={Boolean(intent)}>
      <span>{busy ? '处理中' : label}</span>
    </button>}>
    {query => {
      const matches = option?.choices.filter(item => [item.name, item.value, item.group?.name].some(text => text?.toLocaleLowerCase().includes(query))) ?? []
      return <>
        <div className="mobile-model-menu__heading">
          <strong>下一轮模型</strong>
          <button type="button" className="mobile-text-button" disabled={Boolean(busy)}
            onClick={() => intent ? inspect(intent) : refresh()}>{intent ? '核对原回执' : '刷新'}</button>
        </div>
        {intent && <p className="mobile-command-menu__empty" role="status">切换至 {intent.request.value} 的结果待核对，未重发。</p>}
        {(busy || feedback) && <p className="mobile-command-menu__empty" role="status">{busy || feedback}</p>}
        {selection && !intent && <>
          <p className="mobile-command-menu__empty">{current ? '当前选择 · ' + (current.name ?? current.id)
            : option ? '当前模型尚未确认，请刷新。' : '原会话没有提供可切换的模型。'}</p>
          {option && !matches.length && <p className="mobile-command-menu__empty">{query ? '没有匹配的模型' : '暂无其他可选模型'}</p>}
          <div className="mobile-command-menu__list">
            {matches.map(choice => <SearchChoiceOption key={choice.value} aria-pressed={current?.id === choice.value}
              disabled={Boolean(busy) || !current || current.id === choice.value || !writable}
              className="mobile-posture-menu__item" onClick={() => apply(selection, choice.value)}>
              <strong>{choice.name}</strong>
              {(choice.group || choice.description) && <small>{[choice.group?.name, choice.description].filter(Boolean).join(' · ')}</small>}
            </SearchChoiceOption>)}
          </div>
        </>}
      </>
    }}
  </SearchChoiceDialog>
}
