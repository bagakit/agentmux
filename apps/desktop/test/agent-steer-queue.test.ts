import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
vi.hoisted(() => { vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true) })
import { api } from '../src/renderer/src/lib/api'
import { useAppStore } from '../src/renderer/src/store'
import { promptCarrierWaiting } from './helpers/prompt-carrier-receipt'
import { originalSourceInputOwnerKey } from '../src/renderer/src/lib/original-space-navigation'

/**
 * T-008: a retry of the SAME prompt must reach Core with the SAME `operationId`, so the idempotent
 * same-id continuation Core already implements (prompt-submission.ts:186) becomes reachable from the
 * product. The id and first condition remain on the durable steer-queue entry through restart and retry. This pins the three properties the change turns on:
 *   (a) a retry of the same prompt reaches core with the same operationId
 *   (b) two different prompts get different ids
 *   (c) the steer queue keeps an entry's id stable across a FAILED flush and its retry
 */

const initial = useAppStore.getState()
let dispose: (() => void) | undefined
beforeAll(async () => { dispose = await useAppStore.getState().initialize() })
afterAll(() => dispose?.())
beforeEach(() => {
  vi.spyOn(api.continuousProgress, 'pauseForInput').mockResolvedValue(undefined)
  vi.spyOn(api.sessions, 'notifyInputOccupation').mockResolvedValue(undefined)
  vi.spyOn(api.sessions, 'refresh').mockImplementation(async control => {
    const session = useAppStore.getState().sessions.find(item => control.kind === 'agent' && item.id === control.agentSessionId)
    if (!session) throw new Error('Private Session is missing')
    return session
  })
})
afterEach(() => { useAppStore.setState(initial, true); vi.restoreAllMocks() })

function runningAgent(id = 's') {
  return { id, kind: 'agent', hostId: 'local', control: { kind: 'agent', hostId: 'local', agentSessionId: id, run: { runId: 'r' } }, status: { state: 'running', observedAt: 1 }, processState: 'running', promptSubmissionPredecessor: null, capabilities: {} }
}

