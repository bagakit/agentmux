import './mobile-lan-crypto.setup'
import { act, useLayoutEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getDeviceWorkface, emptyDeviceWorkface, DeviceWorkfaceStore } from '../src/recovery/device-workface'
import { MobileGoalsSurface } from '../src/goals/MobileGoalsSurface'
import { mobileGoalDraftSource } from '../src/goals/useGoalDraft'
import { formatGoalAddress } from '@agentmux/core/sharing'
import type { AgentMuxRpcGoal, AgentMuxRpcParams, AgentMuxRpcResult } from '@agentmux/core'

;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
const mounts: { root: Root; element: HTMLDivElement }[] = []
const goalOwner = { runtimeId: 'private-goal-runtime', ownerInstanceId: 'original-goal-process' }
beforeEach(async () => { localStorage.clear(); await getDeviceWorkface().replaceBackup(emptyDeviceWorkface()) })
afterEach(async () => { for (const view of mounts.splice(0)) { await act(async () => view.root.unmount()); view.element.remove() } vi.useRealTimers() })
const original: AgentMuxRpcGoal = {
  id: 'goal-original', title: '原目标', description: '原用户意图', status: 'done', priority: 'high', projectId: 'project-original', projectName: '原项目',
  sessionIds: ['session-exact'], createdAt: 1, updatedAt: 2, source: 'session', activityLog: ['原活动'],
  assigneeSessionIds: ['session-exact'], supervisorSessionId: 'session-exact', participations: [],
  alignment: { summary: '当前提案', criteria: [{ id: 'criterion-original', text: '真实成功标准' }, { id: 'missing', text: '未核对标准' }], openQuestions: ['重要未决问题'], revision: 3, confirmedAt: null },
  grounding: { alignmentRevision: 2, summary: '原结果报告', checks: [{ criterionId: 'criterion-original', outcome: 'unknown', evidence: ['src/result.ts:42'], note: '尚未查证' }], submissionId: 'report-original', acceptedAt: null }
}
const question = { id: 'original-question', question: '保留哪份结果？', context: '两份结果均可用。', basis: 'basis', askedAt: 5,
  askedBy: { agentSessionId: 'session-exact', hostId: 'local', runtimeId: goalOwner.runtimeId },
  options: [{ id: 'draft', label: '原稿', consequence: '能继续修改。' }, { id: 'copy', label: '副本', consequence: '保留批注。' }], recommendedId: 'copy' }
const expectedOwner = { runtimeId: goalOwner.runtimeId, namespace: 'first-store' }
const pending: AgentMuxRpcGoal = { ...original, status: 'in_progress', updatedAt: 5, decisionRequests: [question],
  address: formatGoalAddress(original.id, goalOwner.runtimeId, expectedOwner.namespace) }