describe('steer queue operationId correlation (T-008)', () => {
  it('(c)+(a) an uncertain flush keeps the entry and an explicit retry uses the same id', async () => {
    useAppStore.setState({ sessions: [runningAgent() as never] })
    const ids: string[] = []
    const submit = vi.spyOn(api.sessions, 'submitPrompt')
    // First flush rejects. The agent is RUNNING (runningAgent()), so this rejection is our own step not
    // completing — not the Agent failing. It must not become terminal.
    submit.mockImplementationOnce(async (_c, _p, operationId) => { ids.push(operationId!); throw new Error('busy') })
    // The retry must carry the SAME operationId — that is what makes Core recognise the replay instead
    // of writing the prompt twice. This is the property T-008 exists for.
    submit.mockImplementationOnce(async (_c, _p, operationId) => { ids.push(operationId!) })

    useAppStore.getState().enqueueAgentSteer('s', 'steer me')
    const admitted = useAppStore.getState().agentSteerQueues.s![0]!
    await useAppStore.getState().flushAgentSteerQueue('s')
    // Retained, and marked `deferred` — NOT `failed`. This used to assert `failed`, which was the defect
    // written down: a healthy Agent's message judged dead because OUR readiness probe had not completed.
    expect(useAppStore.getState().agentSteerQueues.s).toHaveLength(1)
    expect(useAppStore.getState().agentSteerQueues.s![0]).toMatchObject({ operationId: admitted.operationId,
      promptCondition: { expectedRun: { runId: 'r' }, afterSubmissionId: null }, status: 'deferred', error: 'busy', awaitingExplicitSend: true })

    // A generic failure cannot prove no admission. A background wake keeps the original intent;
    // an explicit retry uses its same Core identity instead of composing another mutation.
    await useAppStore.getState().flushAgentSteerQueue('s')
    expect(ids).toHaveLength(1)
    await useAppStore.getState().sendQueuedAgentSteer('s', admitted.operationId)
    expect(ids).toHaveLength(2)
    expect(useAppStore.getState().agentSteerQueues.s).toBeUndefined() // drained on the retry

    expect(ids[0]).toBe(ids[1]) // (a) retry reused the same id
    expect(ids[0]).toBeTruthy()
  })

  it('a deferred entry does not block the deliverable entries behind it', async () => {
    // 用户原话的另一半：一次投不出去不能让整条队列停摆。此前队首一旦进终局，头部闸门
    // （store.ts 的 `if (entry.status === 'failed') return`）会让后面每一条都再也发不出去——
    // 一次我们自己的观测失败升级成「这个 Session 再也发不出消息」。
    useAppStore.setState({ sessions: [runningAgent() as never] })
    const sent: string[] = []
    const submit = vi.spyOn(api.sessions, 'submitPrompt')
    submit.mockImplementationOnce(async () => { throw Object.assign(new Error('not ready yet'), { code: 'AGENT_PROMPT_SUBMISSION_BUSY' }) }) // 明确未受理
    submit.mockImplementation(async (_c, prompt) => { sent.push(prompt) })

    useAppStore.getState().enqueueAgentSteer('s', 'first')
    const first = useAppStore.getState().agentSteerQueues.s![0]!.operationId
    useAppStore.getState().enqueueAgentSteer('s', 'second')
    await useAppStore.getState().flushAgentSteerQueue('s')
    // 本轮到队首就停——保序是「按作者顺序投递」，不是「跳过投不出去的那条」。
    expect(sent).toEqual([])

    // 显式重试保留队首的 operationId；随后一次 wake 投递健康队尾。
    await useAppStore.getState().sendQueuedAgentSteer('s', first)
    await useAppStore.getState().flushAgentSteerQueue('s')
    expect(sent).toEqual(['first', 'second'])
    expect(useAppStore.getState().agentSteerQueues.s).toBeUndefined()
  })

  it('a refused "Send now" does not freeze the queue behind it', async () => {
    // 这条守的是**手动那条路**，它此前与自动路径犯同一个错，而且更常被点到：「Send now」正是用户
    // 想催一条排队消息时按的，催的时机基本都在 Agent 生成中——那正是 Core 拒绝的正常时刻。
    // 把它记成终局，一次正常的「催一下」就会让整条队列对着一个健康 Agent 停摆（头部闸门认 failed）。
    useAppStore.setState({ sessions: [runningAgent() as never] })
    const sent: string[] = []
    const submit = vi.spyOn(api.sessions, 'submitPrompt')
    submit.mockImplementationOnce(async () => { throw Object.assign(new Error('not ready yet'), { code: 'AGENT_PROMPT_SUBMISSION_BUSY' }) }) // 明确未受理
    submit.mockImplementation(async (_c, prompt) => { sent.push(prompt) })

    useAppStore.getState().enqueueAgentSteer('s', 'hurry this')
    useAppStore.getState().enqueueAgentSteer('s', 'and this')
    const first = useAppStore.getState().agentSteerQueues.s![0]!.operationId
    // 手动与自动共用投递 owner；拒绝原因驻留在条目上。
    await expect(useAppStore.getState().sendQueuedAgentSteer('s', first)).rejects.toMatchObject({ code: 'AGENT_PROMPT_SUBMISSION_BUSY' })
    expect(useAppStore.getState().agentSteerQueues.s![0]!.status).toBe('deferred')
    await useAppStore.getState().sendQueuedAgentSteer('s', first)

    // 决定性的一句：显式拒绝不清空原操作，也不阻断后续健康消息。
    await useAppStore.getState().flushAgentSteerQueue('s')
    expect(sent).toEqual(['hurry this', 'and this'])
    expect(useAppStore.getState().agentSteerQueues.s).toBeUndefined()
  })

  it('投递拒绝保留在队列条目上，重试不产生全局弹窗', async () => {
    // 原因必须可读，但自动拒绝和重试都不打断其他 Session。
    useAppStore.setState({ sessions: [runningAgent() as never] })
    const reported: string[] = []
    vi.spyOn(useAppStore.getState(), 'reportError').mockImplementation((e) => { reported.push(String(e)) })
    vi.spyOn(api.sessions, 'submitPrompt').mockRejectedValue(Object.assign(new Error('not ready yet'), { code: 'AGENT_PROMPT_SUBMISSION_BUSY' }))

    useAppStore.getState().enqueueAgentSteer('s', 'steer me')
    await useAppStore.getState().flushAgentSteerQueue('s')
    expect(reported).toEqual([])
    expect(useAppStore.getState().agentSteerQueues.s![0]!.error).toContain('not ready yet')

    await useAppStore.getState().flushAgentSteerQueue('s')
    await useAppStore.getState().flushAgentSteerQueue('s')
    // 仍保留在原队列等待明确重试，但不再上报——驻留状态由徽标那一档常驻表达。
    expect(useAppStore.getState().agentSteerQueues.s![0]).toMatchObject({ status: 'deferred', error: expect.stringContaining('not ready yet') })
    expect(reported).toEqual([])
  })

  it('重启后 hydrate 回来的队列照旧能投递，且不会替用户丢掉对不上 run 的那条', async () => {
    // 这里只验队列反序列化后的投递。进程重启另按 docs/testing/strategy.md《真实重启与恢复》验证。持久化本身在
    // store-persistence 那条钉了（partialize 逐字存下整份结构）；这一条钉的是**另一半**：
    // 存下来的形状喂回 store 之后，投递链真的认它——否则字虽然还在盘上，产品侧却永远发不出去。
    //
    // 走 JSON round trip 而不是直接 setState 一个对象：落盘要经过序列化，只有 round trip 能证明
    // 这份形状没有任何东西是靠内存引用活着的。
    const persisted = JSON.parse(JSON.stringify({
      's': [
        { operationId: 'op-live', runId: 'r', promptCondition: null, text: '重启前排的', status: 'queued' },
        // 对着旧 run 的那条：不许静默投进当前 run（它不是写给这个 run 的），也不许替用户删掉。
        { operationId: 'op-stale', runId: 'old-run', text: '写给上一个 run 的', status: 'queued' }
      ]
    }))
    useAppStore.setState({ sessions: [runningAgent() as never], agentSteerQueues: persisted })
    const sent: string[] = []
    const ids: string[] = []
    vi.spyOn(api.sessions, 'submitPrompt').mockImplementation(async (_c, prompt, operationId) => {
      sent.push(prompt); ids.push(operationId!)
    })

    await useAppStore.getState().flushAgentSteerQueue('s')

    // 对得上当前 run 的那条投出去了，而且用的是**存下来的那个** operationId——这就是关联键必须
    // 跟着一起持久化的理由：重启后同一条重试要让 Core 认出是同一次尝试，而不是写第二遍。
    expect(sent).toEqual(['重启前排的'])
    expect(ids).toEqual(['op-live'])
    // 过期那条留在队列里，内容一字不动。角标会如实说它不可投递（deliverability 那组守的是文案）。
    expect(useAppStore.getState().agentSteerQueues.s).toEqual([
      { operationId: 'op-stale', runId: 'old-run', text: '写给上一个 run 的', status: 'queued' }
    ])
  })

  it('(b) two different prompts get two different ids', async () => {
    useAppStore.setState({ sessions: [runningAgent() as never] })
    const ids: string[] = []
    vi.spyOn(api.sessions, 'submitPrompt').mockImplementation(async (_c, _p, operationId) => { ids.push(operationId!) })

    useAppStore.getState().enqueueAgentSteer('s', 'first prompt')
    useAppStore.getState().enqueueAgentSteer('s', 'second prompt')
    await useAppStore.getState().flushAgentSteerQueue('s')
    await useAppStore.getState().flushAgentSteerQueue('s')

    expect(ids).toHaveLength(2)
    expect(ids[0]).not.toBe(ids[1])
  })
})

describe('explicit Session admission', () => {
  it('freezes the explicit original control and drains without an observer Session', async () => {
    const original = { ...runningAgent(), hostId: 'origin', status: { state: 'running', observedAt: 2 },
      control: { kind: 'agent', hostId: 'origin', agentSessionId: 's', run: { runId: 'original-run' } } }
    const observer = { ...runningAgent(), hostId: 'observer',
      control: { kind: 'agent', hostId: 'observer', agentSessionId: 's', run: { runId: 'decoy-run' } } }
    useAppStore.setState({ sessions: [observer as never] })

    expect(useAppStore.getState().enqueueAgentSteer('s', 'original route', undefined, 'original-op', 'manual', undefined,
      { execution: 'immediate', originalSession: original as never })).toBe(true)
    const entry = useAppStore.getState().agentSteerQueues.s![0]!
    expect(entry.directInputControl).toEqual(original.control)
    expect(entry.directInputBinding?.expectedRun).toEqual(original.control.run)

    useAppStore.setState({ sessions: [] })
    const inspect = vi.spyOn(api.sessions, 'inspectInput').mockResolvedValue(null)
    const submit = vi.spyOn(api.sessions, 'submitPrompt').mockImplementation(async (_control, _text, operationId) =>
      promptCarrierWaiting('s', 'original-run', operationId!))
    await useAppStore.getState().sendQueuedAgentSteer('s', entry.operationId)

    // Initial local intake checks the key atomically at Core. An observer read cannot gate it.
    expect(inspect).not.toHaveBeenCalled()
    expect(submit).toHaveBeenCalledTimes(1)
    expect(useAppStore.getState().agentSteerQueues.s).toEqual([expect.objectContaining({
      operationId: 'original-op', directInputControl: original.control, inputReceipt: promptCarrierWaiting('s', 'original-run', 'original-op')
    })])
    expect(submit.mock.calls[0]?.slice(0, 4)).toEqual([original.control, 'original route', 'original-op', entry.directInputBinding])
  })

  it('freezes the explicit original control even before a queued Send chooses direct delivery', () => {
    const original = { ...runningAgent(), hostId: 'origin',
      control: { kind: 'agent', hostId: 'origin', agentSessionId: 's', run: { runId: 'original-run' } } }
    useAppStore.setState({ sessions: [] })

    expect(useAppStore.getState().enqueueAgentSteer('s', 'queued original', undefined, 'queued-original-op', undefined, undefined,
      { originalSession: original as never })).toBe(true)
    expect(useAppStore.getState().agentSteerQueues.s![0]).toEqual(expect.objectContaining({
      operationId: 'queued-original-op', directInputControl: original.control, runId: 'original-run'
    }))
  })
  it('routes an original member through its frozen creation and raw Session identity', async () => {
    const original = { ...runningAgent(), hostId: 'origin',
      control: { kind: 'agent', hostId: 'origin', agentSessionId: 's', run: { runId: 'original-run' } } }
    const originalMember = { hostId: 'origin', target: { reference: { runtimeId: 'original-runtime', spaceId: 'original-space' }, regionId: 'original-region',
      runtimeId: 'original-runtime', agentSessionId: 's', expectedRun: original.control.run,
      expectedAdmission: { kind: 'creation' as const, operationId: 'original-create' } } }
    const owner = originalSourceInputOwnerKey(originalMember.target.runtimeId, originalMember.target.agentSessionId)
    useAppStore.setState({ sessions: [] })
    expect(useAppStore.getState().enqueueAgentSteer(owner, 'Source original', undefined, 'source-op', 'manual', undefined,
      { execution: 'immediate', originalMember, originalSession: original as never })).toBe(true)
    const inspect = vi.spyOn(api.sessions, 'inspectInput').mockResolvedValue(null)
    const submit = vi.spyOn(api.sessions, 'submitPrompt').mockImplementation(async (_control, _text, operationId) =>
      promptCarrierWaiting('s', 'original-run', operationId!))
    await useAppStore.getState().sendQueuedAgentSteer(owner, 'source-op')

    const route = { kind: 'space-member-target', target: originalMember }
    expect(inspect).toHaveBeenCalledWith(route, { kind: 'prompt', agentSessionId: 's', expectedRun: original.control.run, submissionId: 'source-op' })
    expect(submit.mock.calls[0]?.slice(0, 4)).toEqual([route, 'Source original', 'source-op',
      { expectedRun: original.control.run, admissionIntent: { kind: 'manual-actor' } }])
    expect(useAppStore.getState().agentSteerQueues[owner]![0]).toMatchObject({ originalMember, inputIntakeStarted: true })
  })
})
describe('complete inputs use the actual Core carrier boundary', () => {
  const original = '  完整引用 \"保留\" \n'.repeat(7000)

  it('queues and edits a complete input above the old cap without changing its identity', () => {
    useAppStore.setState({ sessions: [runningAgent() as never] })
    const rejected = vi.fn()
    expect(Buffer.byteLength(original)).toBeGreaterThan(64 * 1024)
    expect(useAppStore.getState().enqueueAgentSteer('s', original, rejected, 'complete-original')).toBe(true)
    const entry = useAppStore.getState().agentSteerQueues.s![0]!
    expect(entry.text).toBe(original)
    const edited = original + '最后一行'
    useAppStore.getState().editQueuedAgentSteer('s', entry.operationId, original, edited)
    expect(useAppStore.getState().agentSteerQueues.s).toEqual([{ ...entry, text: edited }])
    expect(useAppStore.persist.getOptions().partialize!(useAppStore.getState()).agentSteerQueues!.s).toEqual([{ ...entry, text: edited }])
    expect(rejected).not.toHaveBeenCalled()
  })

  it('send reaches the Core boundary with every original character above the old cap', async () => {
    useAppStore.setState({ sessions: [runningAgent() as never] })
    vi.spyOn(api.sessions, 'inspectInput').mockResolvedValue(null)
    const rejected = vi.fn(), submit = vi.spyOn(api.sessions, 'submitPrompt').mockImplementation(async (_c, _t, id) => promptCarrierWaiting('s', 'r', id))
    expect(useAppStore.getState().send('s', original, rejected, 'manual')).toBe(true)
    await vi.waitFor(() => expect(submit).toHaveBeenCalledOnce())
    expect(submit.mock.calls[0]![1]).toBe(original)
    expect(submit.mock.calls[0]![2]).toBeTruthy()
    expect(rejected).not.toHaveBeenCalled()
  })

  it('a carrier refusal retains the original input while an independent short input proceeds', async () => {
    useAppStore.setState({ sessions: [runningAgent() as never] })
    vi.spyOn(api.sessions, 'inspectInput').mockResolvedValue(null)
    const submit = vi.spyOn(api.sessions, 'submitPrompt')
      .mockRejectedValueOnce(new Error('Original carrier refused the complete encoded frame'))
      .mockImplementation(async (_c, _t, id) => promptCarrierWaiting('s', 'r', id))
    const rejected = vi.fn()
    expect(useAppStore.getState().send('s', original, rejected, 'manual')).toBe(true)
    expect(useAppStore.getState().send('s', 'independent short input', rejected, 'manual')).toBe(true)
    const entries = useAppStore.getState().agentSteerQueues.s!
    await vi.waitFor(() => expect(submit).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(useAppStore.getState().agentSteerInFlight.s).toBeUndefined())
    expect(submit.mock.calls.map(call => [call[1], call[2]])).toEqual(entries.map(entry => [entry.text, entry.operationId]))
    expect(useAppStore.getState().agentSteerQueues.s).toEqual([
      expect.objectContaining({ operationId: entries[0]!.operationId, runId: 'r', status: 'deferred', text: original }),
      expect.objectContaining({ operationId: entries[1]!.operationId, inputReceipt: promptCarrierWaiting('s', 'r', entries[1]!.operationId) })
    ])
    await useAppStore.getState().flushAgentSteerQueue('s')
    expect(submit).toHaveBeenCalledTimes(2)
    expect(useAppStore.getState().sessions[0]!.processState).toBe('running')
  })
})