const otherStore = formatGoalAddress(original.id, goalOwner.runtimeId, 'other-store')
const resolvedGoal = (kind: 'answer' | 'withdraw', operationId = 'other-operation'): AgentMuxRpcGoal => ({
  ...pending, updatedAt: 6, decisionRequests: [{ ...question, resolution: kind === 'answer'
    ? { kind, operationId, optionId: 'draft', at: 6, by: { kind: 'device', id: 'phone' } }
    : { kind, at: 6, operationId } }]
})
async function mount(initial = [original], onBackChange?: (back: (() => void) | null) => void, initialGoal?: string) {
  let goals = structuredClone(initial)
  const decide = vi.fn<(params: AgentMuxRpcParams<'goal.decision'>) => Promise<AgentMuxRpcResult<'goal.decision'>>>()
  const forwardRpc = vi.fn(async (method: string, params: any) => {
    if (method === 'goal.decision') return decide(params)
    if (method === 'goal.ls') return { goals: goals.filter(goal => !params.status || goal.status === params.status).slice(0, params.limit ?? 100) }
    if (method === 'space.ls') return { catalog: { agentPresentation: [{ agentSessionId: 'session-exact', name: '原 Agent 名称', project: '原 Agent 项目', recap: { text: '原 recap', source: '原来源' }, state: 'working', detail: '原 detail', providerId: 'codex', group: 'working' }] } }
    if (method === 'goal.inspect') return { goal: goals.find(goal => params.creationOperationId ? (goal as any).creationOrigin?.operationId === params.creationOperationId : goal.id === params.goalId) ?? null }
    if (method === 'goal.decisions') return { goalId: params.goalId, decisions: [{ id: 'original-decision', question: '原决策', decision: 'project-original', rationale: '原理由', createdAt: 1, actorId: null }] }
    if (method === 'goal.link-session') { goals = goals.map(goal => goal.id === params.goalId ? { ...goal, updatedAt: goal.updatedAt + 1, sessionIds: [...goal.sessionIds, params.sessionId] } : goal); return { goal: goals.find(goal => goal.id === params.goalId), receipt: { goalId: params.goalId, sessionId: params.sessionId } } }
    if (method === 'goal.link-project') { goals = goals.map(goal => goal.id === params.goalId ? { ...goal, updatedAt: goal.updatedAt + 1, projectId: params.projectId } : goal); return { goal: goals.find(goal => goal.id === params.goalId), receipt: { goalId: params.goalId, projectId: params.projectId } } }
    if (method === 'app.snapshot') return { projects: [{ projectId: 'project-original', name: '原项目' }], sessions: [{ session: { agentSessionId: 'session-exact', providerId: 'codex' } }], unavailable: [] }
    if (method === 'goal.assign' || method === 'goal.handoff') { goals = goals.map(goal => goal.id === params.goalId ? { ...goal, assigneeSessionIds: params.assigneeSessionIds, supervisorSessionId: params.supervisorSessionId, updatedAt: goal.updatedAt + 1, sessionIds: [...new Set([...goal.sessionIds, ...params.assigneeSessionIds, ...(params.sessionId ? [params.sessionId] : [])])] } : goal); return { goal: goals.find(goal => goal.id === params.goalId), receipt: { goalId: params.goalId, sessionId: params.sessionId ?? null, startRequested: false } } }
    if (method === 'goal.start') { goals = goals.map(goal => goal.id === params.goalId ? { ...goal, updatedAt: goal.updatedAt + 1, status: 'in_progress' as const } : goal); return { goal: goals.find(goal => goal.id === params.goalId), receipt: { goalId: params.goalId, sessionId: params.sessionId ?? goals.find(goal => goal.id === params.goalId)!.assigneeSessionIds[0] ?? null } } }
    if (method === 'goal.delete') { const goal = goals.find(goal => goal.id === params.goalId)!; goals = goals.filter(goal => goal.id !== params.goalId); return { goal, receipt: { goalId: params.goalId, deletedAt: 4 } } }
    if (method === 'goal.create') { const goal = { ...original, id: 'AbCdEfg12345', creationOrigin: { operationId: params.operationId }, title: params.title, description: params.description, status: params.status, sessionIds: [], projectId: params.projectId ?? null, projectName: params.projectId ? '原项目' : null, alignment: undefined, grounding: undefined }; goals.push(goal); return { goal, receipt: { goalId: goal.id, createdAt: 3 } } }
    if (method === 'goal.discuss') return { goal: goals.find(goal => goal.id === params.goalId), receipt: { route: 'discussion', goalId: params.goalId, mode: params.mode, operationId: params.operationId, tabId: 'original-goal-tab', regionId: 'original-goal-region', hostId: 'local', agentSessionId: 'session-exact' } }
    if (method === 'goal.update') {
      const previous = goals.find(goal => goal.id === params.goalId)!
      if (params.expectedUpdatedAt !== undefined && params.expectedUpdatedAt !== previous.updatedAt) throw new Error('Goal version conflict')
      const goal = { ...previous, ...params.patch, updatedAt: previous.updatedAt + 1 }
      goals = goals.map(value => value.id === goal.id ? goal : value)
      return { goal, receipt: { goalId: goal.id, updatedAt: goal.updatedAt } }
    }
    throw new Error(`Unexpected RPC ${method}`)
  })
  const element = document.createElement('div'); document.body.append(element)
  const root = createRoot(element); mounts.push({ root, element })
  const openSession = vi.fn(), client = { forwardRpc, runtimeOwnerIdentity: () => ({ ...goalOwner, availability: 'connected' }) } as any
  const render = async (visible = true, connected = true, wide = false) => { await act(async () => root.render(<MobileGoalsSurface client={client} connected={connected} visible={visible} wide={wide} openSession={openSession}
    {...(initialGoal ? { initialContext: { goalId: initialGoal, mode: 'detail', discussion: null } } : {})} {...(onBackChange ? { onBackChange } : {})} />)) }
  await render()
  const openGoal = async (name = original.title) => {
    const row = [...element.querySelectorAll('.mobile-goals-list button')].find(node => node.querySelector('strong')?.textContent === name && !node.closest('[hidden]'))
    expect(row, name).toBeDefined()
    await act(async () => (row as HTMLButtonElement).click())
  }
  const click = async (text: string) => { const button = [...element.querySelectorAll('button')].find(button => (button.getAttribute('aria-label') ?? button.textContent) === text && !button.closest('[hidden]')); expect(button).toBeDefined(); await act(async () => button!.click()) }
  const text = async (input: HTMLInputElement | HTMLTextAreaElement, value: string) => { await act(async () => { Object.getOwnPropertyDescriptor(input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value')!.set!.call(input, value); input.dispatchEvent(new Event('input', { bubbles: true })) }) }
  const change = async (label: string, value: string) => { const input = [...element.querySelectorAll(`[aria-label="${label}"]`)].find(node => !node.closest('[hidden]')) as HTMLSelectElement; await act(async () => { input.value = value; input.dispatchEvent(new Event('change', { bubbles: true })) }) }
  return { element, root, client, forwardRpc, decide, openSession, openGoal, click, change, render, text }
}

describe('Mobile Goals original owner slice', () => {
  async function retainOriginalAnswer() {
    const device = getDeviceWorkface()
    const intent = { kind: 'answer' as const, phase: 'unknown' as const, ...expectedOwner, goalId: pending.id, decisionId: question.id,
      optionId: 'copy', operationId: 'keep-original', deviceHostId: null, deviceKeyFingerprint: null, deviceRecordId: device.recordIdentity()!, origin: location.origin }
    await device.retainGoalIntent(intent)
    device.releaseGoalIntent(intent)
    return intent
  }
  const savedAnswers = () => new DeviceWorkfaceStore(() => localStorage).snapshot().record.goalIntents
  it.each(['legacy', 'legacy-no-address', 'unaddressed', 'changed-instance'] as const)('keeps an unresolved %s decision read-only without creating another operation', async kind => {
    const device = getDeviceWorkface()
    const intent = { kind: 'answer' as const, phase: 'unknown' as const, runtimeId: goalOwner.runtimeId, goalId: pending.id, decisionId: question.id,
      optionId: 'copy', operationId: 'unresolved', deviceHostId: null, deviceKeyFingerprint: null, deviceRecordId: device.recordIdentity()!, origin: location.origin,
      ...(kind.startsWith('legacy') ? {} : { ownerInstanceId: kind === 'unaddressed' ? goalOwner.ownerInstanceId : 'past-process' }) }
    await device.retainGoalIntent(intent)
    device.releaseGoalIntent(intent)
    const { address: _missing, ...unaddressed } = pending
    const view = await mount([kind === 'changed-instance' || kind === 'legacy-no-address' ? unaddressed : pending])
    await view.openGoal()
    expect(view.element.querySelector<HTMLInputElement>('input[value="draft"]')?.disabled).toBe(true)
    expect(view.element.querySelector('input[type=radio]:checked')).toBeNull()
    await view.click('重新读取目标')
    expect(view.element.querySelector('.mobile-goal-question')?.textContent).not.toContain('重试提交决定')
    expect(view.decide).not.toHaveBeenCalled()
    expect(savedAnswers()).toEqual([intent])
    const { ownerInstanceId: _originalInstance, ...identity } = intent
    await expect(Promise.resolve().then(() => device.retainGoalIntent({ ...identity, ...expectedOwner,
      operationId: 'replacement', optionId: 'draft' }))).rejects.toThrow('还没确认')
    expect(savedAnswers()).toEqual([intent])
  })
  it('does not reuse a durable answer for the same operation with a different choice', async () => {
    const intent = await retainOriginalAnswer()
    const peer = new DeviceWorkfaceStore(() => localStorage)
    const write = vi.spyOn(localStorage, 'setItem')
    await expect(peer.retainGoalIntent({ ...intent, optionId: 'draft' })).rejects.toThrow('还没确认')
    peer.releaseGoalIntent(intent)
    expect(write).not.toHaveBeenCalled()
    expect(savedAnswers()).toEqual([intent])
  })
  it('keeps the durable original answer reusable after a failed receipt write', async () => {
    const intent = await retainOriginalAnswer()
    const device = getDeviceWorkface()
    const writes = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('Storage unavailable') })
    await device.settleGoalIntent(intent, 'unknown', device.recordIdentity(), intent)
    expect(writes).toHaveBeenCalledTimes(1)
    const issue = device.snapshotIssue()
    expect(issue).toBeTruthy()
    await device.retainGoalIntent(intent)
    device.releaseGoalIntent(intent)
    expect(device.snapshotIssue()).toBe(issue)
    expect(writes).toHaveBeenCalledTimes(1)
    expect(savedAnswers()).toEqual([intent])
  })
  it('reuses a durable identical answer without a second device write before explicit dispatch', async () => {
    const intent = await retainOriginalAnswer()
    const view = await mount([pending])
    await view.openGoal()
    await view.click('核对决定')
    expect(view.decide).not.toHaveBeenCalled()
    const writes = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('No space for a second copy') })
    let attempts = -1
    view.decide.mockImplementationOnce(async params => {
      attempts = writes.mock.calls.length
      writes.mockRestore()
      return { goal: { ...pending, updatedAt: 6, decisionRequests: [{ ...question, resolution: { kind: 'answer', optionId: intent.optionId, operationId: params.operationId, at: 6, by: { kind: 'device', id: 'phone' } } }] },
        receipt: { goalId: pending.id, operationId: params.operationId, decisionId: question.id } }
    })
    await view.click('重试提交决定')
    expect(view.decide).toHaveBeenCalledExactlyOnceWith({ goalId: pending.id, operationId: intent.operationId, expectedOwner,
      action: { kind: 'answer', decisionId: question.id, optionId: intent.optionId } })
    expect(attempts).toBe(0)
    expect(savedAnswers()).toEqual([])
  })
  it('uses the saved namespace before the first cold inspect and rejects a foreign withdrawal', async () => {
    const intent = await retainOriginalAnswer()
    const view = await mount([{ ...resolvedGoal('withdraw'), address: otherStore }], undefined, pending.id)
    expect(view.forwardRpc.mock.calls.filter(([method]) => method === 'goal.inspect').map(([, params]) => params))
      .toEqual([{ goalId: pending.id, expectedOwner }])
    expect(view.element.textContent).not.toContain('主管已撤回问题')
    expect(savedAnswers()).toEqual([intent])
    expect(view.forwardRpc.mock.calls.filter(([method]) => method === 'goal.decision')).toHaveLength(0)
    await view.render(false)
    view.forwardRpc.mockResolvedValueOnce({ goal: pending })
    await view.render()
    expect(view.element.querySelector<HTMLInputElement>('input[value="copy"]')?.checked).toBe(true)
    expect(view.element.textContent).toContain('核对决定')
  })
  it('keeps separate choices for the same decision ID in two Goal stores', async () => {
    const intent = await retainOriginalAnswer()
    const alternate = { ...pending, address: otherStore }
    const view = await mount([alternate])
    expect(view.element.querySelector('.mobile-goals-list')?.textContent).toContain('待你决定')
    await view.openGoal()
    expect(view.element.querySelector('input[type=radio]:checked')).toBeNull()
    await act(async () => view.element.querySelector<HTMLInputElement>('input[value="draft"]')!.click())
    view.decide.mockRejectedValueOnce(new Error('Unknown in second store'))
    await view.click('提交决定')
    expect(savedAnswers()).toMatchObject([intent, { namespace: otherStore.namespace, optionId: 'draft', phase: 'unknown' }])
    view.forwardRpc.mockResolvedValueOnce({ goal: { ...resolvedGoal('withdraw'), address: otherStore } })
    await view.click('核对决定')
    expect(view.element.textContent).toContain('主管已撤回问题')
    expect(savedAnswers()).toEqual([intent])
  })
  it('does not downgrade a saved decision when the directory temporarily loses its address', async () => {
    const intent = await retainOriginalAnswer()
    const { address: _missing, ...unaddressed } = pending
    const view = await mount([unaddressed])
    await view.openGoal()
    expect(view.forwardRpc.mock.calls.find(([method]) => method === 'goal.inspect')?.[1]).toEqual({ goalId: pending.id, expectedOwner })
    const radio = view.element.querySelector<HTMLInputElement>('input[value="draft"]')!
    expect(radio.disabled).toBe(true)
    expect(view.element.querySelector('.mobile-goal-question')?.textContent).toContain('重新读取目标')
    view.forwardRpc.mockResolvedValueOnce({ goal: pending })
    await view.click('重新读取目标')
    expect(view.element.querySelector<HTMLInputElement>('input[value="copy"]')?.checked).toBe(true)
    expect(view.decide).not.toHaveBeenCalled()
    expect(savedAnswers()).toEqual([intent])
  })
  it('keeps the saved operation when writing the unknown receipt fails, then submits only on explicit retry', async () => {
    const view = await mount([pending])
    await view.openGoal()
    await act(async () => view.element.querySelector<HTMLInputElement>('input[value="draft"]')!.click())
    view.decide.mockImplementationOnce(async () => {
      vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => { throw new Error('Storage unavailable') })
      throw new Error('Transport interrupted')
    }).mockImplementation(async params => ({
      goal: resolvedGoal('answer', params.operationId), receipt: { goalId: pending.id, operationId: params.operationId, decisionId: question.id }
    }))
    await view.click('提交决定')
    const request = view.decide.mock.calls[0]![0]
    expect(savedAnswers()).toMatchObject([{ operationId: request.operationId, phase: 'sending' }])
    await view.click('核对决定')
    expect(view.decide).toHaveBeenCalledOnce()
    await view.click('重试提交决定')
    expect(view.decide.mock.calls).toEqual([[request], [request]])
    expect(view.element.textContent).toContain('已记录选择')
    expect(savedAnswers()).toEqual([])
  })
  it('keeps a failed first decision write off the wire and retries the original selection after storage recovers', async () => {
    const view = await mount([pending]), device = getDeviceWorkface()
    await view.render(true, true, true)
    await view.openGoal()
    const radio = view.element.querySelector<HTMLInputElement>('input[value="draft"]')!
    await act(async () => radio.click())
    const retain = vi.spyOn(device, 'retainGoalIntent')
    view.decide.mockRejectedValueOnce(new Error('Lost reply'))
    const write = vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => { throw new Error('Storage unavailable') })
    await view.click('提交决定')
    expect(write).toHaveBeenCalled()
    write.mockRestore()
    expect(view.decide, 'An unconfirmed device write must not release the answer').not.toHaveBeenCalled()
    const operationId = retain.mock.calls[0]![0].operationId
    expect(radio.checked).toBe(true)
    expect(view.element.querySelector('.mobile-goal-question')?.textContent).toContain('没有发送')
    const row = view.element.querySelector('.mobile-goals-list button')!
    expect(row.closest('[hidden]')).toBeNull()
    expect(row.textContent).toContain(question.question)
    expect(row.textContent).not.toContain('决定待核对')
    await act(async () => device.updateNavigation({ selectedSessionId: null, hostUrl: '', panel: 'conversation' }))
    await view.render(false)
    await view.render()
    expect(view.decide).not.toHaveBeenCalled()
    await view.click('重试保存并提交')
    expect(view.decide).toHaveBeenCalledExactlyOnceWith({ goalId: pending.id, operationId, expectedOwner,
      action: { kind: 'answer', decisionId: question.id, optionId: 'draft' } })
    expect(JSON.parse(device.exportBackup()).workface.goalIntents).toMatchObject([{ operationId, namespace: expectedOwner.namespace, phase: 'unknown', optionId: 'draft' }])
  })
  it('checks the original decision namespace on reads, retries and receipts', async () => {
    const view = await mount([pending]), device = getDeviceWorkface()
    await view.openGoal()
    await act(async () => view.element.querySelector<HTMLInputElement>('input[value="draft"]')!.click())
    const forward = view.forwardRpc.getMockImplementation()!
    let inspected = { ...pending, address: otherStore }
    view.forwardRpc.mockImplementation(async (method, params) => method === 'goal.inspect' ? { goal: inspected } : forward(method, params))
    view.decide.mockImplementation(async params => ({ goal: { ...resolvedGoal('answer', params.operationId), address: otherStore },
      receipt: { goalId: pending.id, operationId: params.operationId, decisionId: question.id } }))
    await view.click('提交决定')
    const submission = view.decide.mock.calls[0]![0]
    const { operationId } = submission
    expect(view.element.textContent).not.toContain('已记录选择')
    expect(submission).toMatchObject({ expectedOwner })
    const retained = () => JSON.parse(device.exportBackup()).workface.goalIntents
    expect(retained()).toMatchObject([{ operationId, namespace: expectedOwner.namespace }])
    await view.click('核对决定')
    expect(view.forwardRpc.mock.calls.filter(([method]) => method === 'goal.inspect').at(-1)?.[1]).toEqual({ goalId: pending.id, expectedOwner })
    expect(view.element.textContent).not.toContain('重试提交决定')
    inspected = { ...resolvedGoal('withdraw'), address: otherStore }
    await view.click('刷新目标')
    expect(view.element.textContent).not.toContain('主管已撤回问题')
    expect(retained()).toMatchObject([{ operationId }])
    inspected = { ...pending, address: pending.address! }
    await view.click('核对决定')
    await view.click('重试提交决定')
    expect(view.decide.mock.calls).toEqual([[submission], [submission]])
    expect(retained()).toMatchObject([{ operationId, optionId: 'draft' }])
  })
  it.each([['answer', true], ['withdraw', true], ['answer', false]] as const)('cannot revive a resolved decision from a late directory after %s (address present %s)', async (kind, addressed) => {
    const view = await mount([pending])
    await view.openGoal()
    const forward = view.forwardRpc.getMockImplementation()!
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    let current = resolvedGoal(kind)
    view.forwardRpc.mockImplementation(async (method, params) => {
      if (method === 'goal.ls') {
        await held
        const { address: _missing, ...unaddressed } = pending
        return { goals: [addressed ? pending : unaddressed] }
      }
      if (method === 'goal.inspect') return { goal: current }
      return forward(method, params)
    })
    await view.click('刷新目标')
    const conclusion = kind === 'answer' ? '已记录选择' : '主管已撤回问题'
    expect(view.element.querySelector('.mobile-goals-work')?.textContent).toContain(conclusion)
    await view.click('返回目标列表')
    expect(view.forwardRpc.mock.calls.filter(([method]) => method === 'goal.ls')).toHaveLength(2)
    await act(async () => release())
    expect(view.element.querySelector('.mobile-goals-list')?.textContent).not.toContain(question.question)
    await view.openGoal()
    expect(view.element.querySelector('.mobile-goals-work')?.textContent).toContain(conclusion)
    current = { ...pending, updatedAt: 7, decisionRequests: [...current.decisionRequests!, { ...question, id: 'next-question', askedAt: 7, question: '下一步如何分享？' }] }
    await view.click('刷新目标')
    expect(view.element.querySelector('.mobile-goal-question')?.textContent).toContain('下一步如何分享？')
    expect(view.forwardRpc.mock.calls.filter(([method]) => method === 'goal.decision')).toHaveLength(0)
  })
  it.each([0, 100])('reads the Goal source without cloning the device beside %i unrelated drafts', async count => {
    const device = getDeviceWorkface(), record = emptyDeviceWorkface()
    record.hostUrl = 'https://original.invalid'
    record.conversation.drafts = Array.from({ length: count }, (_, index) => [`other-${index}`, 'x'.repeat(4096)])
    await device.replaceBackup(record)
    const view = await mount([pending])
    const snapshot = vi.spyOn(device, 'snapshot')
    expect(mobileGoalDraftSource(view.client, device)?.scope.origin).toBe(record.hostUrl)
    expect(snapshot).not.toHaveBeenCalled()
  })
  it('keeps proposal questions and the decision log distinct from the current request, even with a stale or withdrawn question', async () => {
    const previous = { id: 'previous', question: '上次是否要分享？', context: '原有背景', basis: 'original', askedAt: 1,
      askedBy: { agentSessionId: 'session-exact', hostId: 'local', runtimeId: goalOwner.runtimeId },
      options: [{ id: 'yes', label: '分享', consequence: '公开摘要' }, { id: 'no', label: '不分享', consequence: '仅保留原稿' }], recommendedId: 'yes' }
    const view = await mount([{ ...original, status: 'in_progress', decisionRequests: [
      { ...previous, resolution: { kind: 'withdraw', at: 2, operationId: 'withdraw' } },
      { ...previous, id: 'stale', resolution: { kind: 'stale', at: 3 } }
    ] }])
    await view.openGoal()
    expect(view.element.textContent).toContain('重要未决问题')
    expect(view.element.textContent).toContain('原决策')
    expect(view.element.textContent).not.toContain('待你决定')
    expect(view.element.textContent).not.toContain('提交决定')
    expect(view.element.querySelector('[role=radiogroup]')).toBeNull()
  })
  it('retains the original question across disconnects and rejects a different owner and a mismatched answer receipt', async () => {
    const request = question
    const goal = { ...original, status: 'in_progress' as const, decisionRequests: [request] }
    const view = await mount([goal])
    await view.openGoal()
    const radio = view.element.querySelector<HTMLInputElement>('input[type=radio][value="draft"]')!
    await act(async () => radio.click())
    await view.render(true, false)
    expect(view.element.textContent).toContain(request.question)
    expect(view.element.textContent).toContain('已保留你的选择')
    expect(view.element.textContent).toContain('重新读取目标')
    expect(radio.disabled).toBe(true)
    await view.render()
    expect(radio.checked).toBe(true)
    const identity = view.client.runtimeOwnerIdentity
    view.client.runtimeOwnerIdentity = () => ({ ...identity(), runtimeId: 'foreign-runtime' })
    await view.click('提交决定')
    expect(view.forwardRpc.mock.calls.filter(([method]) => method === 'goal.decision')).toEqual([])
    view.client.runtimeOwnerIdentity = identity
    await view.click('重新读取目标')
    const forward = view.forwardRpc.getMockImplementation()!
    const answer = vi.fn(async (params: AgentMuxRpcParams<'goal.decision'>): Promise<AgentMuxRpcResult<'goal.decision'>> => ({
      goal: { ...goal, decisionRequests: [{ ...request, resolution: { kind: 'answer', operationId: params.operationId, optionId: 'copy', at: 6, by: { kind: 'device', id: 'phone' } } }] },
      receipt: { goalId: goal.id, decisionId: request.id, operationId: params.operationId }
    }))
    view.client.forwardRpc = (method: string, params: AgentMuxRpcParams<'goal.decision'>) => method === 'goal.decision' ? answer(params) : forward(method, params)
    await view.click('提交决定')
    await vi.waitFor(() => expect(view.element.textContent).toContain('保存结果与原目标、问题或选择不一致'))
    expect(view.element.textContent).not.toContain('已记录选择')
    expect(radio.checked).toBe(true)
    expect(answer).toHaveBeenCalledExactlyOnceWith({ goalId: goal.id, operationId: expect.any(String),
      action: { kind: 'answer', decisionId: request.id, optionId: 'draft' } })
  })
  it('keeps a historical Done with an older report separate from an accepted result', async () => {
    const view = await mount()
    await view.click('原目标原项目 · 已标记完成，结果待核验原用户意图')
    expect(view.element.querySelector('[aria-label="结果与证据"]')!.textContent).toContain('旧报告标准')
    expect(view.element.textContent).not.toContain('接受并结束目标')
    expect(view.element.textContent).not.toContain('开始执行此目标')
  })

  it('shows the result step for completed Tickets in the actual Goal list', async () => {
    const planned = { revision: 1, done: 1, total: 1, next: [], nodes: [] }
    const alignment = { ...original.alignment!, revision: 2, openQuestions: [], confirmedAt: 3 }
    const pending = { ...original, status: 'in_review' as const, planState: planned, alignment }
    const ready = { ...pending, id: 'ready-goal', title: '可接受的结果', grounding: { ...original.grounding!,
      checks: alignment.criteria.map(criterion => ({ criterionId: criterion.id, outcome: 'met' as const, evidence: ['result.md'], note: '' })) } }
    const independent = { ...pending, id: 'independent-goal', title: '还有独立工作', status: 'in_progress' as const }
    const view = await mount([pending, ready, independent])
    expect(view.element.textContent).toContain('结果待接受')
    expect(view.element.textContent).toContain('还有独立工作原项目 · 进行中')
    await view.click('原目标原项目 · 结果待核验原用户意图')
    const report = view.element.querySelector('[aria-label="结果与证据"]')!
    expect(report.textContent).toContain('结果未知')
  })

  it('shows the reason and the original unknown outcome after a person closes the Goal', async () => {
    const goal = { ...original, alignment: { ...original.alignment!, revision: 2, openQuestions: [], confirmedAt: 3 },
      grounding: { ...original.grounding!, acceptedAt: 4, unknownDecision: {
        by: { kind: 'user' as const, id: 'reviewer' }, checks: [{ criterionId: 'criterion-original', reason: '原输入状态未保存，已无法重查。' }],
      } } }
    const view = await mount([goal])
    await view.click('原目标原项目 · 已结案，仍有未核实结果原用户意图')
    const report = view.element.querySelector('[aria-label="结果与证据"]')!
    expect(report.textContent).toContain('原输入状态未保存，已无法重查。')
    expect(report.textContent).toContain('结果未知')
  })

  it('registers the original Goal edit Back before the first parent layout observation', async () => {
    const element = document.createElement('div'); document.body.append(element)
    const root = createRoot(element); mounts.push({ root, element })
    let back: (() => void) | null = null
    const observations: boolean[] = []
    function Probe() { useLayoutEffect(() => { observations.push(back !== null) }, []); return null }
    await act(async () => root.render(<><MobileGoalsSurface client={null} connected={false} visible initialContext={{ goalId: 'original-goal', mode: 'edit', discussion: null }} onBackChange={value => { back = value }} /><Probe /></>))
    expect(observations).toEqual([true])
    expect(element.querySelector('textarea')).not.toBeNull()
    await act(async () => back!())
    expect(element.querySelector('textarea')).toBeNull()
    expect(element.querySelector('[aria-label="目标详情"]')?.textContent).toContain('还没读到这个目标')
  })
  it('does not apply a late same-SID B presentation to the original A Goal after the same client rebinds Runtime and owner instance', async () => {
    const view = await mount(); await view.openGoal()
    let release!: (value: unknown) => void
    view.forwardRpc.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    await view.click('刷新关联会话')
    view.client.runtimeOwnerIdentity = () => ({ runtimeId: 'other-runtime', ownerInstanceId: 'other-process', availability: 'connected' })
    await act(async () => release({ catalog: { agentPresentation: [{ agentSessionId: 'session-exact', name: 'B的同SID名称', project: 'B项目', state: 'working', providerId: 'codex' }] } }))
    const progress = view.element.querySelector('[aria-label="目标协作与输入记录"]')!
    expect(progress.textContent).toContain('负责人：原 Agent 名称')
    expect(progress.textContent).not.toContain('B的同SID名称')
    expect(progress.textContent).not.toContain('B项目')
    await view.click('打开关联会话')
    expect(view.openSession).not.toHaveBeenCalled()
    expect(progress.textContent).toContain('当前连接的 Mac 与这个目标不一致')
  })
  it('uses original public roles/names and all typed dispatch stages without inferring current execution from activity or the last record', async () => {
    const dispatch = { agentSessionId: 'session-exact', hostId: 'original-execution-host', runId: 'original-run', execution: 'finite' as const, prompt: '原请求正文', preparedAt: 10 }
    const goal = { ...original, activityLog: ['开始执行的旧活动'], dispatches: [
      { ...dispatch, operationId: 'prepared-original', stage: 'prepared' as const },
      { ...dispatch, operationId: 'submitted-original', stage: 'submitted' as const, submittedAt: 11 },
      { ...dispatch, operationId: 'confirmed-original', stage: 'confirmed' as const, submittedAt: 11, receipt: { kind: 'core-prompt' as const, itemId: 'prompt:confirmed-original', createdAt: 12 } },
      { ...dispatch, operationId: 'unknown-original', stage: 'unknown' as const, submittedAt: 11, issue: '原回执未查明' }
    ] }
    const view = await mount([goal]); await view.openGoal()
    const progress = view.element.querySelector('[aria-label="目标协作与输入记录"]')!
    expect(progress.textContent).toContain('负责人：原 Agent 名称')
    expect(progress.textContent).toContain('Supervisor：原 Agent 名称')
    for (const text of ['4 条开始请求 · 1 条输入已确认', '已准备，尚未提交', '已提交，确认未到', '输入已确认', '输入未确认', '不推断唯一当前执行', '输入确认不代表工作完成或结果接受']) expect(progress.textContent).toContain(text)
    for (const value of goal.dispatches) expect(progress.textContent).toContain(value.operationId)
    expect(view.forwardRpc.mock.calls.filter(([method]) => method === 'space.ls')).toHaveLength(1)
    expect(view.forwardRpc.mock.calls.some(([method]) => ['goal.start', 'goal.update'].includes(method))).toBe(false)
  })
  it('reports stable visible edit → detail → list back handlers and keeps drafts in retained Goal details', async () => {
    const back = vi.fn(), view = await mount([original, { ...original, id: 'second', title: '第二目标' }], back)
    expect(back).toHaveBeenLastCalledWith(null)
    await view.openGoal(); await view.click('编辑目标正文')
    const editBack = back.mock.calls.at(-1)![0], registrations = back.mock.calls.length
    const draft = view.element.querySelector('article textarea')!
    await view.text(draft, '逐层返回保留的原目标草稿'); await view.render()
    expect(back.mock.calls).toHaveLength(registrations)
    await act(async () => editBack())
    expect(view.element.querySelector('article textarea')).toBeNull()
    const detailBack = back.mock.calls.at(-1)![0]
    expect(detailBack).not.toBe(editBack)
    await act(async () => detailBack())
    expect(back).toHaveBeenLastCalledWith(null)
    await view.openGoal('第二目标'); await view.click('编辑目标正文')
    const secondBack = back.mock.calls.at(-1)![0]
    await act(async () => secondBack())
    expect(view.element.querySelector('article[aria-label="目标详情"]:not([hidden]) h2')?.textContent).toBe('第二目标')
    await act(async () => back.mock.calls.at(-1)![0]())
    await view.openGoal(); await view.click('编辑目标正文')
    expect(view.element.querySelector<HTMLTextAreaElement>('article textarea')?.value).toBe('逐层返回保留的原目标草稿')
    await view.render(false); const hiddenRegistrations = back.mock.calls.length
    await view.render(false)
    expect(back.mock.calls).toHaveLength(hiddenRegistrations)
    expect(view.forwardRpc.mock.calls.some(([method]) => method === 'goal.update')).toBe(false)
  })
  it('does not open a late exact-ID lookup after leaving the visible Goal list', async () => {
    const back = vi.fn(), view = await mount([original], back)
    let resolve!: (value: any) => void
    view.forwardRpc.mockImplementationOnce(() => new Promise(done => { resolve = done }))
    await view.text(view.element.querySelector<HTMLInputElement>('[aria-label="打开 Goal ID"]')!, 'outside-current-list')
    const form = view.element.querySelector('[aria-label="打开 Goal ID"]')!.closest('form')!
    await act(async () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    expect(view.forwardRpc).toHaveBeenLastCalledWith('goal.inspect', { goalId: 'outside-current-list' })
    await view.render(false)
    await act(async () => resolve({ goal: { ...original, id: 'outside-current-list', title: '迟到外部目标' } }))
    await view.render(true)
    expect(back).toHaveBeenLastCalledWith(null)
    expect(view.element.querySelector('article[aria-label="目标详情"]')).toBeNull()
    expect(view.element.querySelector<HTMLInputElement>('[aria-label="打开 Goal ID"]')?.value).toBe('outside-current-list')
  })
  it('reads original identity, proposal, unresolved questions, old results, evidence and decisions', async () => {
    const view = await mount()
    expect(view.forwardRpc).toHaveBeenCalledWith('goal.ls', { limit: 1000 })
    await view.openGoal()
    expect(view.forwardRpc).toHaveBeenCalledWith('goal.inspect', { goalId: 'goal-original' })
    expect(view.forwardRpc).toHaveBeenCalledWith('goal.decisions', { goalId: 'goal-original' })
    for (const text of ['原用户意图', '真实成功标准', '重要未决问题', '目标尚未确认', '结果未知', 'src/result.ts:42', '旧报告标准 criterion-original', '尚不能对应当前目标标准', '尚未验收', '原决策', '原活动']) expect(view.element.textContent).toContain(text)
    await view.click('打开关联会话'); expect(view.openSession).toHaveBeenCalledWith('session-exact', { name: '原 Agent 名称', project: '原 Agent 项目' })
    expect(view.forwardRpc.mock.calls.every(([method]) => !['goal.start', 'goal.create', 'agent.send'].includes(method))).toBe(true)
  })
  it('updates only the exact original Goal through RPC and does not turn done into acknowledgement', async () => {
    const view = await mount(); await view.openGoal()
    await view.change('工作状态', 'blocked')
    expect(view.forwardRpc).toHaveBeenCalledWith('goal.update', { goalId: 'goal-original', patch: { status: 'blocked' }, expectedUpdatedAt: 2, operationId: expect.any(String) })
    expect(view.element.textContent).toContain('目标尚未确认'); expect(view.element.textContent).toContain('尚未验收')
    await view.change('优先级', 'urgent')
    expect(view.forwardRpc).toHaveBeenCalledWith('goal.update', { goalId: 'goal-original', patch: { priority: 'urgent' }, expectedUpdatedAt: 3, operationId: expect.any(String) })
    await view.click('返回目标列表'); expect(view.element.textContent).toContain('原项目 · 受阻')
  })
  it('retains the goal, exact Session and edit form through failed reads, disconnected hints and hide/show', async () => {
    const view = await mount(); await view.openGoal(); await view.click('编辑目标正文')
    view.forwardRpc.mockRejectedValueOnce(new Error('list probe')).mockRejectedValueOnce(new Error('detail probe'))
    await view.click('刷新目标')
    expect(view.element.querySelector('.mobile-goals-list')?.textContent).toContain('原目标');
    expect(view.element.textContent).toContain('list probe'); expect(view.element.textContent).toContain('detail probe')
    expect(view.element.querySelector('article textarea')).not.toBeNull()
    await view.render(false, false); await view.render(true, false)
    expect(view.element.textContent).toContain('当前提案'); expect(view.element.querySelector('article textarea')).not.toBeNull()
    await view.click('打开关联会话'); expect(view.openSession).toHaveBeenCalledWith('session-exact', { name: '原 Agent 名称', project: '原 Agent 项目' })
    expect(view.forwardRpc.mock.calls.filter(([method]) => method === 'goal.inspect').length).toBeGreaterThan(1)
  })
  it('retains draft on unknown mutation receipt and never automatically replays a write', async () => {
    const view = await mount(); await view.openGoal(); await view.click('编辑目标正文')
    view.forwardRpc.mockRejectedValueOnce(new Error('receipt lost'))
    await act(async () => { const textarea = view.element.querySelector('article textarea')!; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, '待保存正文'); textarea.dispatchEvent(new Event('input', { bubbles: true })) })
    await act(async () => view.element.querySelector('article form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    expect(view.element.textContent).toContain('保存还没确认'); expect(view.element.querySelector('article textarea')?.value).toBe('待保存正文')
    await view.click('读取当前目标核对')
    expect(view.forwardRpc.mock.calls.filter(([method]) => method === 'goal.update')).toHaveLength(1)
    expect(view.element.querySelector('article textarea')).not.toBeNull()
  })
  it('keeps successful owner writes newer than an already pending detail read', async () => {
    const view = await mount()
    let resolve!: (value: any) => void
    view.forwardRpc.mockImplementationOnce(() => new Promise(done => { resolve = done }))
    await view.openGoal()
    await view.change('工作状态', 'blocked')
    await act(async () => resolve({ goal: original }))
    expect((view.element.querySelector('[aria-label="工作状态"]') as HTMLSelectElement).value).toBe('blocked')
  })
  it('preserves draft and unknown receipt across another goal and independent property saves', async () => {
    const view = await mount([original, { ...original, id: 'second', title: '第二目标' }])
    await view.openGoal(); await view.click('编辑目标正文')
    const textarea = view.element.querySelector('article textarea')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, '未保存的真实草稿')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await view.click('返回目标正文'); await view.click('编辑目标正文')
    expect(view.element.querySelector('article textarea')?.value).toBe('未保存的真实草稿')
    await view.change('优先级', 'urgent')
    expect(view.element.querySelector('article textarea')).not.toBeNull()
    view.forwardRpc.mockRejectedValueOnce(new Error('unknown original write'))
    await act(async () => view.element.querySelector('article form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    await view.change('优先级', 'normal')
    expect(view.element.textContent).toContain('unknown original write')
    await view.click('返回目标列表'); await view.openGoal('第二目标')
    await view.click('返回目标列表')
    await view.openGoal()
    await view.click('编辑目标正文')
    const shown = view.element.querySelector('[aria-label="目标详情"]')!
    expect(shown.querySelector('textarea')?.value).toBe('未保存的真实草稿'); expect(shown.textContent).toContain('unknown original write')
  })
  it('keeps decision read failure visible even when the independent detail read succeeds later', async () => {
    const view = await mount()
    let resolve!: (value: any) => void
    view.forwardRpc.mockImplementationOnce(() => new Promise(done => { resolve = done })).mockRejectedValueOnce(new Error('decision read failed'))
    await view.openGoal()
    await act(async () => resolve({ goal: original }))
    expect(view.element.textContent).toContain('decision read failed')
  })
  it('uses original Agent presentation only for visible related sessions and keeps SID opening available without presentation', async () => {
    const view = await mount()
    expect(view.forwardRpc.mock.calls.some(([method]) => method === 'space.ls')).toBe(false)
    await view.openGoal()
    expect(view.forwardRpc).toHaveBeenCalledWith('space.ls', { target: {}, presentation: true })
    const sessions = view.element.querySelector('[aria-label="关联会话"]')!
    expect(sessions.textContent).toContain('原 Agent 名称'); expect(sessions.textContent).toContain('原 recap')
    expect(sessions.querySelector('code')?.closest('details')).not.toBeNull()
    view.forwardRpc.mockResolvedValueOnce({ catalog: {} })
    await view.click('刷新关联会话'); await view.click('打开关联会话')
    expect(view.openSession).toHaveBeenLastCalledWith('session-exact', { name: '原 Agent 名称', project: '原 Agent 项目' })
    view.forwardRpc.mockRejectedValueOnce(new Error('presentation probe'))
    await view.click('刷新关联会话'); await view.click('打开关联会话')
    expect(view.openSession).toHaveBeenCalledTimes(2); expect(view.element.textContent).toContain('presentation probe')
  })
  it('opens the exact SID with honest unknown identity when no original presentation has ever been read', async () => {
    const view = await mount()
    const implementation = view.forwardRpc.getMockImplementation()!
    view.forwardRpc.mockImplementation(async (method, params) => method === 'space.ls' ? { catalog: {} } : implementation(method, params))
    await view.openGoal(); await view.click('打开关联会话')
    expect(view.openSession).toHaveBeenLastCalledWith('session-exact', { name: 'Agent 名称未确认', project: '项目未确认' })
  })
  it('retains original Agent presentation after hiding when the next presentation read fails', async () => {
    const view = await mount(); await view.openGoal()
    const implementation = view.forwardRpc.getMockImplementation()!
    view.forwardRpc.mockImplementation(async (method, params) => {
      if (method === 'space.ls') throw new Error('presentation unavailable after hiding')
      return implementation(method, params)
    })
    await view.render(false); await view.render(true)
    const sessions = view.element.querySelector('[aria-label="关联会话"]')!
    expect(sessions.textContent).toContain('原 Agent 名称'); expect(sessions.textContent).toContain('原 recap')
    expect(sessions.textContent).toContain('presentation unavailable after hiding')
    await view.click('打开关联会话')
    expect(view.openSession).toHaveBeenLastCalledWith('session-exact', { name: '原 Agent 名称', project: '原 Agent 项目' })
  })
  it('writes real original Project and Session links with exact identities', async () => {
    const view = await mount(); await view.openGoal()
    const input = view.element.querySelector('[aria-label="关联会话 ID"]') as HTMLInputElement
    await view.text(input, 'new-session-exact')
    await act(async () => input.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    expect(view.forwardRpc).toHaveBeenCalledWith('goal.link-session', { goalId: original.id, sessionId: 'new-session-exact', operationId: expect.any(String) }, undefined, goalOwner)
    const project = view.element.querySelector('[aria-label="关联项目 ID"]') as HTMLInputElement
    await view.text(project, 'new-project-exact')
    await act(async () => project.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    expect(view.forwardRpc).toHaveBeenCalledWith('goal.link-project', { goalId: original.id, projectId: 'new-project-exact', operationId: expect.any(String) }, undefined, goalOwner)
    expect(view.element.textContent).toContain('new-session-exact'); expect(view.element.textContent).toContain('new-project-exact')
  })
  it('does not relabel old accepted checks as current criteria or current acceptance', async () => {
    const view = await mount([{ ...original, grounding: { ...original.grounding!, acceptedAt: 5 } }])
    await view.openGoal()
    const result = view.element.querySelector('[aria-label="结果与证据"]')!
    expect(result.textContent).toContain('旧报告曾通过验收，当前结果尚未验收')
    expect(result.textContent).not.toContain('真实成功标准'); expect(result.textContent).not.toContain('已验收')
  })
  it('saves only edited body fields and keeps unrelated remote title changes', async () => {
    const view = await mount(); await view.openGoal(); await view.click('编辑目标正文')
    await view.text(view.element.querySelector('article textarea')!, '只有原意修改')
    await act(async () => { await view.forwardRpc('goal.update', { goalId: original.id, patch: { title: '远端新标题' } }) })
    await view.click('读取当前目标')
    await view.click('采用已读新版本；下次保存当前草稿将覆盖该版本')
    await act(async () => view.element.querySelector('article form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    expect(view.forwardRpc).toHaveBeenCalledWith('goal.update', { goalId: original.id, patch: { description: '只有原意修改' }, expectedUpdatedAt: 3, operationId: expect.any(String) })
    await view.click('返回目标正文')
    expect(view.element.querySelector('h2')?.textContent).toBe('远端新标题')
  })
  it('reads the public maximum without hiding its partial-directory boundary and opens an exact Goal beyond that page', async () => {
    const all = Array.from({ length: 1001 }, (_, index) => ({ ...original, id: `original-${index}`, title: `原目标 ${index}`, sessionIds: [] }))
    const view = await mount(all)
    expect(view.element.querySelectorAll('.mobile-goals-list li')).toHaveLength(1000)
    expect(view.element.textContent).toContain('目录只读到前 1000 个目标')
    await view.text(view.element.querySelector('[aria-label="打开 Goal ID"]') as HTMLInputElement, 'original-1000')
    await act(async () => view.element.querySelector('[aria-label="打开 Goal ID"]')!.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    expect(view.element.querySelector('h2')?.textContent).toBe('原目标 1000')
    expect(view.forwardRpc).toHaveBeenCalledWith('goal.inspect', { goalId: 'original-1000' })
  })
  it('advances body baselines after successful saves before later remote edits', async () => {
    const view = await mount(); await view.openGoal(); await view.click('编辑目标正文')
    await view.text(view.element.querySelector('article form input') as HTMLInputElement, '已保存标题')
    await act(async () => view.element.querySelector('article form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    await act(async () => { await view.forwardRpc('goal.update', { goalId: original.id, patch: { title: '后来的远端标题' } }) })
    await view.click('读取当前目标')
    await view.text(view.element.querySelector('article textarea')!, '之后只修改原意')
    await act(async () => view.element.querySelector('article form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    expect(view.forwardRpc).toHaveBeenLastCalledWith('goal.update', { goalId: original.id, patch: { description: '之后只修改原意' }, expectedUpdatedAt: 4, operationId: expect.any(String) })
    await view.click('返回目标正文')
    expect(view.element.querySelector('h2')?.textContent).toBe('后来的远端标题')
  })
  it('preserves unknown link operation and exact input through another goal and hide/show', async () => {
    const view = await mount([original, { ...original, id: 'second', title: '第二目标' }]); await view.openGoal()
    const input = view.element.querySelector('[aria-label="关联会话 ID"]') as HTMLInputElement
    await view.text(input, 'pending-exact-session')
    view.forwardRpc.mockRejectedValueOnce(new Error('unknown link receipt'))
    await act(async () => input.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    const call = view.forwardRpc.mock.calls.find(([method]) => method === 'goal.link-session')!
    await view.click('返回目标列表'); await view.openGoal('第二目标'); await view.click('返回目标列表'); await view.openGoal()
    await view.render(false); await view.render(true)
    expect(view.element.querySelector<HTMLInputElement>('[aria-label="关联会话 ID"]')?.value).toBe('pending-exact-session')
    expect(view.element.textContent).toContain('unknown link receipt'); expect(view.element.textContent).toContain(call[1].operationId)
    expect(view.forwardRpc.mock.calls.filter(([method]) => method === 'goal.link-session')).toHaveLength(1)
  })
  it('does not roll back newer attributes when an older link receipt arrives later', async () => {
    const view = await mount(); await view.openGoal()
    const input = view.element.querySelector('[aria-label="关联会话 ID"]') as HTMLInputElement
    await view.text(input, 'new-session-exact')
    let resolve!: (value: any) => void
    const actual = view.forwardRpc.getMockImplementation()!
    let older: unknown
    view.forwardRpc.mockImplementationOnce(async (method, params) => { older = await actual(method, params); return new Promise(done => { resolve = done }) })
    await act(async () => input.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    // Consume the real newer link version before a distinct explicit CAS write.
    await view.click('读取当前目标')
    await view.change('优先级', 'urgent')
    await act(async () => resolve(older))
    expect(view.element.querySelector<HTMLSelectElement>('[aria-label="优先级"]')?.value).toBe('urgent')
    expect(view.element.textContent).toContain('new-session-exact')
  })
  it('assigns exact public responsible Sessions without starting, starts only explicitly and records actual handoff links', async () => {
    const view = await mount([{ ...original, status: 'todo' }]); await view.openGoal()
    const assignees = view.element.querySelector('[aria-label="负责人会话 ID"]') as HTMLInputElement
    await view.text(assignees, 'session-exact, session-explicit'); await view.click('保存负责人分配')
    expect(view.forwardRpc).toHaveBeenCalledWith('goal.assign', { goalId: original.id, assigneeSessionIds: ['session-exact', 'session-explicit'], supervisorSessionId: 'session-exact', expectedUpdatedAt: 2, start: false, operationId: expect.any(String) }, undefined, goalOwner)
    expect(view.forwardRpc.mock.calls.some(([method]) => method === 'goal.start')).toBe(false)
    await view.text(view.element.querySelector('[aria-label="执行或交接的会话 ID"]') as HTMLInputElement, 'session-explicit')
    await view.click('开始执行此目标')
    expect(view.forwardRpc).toHaveBeenCalledWith('goal.start', { goalId: original.id, sessionId: 'session-explicit', operationId: expect.any(String) }, undefined, goalOwner)
    expect(view.element.querySelector<HTMLSelectElement>('[aria-label="工作状态"]')?.value).toBe('in_progress')
    await view.click('保存交接关系')
    expect(view.forwardRpc).toHaveBeenCalledWith('goal.handoff', { goalId: original.id, assigneeSessionIds: ['session-exact', 'session-explicit'], supervisorSessionId: 'session-exact', expectedUpdatedAt: 4, sessionId: 'session-explicit', operationId: expect.any(String) }, undefined, goalOwner)
    expect(view.element.textContent).toContain('未自动发送新任务')
  })
  it.each(['address', 'instance'] as const)('requires fresh delete confirmation when an unaddressed target changes %s', async change => {
    const view = await mount()
    await view.openGoal()
    await view.click('删除目标…')
    if (change === 'address') {
      const forward = view.forwardRpc.getMockImplementation()!
      const replacement = { ...original, updatedAt: 3, title: '新来源目标', address: otherStore }
      view.forwardRpc.mockImplementation(async (method, params) => method === 'goal.inspect' ? { goal: replacement } : forward(method, params))
      await view.click('刷新目标')
      expect(view.element.querySelector('h2')?.textContent).toBe(replacement.title)
    } else {
      view.client.runtimeOwnerIdentity = () => ({ ...goalOwner, ownerInstanceId: 'other-process', availability: 'connected' })
    }
    await view.click('确认删除此目标')
    expect(view.forwardRpc.mock.calls.filter(([method]) => method === 'goal.delete')).toHaveLength(0)
    expect(view.element.textContent).toContain('来源已变化')
    expect(view.element.textContent).not.toContain('确认删除此目标')
    expect(view.element.querySelector('h2')).not.toBeNull()
  })
  it('sends and retains the original delete namespace and rejects a namesake receipt', async () => {
    const view = await mount([pending])
    await view.openGoal()
    await view.click('删除目标…')
    view.forwardRpc.mockResolvedValueOnce({ goal: { ...pending, address: otherStore }, receipt: { goalId: pending.id, deletedAt: 9 } })
    await view.click('确认删除此目标')
    const request = view.forwardRpc.mock.calls.find(([method]) => method === 'goal.delete')![1]
    expect(request).toEqual({ goalId: pending.id, confirmation: 'delete', expectedOwner, operationId: expect.any(String) })
    expect(view.element.querySelector('h2')?.textContent).toBe(pending.title)
    expect(view.element.textContent).toContain('Mac 还没确认删除')
    const records = new DeviceWorkfaceStore(() => localStorage).snapshot().record.goalOperationRecords
    expect(records?.map(item => item.request)).toEqual([request])
  })
  it('requires the explicit deletion step and keeps the original Goal on an unknown deletion receipt', async () => {
    const view = await mount(); await view.openGoal(); await view.click('删除目标…')
    expect(view.forwardRpc.mock.calls.some(([method]) => method === 'goal.delete')).toBe(false)
    view.forwardRpc.mockRejectedValueOnce(new Error('delete receipt lost'))
    await view.click('确认删除此目标')
    expect(view.element.textContent).toContain('delete receipt lost'); expect(view.element.querySelector('h2')?.textContent).toBe('原目标')
    await view.click('打开关联会话'); expect(view.openSession).toHaveBeenCalledTimes(1)
    await view.click('读取当前目标')
    expect(view.forwardRpc.mock.calls.filter(([method]) => method === 'goal.delete')).toHaveLength(1)
    await view.click('确认删除此目标')
    expect(view.forwardRpc).toHaveBeenCalledWith('goal.delete', { goalId: original.id, confirmation: 'delete', operationId: expect.any(String) }, undefined, goalOwner)
    expect(view.element.querySelector('h2')).toBeNull(); expect(view.element.querySelectorAll('.mobile-goals-list li')).toHaveLength(0)
    expect(view.forwardRpc.mock.calls.some(([method]) => method === 'agent.stop')).toBe(false)
  })
  it('does not resurrect a confirmed deleted Goal from older reads or link receipts', async () => {
    const view = await mount(); await view.openGoal()
    const link = view.element.querySelector('[aria-label="关联会话 ID"]') as HTMLInputElement
    await view.text(link, 'late-session')
    let resolve!: (value: any) => void
    view.forwardRpc.mockImplementationOnce(() => new Promise(done => { resolve = done }))
    await act(async () => link.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    await view.click('删除目标…'); await view.click('确认删除此目标')
    await act(async () => resolve({ goal: { ...original, sessionIds: [...original.sessionIds, 'late-session'] }, receipt: { goalId: original.id, sessionId: 'late-session' } }))
    expect(view.element.querySelector('h2')).toBeNull(); expect(view.element.querySelectorAll('.mobile-goals-list li')).toHaveLength(0)
  })
  it('does not resurrect a confirmed deleted Goal from a pending exact-ID lookup', async () => {
    const view = await mount()
    const input = view.element.querySelector('[aria-label="打开 Goal ID"]') as HTMLInputElement
    await view.text(input, original.id)
    let resolve!: (value: any) => void
    view.forwardRpc.mockImplementationOnce(() => new Promise(done => { resolve = done }))
    await act(async () => input.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    await view.openGoal(); await view.click('删除目标…'); await view.click('确认删除此目标')
    await act(async () => resolve({ goal: original }))
    expect(view.element.querySelector('h2')).toBeNull(); expect(view.element.querySelectorAll('.mobile-goals-list li')).toHaveLength(0)
  })
  it('retains the exact original action target and operation ID after editing inputs, switching goals and hide/show', async () => {
    const view = await mount([original, { ...original, id: 'second', title: '第二目标' }]); await view.openGoal()
    const input = view.element.querySelector('[aria-label="执行或交接的会话 ID"]') as HTMLInputElement
    await view.text(input, 'original-request-session')
    await view.text(view.element.querySelector('[aria-label="负责人会话 ID"]') as HTMLInputElement, 'original-request-session')
    await view.text(view.element.querySelector('[aria-label="Supervisor 会话 ID"]') as HTMLInputElement, 'original-request-session')
    view.forwardRpc.mockRejectedValueOnce(new Error('handoff receipt lost')); await view.click('保存交接关系')
    const operationId = view.forwardRpc.mock.calls.find(([method]) => method === 'goal.handoff')![1].operationId
    await view.text(input, 'later-input-session')
    await view.click('返回目标列表'); await view.openGoal('第二目标'); await view.click('返回目标列表'); await view.openGoal()
    await view.render(false); await view.render(true)
    expect(view.element.textContent).toContain('original-request-session'); expect(view.element.textContent).toContain(operationId)
    expect(view.element.querySelector<HTMLInputElement>('[aria-label="执行或交接的会话 ID"]')?.value).toBe('later-input-session')
    expect(view.forwardRpc.mock.calls.filter(([method]) => method === 'goal.handoff')).toHaveLength(1)
  })
  it('retains the original list on failed list reads and does not gate opening its healthy Session', async () => {
    const view = await mount()
    view.forwardRpc.mockRejectedValueOnce(new Error('list probe'))
    await view.click('刷新目标')
    expect(view.element.querySelector('.mobile-goals-list')?.textContent).toContain('原目标')
    expect(view.element.textContent).toContain('读取目标失败')
    await view.openGoal(); await view.click('打开关联会话')
    expect(view.openSession).toHaveBeenCalledWith('session-exact', { name: '原 Agent 名称', project: '原 Agent 项目' })
  })
  it('refreshes only the visible Goal while its list is hidden and observes original remote changes', async () => {
    vi.useFakeTimers()
    const view = await mount(); await view.openGoal()
    const listReads = view.forwardRpc.mock.calls.filter(([method]) => method === 'goal.ls').length
    await act(async () => { await view.forwardRpc('goal.update', { goalId: original.id, patch: { description: '原 owner 的新原意' } }) })
    await act(async () => vi.advanceTimersByTime(10000))
    expect(view.element.querySelector('.mobile-goals-body')?.textContent).toBe('原 owner 的新原意')
    expect(view.forwardRpc.mock.calls.filter(([method]) => method === 'goal.ls')).toHaveLength(listReads)
    await view.click('返回目标列表')
    expect(view.forwardRpc.mock.calls.filter(([method]) => method === 'goal.ls').length).toBeGreaterThan(listReads)
  })
  it('bounds background reads to visible consumers and suppresses obsolete selected-goal responses', async () => {
    vi.useFakeTimers()
    const view = await mount(); await view.render(false)
    const count = view.forwardRpc.mock.calls.length
    await act(async () => vi.advanceTimersByTime(30000)); expect(view.forwardRpc.mock.calls).toHaveLength(count)
    await view.render(true)
    let resolve!: (value: any) => void
    view.forwardRpc.mockImplementationOnce(() => new Promise(done => { resolve = done }))
    await view.openGoal()
    await view.click('返回目标列表')
    await act(async () => resolve({ goal: { ...original, title: '过时读回' } }))
    expect(view.element.textContent).not.toContain('过时读回')
  })
})

it('one click saves the pending original Goal and opens its discussion with the exact selected Project', async () => {
  const view = await mount()
  expect(view.element.querySelector('.mobile-page-header [aria-label="新建目标"]')).not.toBeNull()
  await view.click('新建目标')
  await view.change('新目标项目', 'project-original')
  await view.click('创建目标')
  const input = view.forwardRpc.mock.calls.find(([method]) => method === 'goal.create')![1]
  expect(input).toEqual({ title: 'Untitled goal', description: '', status: 'backlog', projectId: 'project-original', risk: 'low', confirmation: 'user', operationId: expect.any(String) })
  expect(view.forwardRpc).toHaveBeenCalledWith('goal.discuss', { goalId: 'AbCdEfg12345', mode: 'grill', operationId: expect.any(String) })
  expect(view.element.querySelector('article h2')?.textContent).toBe('Untitled goal')
  expect(view.forwardRpc.mock.calls.some(([method]) => method === 'goal.start')).toBe(false)
})
it('keeps an unknown creation and its exact operation across hide/show without sending it again', async () => {
  const view = await mount()
  const invoke = view.forwardRpc.getMockImplementation()!
  view.forwardRpc.mockImplementation(async (method, params) => { if (method === 'goal.create') throw new Error('creation reply lost'); return invoke(method, params) })
  await view.click('新建目标'); await view.click('创建目标'); await view.render(false); await view.render(true); await view.click('创建目标')
  expect(view.forwardRpc.mock.calls.filter(([method]) => method === 'goal.create')).toHaveLength(1)
  expect(view.element.textContent).toContain('creation reply lost')
  const input = view.forwardRpc.mock.calls.find(([method]) => method === 'goal.create')![1]
  expect(view.element.textContent).toContain(input.operationId)
  expect(view.forwardRpc.mock.calls.some(([method]) => method === 'goal.discuss')).toBe(false)
  await view.click('读取同一目标核对')
  expect(view.forwardRpc).toHaveBeenCalledWith('goal.inspect', { creationOperationId: input.operationId })
  expect(view.forwardRpc.mock.calls.filter(([method]) => method === 'goal.create')).toHaveLength(1)
  expect(view.element.textContent).toContain('Mac 上还没有这个目标')
})
