import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentMuxAgentSession, AgentMuxInteractionOperationReceipt, AgentMuxInteractionRequest } from '@agentmux/core'
import { MobileApp } from '../src/MobileApp'
import { MobileSpatialNavigation } from '../src/navigation/MobileSpatialNavigation'
import { MobileNeedsYouAnswer, mobileTicketChoices } from '../src/navigation/MobileNeedsYouAnswer'
import { MobileLocalDraftsOwner, useMobileLocalDrafts, type MobileLocalDrafts } from '../src/conversation/local-drafts-owner'
import { createLocalDrafts } from '../src/conversation/local-drafts'
import { MobileWebUpdateSafetyProvider, useMobileWebUpdateSafety } from '../src/mobile-web/update-safety'
import { MobileConversationSurface } from '../src/conversation/MobileConversationSurface'
import { createBrowserPlatform } from '../src/platform/browser'
import { mobileNeedsYou } from '../src/navigation/needs-you'
import type { MobileAgentPresentation } from '../src/navigation/mobile-agent-status'
import { DEVICE_WORKFACE_KEY, DeviceWorkfaceStore, emptyDeviceWorkface, getDeviceWorkface } from '../src/recovery/device-workface'
import { button, click, deferred, editor, evidence, fixture, mount, mounted, paste, session, waitForElement } from './conversation-fixture'

const permission = (options: Extract<AgentMuxInteractionRequest, { kind: 'permission' }>['options'] = [{ id: 'allow', label: '允许本次', kind: 'allow-once' }, { id: 'deny', label: '拒绝', kind: 'reject-once' }]): Extract<AgentMuxInteractionRequest, { kind: 'permission' }> => ({
  kind: 'permission', id: 'request-1', agentSessionId: 'waiting', title: '读取 ~/资料 目录', options, permissionHook: { receiptId: 'hook-1' },
  evidence: { ...evidence, run: { runId: 'run-waiting' } } })
const question = (count: number, questions = 1): Extract<AgentMuxInteractionRequest, { kind: 'question' }> => ({
  kind: 'question', id: 'question-1', agentSessionId: 'waiting', evidence: { ...evidence, run: { runId: 'run-waiting' } },
  questions: Array.from({ length: questions }, (_, q) => ({ id: `q${q}`, prompt: '用哪种方案？', options: Array.from({ length: count }, (_, i) => ({ id: `o${i}`, label: `方案 ${i + 1}` })) })) })
const row: MobileAgentPresentation = { agentSessionId: 'waiting', name: '资料整理', project: '原项目', detail: '', group: 'attention', state: 'waiting', stateMark: 'attention', providerId: 'codex', recap: null }

beforeEach(async () => { localStorage.clear(); await getDeviceWorkface().replaceBackup(emptyDeviceWorkface()) })
afterEach(async () => {
  for (const view of mounted.splice(0)) { await act(async () => view.root.unmount()); view.element.remove() }
  document.body.replaceChildren(); vi.restoreAllMocks()
})

function waiting(request: AgentMuxInteractionRequest): AgentMuxAgentSession {
  return { ...session('waiting'), pendingInteraction: { request } }
}
function receipt(input: Parameters<ReturnType<typeof fixture>['respond']>[0], delivery: AgentMuxInteractionOperationReceipt['delivery']): AgentMuxInteractionOperationReceipt {
  return { agentSessionId: input.agentSessionId, operationId: input.operationId, run: input.expectedRun, expectedRequest: input.expectedRequest,
    response: input.response, delivery, nativeAdoption: 'unknown' }
}
async function focus(request: AgentMuxInteractionRequest, mote = false) {
  const f = fixture(), open = vi.fn(), reads = vi.fn()
  f.sessions.set('waiting', waiting(request))
  f.client.runtimeIdentity = () => ({ hostId: 'host-original' } as ReturnType<typeof f.client.runtimeIdentity>)
  const context = { spaceId: 'mote-space', zoneId: 'mote-zone', tabId: 'mote-tab', regionId: 'mote-region' }
  const catalog = { spaces: mote ? [{ spaceId: context.spaceId, kind: 'mote', name: '协调', hostId: 'host-original' }] : [],
    zones: [], tabs: [], regions: mote ? [{ kind: 'agent', tabId: context.tabId, regionId: context.regionId, agentSessionId: 'waiting', execution: { hostId: 'host-original' }, runId: 'run-waiting' }] : [], bindings: [], locations: mote ? [context] : [], agentPresentation: [row] }
  f.client.forwardRpc = vi.fn().mockImplementation(async () => { reads(); return { catalog } })
  let local!: MobileLocalDrafts
  function LocalProbe() { local = useMobileLocalDrafts(); return null }
  const scene = (visible = true) => <MobileLocalDraftsOwner><LocalProbe />{visible && <MobileSpatialNavigation client={f.client} connected home="focus" sessions={[]} openSession={open} needsYou={mobileNeedsYou([row])} />}</MobileLocalDraftsOwner>
  const view = await mount(scene())
  const card = () => view.element.querySelector<HTMLElement>('.mobile-needs-you-card')!
  return { ...f, ...view, open, reads, context, get local() { return local }, get card() { return card() },
    show: (visible: boolean) => view.render(scene(visible)),
    choice: (label: string) => [...card().querySelectorAll<HTMLButtonElement>('.mobile-ticket-answer__choices button')].find(value => value.textContent === label || value.querySelector('.agent-interaction__label')?.textContent === label)! }
}

describe('which requests fit one tap', () => {
  it('answers permission requests up to three options and single questions up to four, from the shared plan', () => {
    expect(mobileTicketChoices(permission())?.choices.map(value => [value.label, value.primary, value.response])).toEqual([
      ['允许本次', true, { kind: 'permission', requestId: 'request-1', decision: { outcome: 'selected', optionId: 'allow' } }],
      ['拒绝', false, { kind: 'permission', requestId: 'request-1', decision: { outcome: 'selected', optionId: 'deny' } }]])
    expect(mobileTicketChoices(question(4))?.choices.map(value => value.response)).toContainEqual(
      { kind: 'question', requestId: 'question-1', outcome: 'answered', answers: [{ questionId: 'q0', optionId: 'o3' }] })
    expect(mobileTicketChoices(question(5))).toBeNull()
    expect(mobileTicketChoices(question(2, 2))).toBeNull()
    expect(mobileTicketChoices(permission([1, 2, 3, 4].map(i => ({ id: `p${i}`, label: `选项 ${i}`, kind: 'allow-once' as const }))))).toBeNull()
    expect(mobileTicketChoices({ ...permission(), responseUnavailableReason: 'Continue in the original terminal.' })).toBeNull()
    expect(mobileTicketChoices(undefined)).toBeNull()
  })
})

describe('the one-tap answer on a needs-you ticket', () => {
  it('resets the pending touch and scroll when the same question ID changes its consequences', async () => {
    const request = question(2), f = await focus(request)
    const original = f.card.querySelector<HTMLElement>('.mobile-ticket-answer__question')!
    original.scrollTop = 180
    const pressed = original.querySelector('button')!
    const changed = structuredClone(request)
    changed.questions[0]!.options[0]!.description = '所有成员可见'
    await act(async () => f.emit({ type: 'agent-session', session: waiting(changed) }))
    const next = f.card.querySelector<HTMLElement>('.mobile-ticket-answer__question')!
    expect(next.textContent).toContain('所有成员可见')
    expect(next.scrollTop).toBe(0)
    expect(pressed.isConnected).toBe(false)
    await click(pressed)
    expect(f.respond).not.toHaveBeenCalled()
  })

  it('shows the full decision and each option’s consequences before answering the selected original option', async () => {
    const prompt = '这次更新会替换正在使用的配置。\n本次要应用到哪个环境？'
    const options = [
      { id: 'preview', label: '应用当前配置到预览环境', description: '仅预览成员可以看到。' },
      { id: 'live', label: '应用当前配置到正式环境', description: '所有用户会立即看到。' }
    ]
    const request: AgentMuxInteractionRequest = { kind: 'question', id: 'rollout', agentSessionId: 'waiting',
      evidence: { ...evidence, source: 'native-rpc', run: { runId: 'run-waiting' } },
      questions: [{ id: 'environment', title: '配置更新', prompt, options }] }
    const f = await focus(request)
    f.respond.mockImplementation(async input => receipt(input, 'bytes-accepted'))
    expect(f.card.textContent).toContain('配置更新')
    expect(f.card.textContent).toContain(prompt)
    expect(f.card.querySelector('[role="group"]')?.getAttribute('aria-label')).toBe(prompt)
    const choices = [...f.card.querySelectorAll<HTMLButtonElement>('[role="group"] button')]
    expect(choices).toHaveLength(options.length)
    for (const [index, option] of options.entries()) {
      expect(choices[index]!.textContent).toContain(option.label)
      expect(choices[index]!.textContent).toContain(option.description)
    }
    expect(f.respond).not.toHaveBeenCalled()
    await click(choices[1]!)
    expect(f.respond).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ expectedRequest: request,
      response: { kind: 'question', requestId: request.id, outcome: 'answered', answers: [{ questionId: 'environment', optionId: 'live' }] } }))
    expect(f.card.querySelector('[data-phase="confirmed"]')).not.toBeNull()
  })

  it.each([undefined, '用哪种方案？'])('shows a short prompt once when its title is %s', async title => {
    const request = question(2)
    request.evidence.source = 'native-rpc'
    if (title) request.questions[0]!.title = title
    const f = await focus(request)
    expect(f.card.textContent?.match(/用哪种方案？/gu)).toHaveLength(1)
    expect(f.choice('方案 2').disabled).toBe(false)
  })

  it('protects a pending question read across ticket remounts without restoring unsent work as unknown', async () => {
    const f = fixture(), read = deferred<AgentMuxAgentSession>(), verify = vi.fn()
    const target = waiting({ ...question(2), evidence: { ...evidence, source: 'native-rpc', run: { runId: 'run-waiting' } } })
    f.sessions.set('waiting', target)
    vi.mocked(f.client.readAgentSession).mockImplementationOnce(() => read.promise)
    f.respond.mockImplementation(async input => receipt(input, 'bytes-accepted'))
    let apply!: ReturnType<typeof useMobileWebUpdateSafety>['apply'], local!: MobileLocalDrafts
    function Probe() { apply = useMobileWebUpdateSafety().apply; local = useMobileLocalDrafts(); return null }
    const scene = (visible: boolean) => <MobileWebUpdateSafetyProvider verifyConnection={verify}>
      <MobileLocalDraftsOwner><Probe />{visible && <MobileNeedsYouAnswer client={f.client} connected agentSessionId="waiting"
        heading={() => null} onAnswered={vi.fn()} onOpen={vi.fn()} />}</MobileLocalDraftsOwner>
    </MobileWebUpdateSafetyProvider>
    const view = await mount(scene(true))
    await act(async () => { button(view.element, '方案 1').click(); button(view.element, '方案 2').click() })
    expect(f.client.readAgentSession).toHaveBeenCalledExactlyOnceWith('waiting')
    expect(f.respond).not.toHaveBeenCalled()
    // A concurrent draft save must not accidentally persist a preflight as sending.
    local.drafts.set('unrelated', '原草稿')
    await local.save()
    const restored = createLocalDrafts()
    expect(restored.responses.size).toBe(0)
    expect(restored.drafts.get('unrelated')).toBe('原草稿')
    await view.render(scene(false))
    expect(await apply()).toMatchObject({ status: 'blocked', message: expect.stringContaining('答复') })
    expect(verify).not.toHaveBeenCalled()
    await view.render(scene(true))
    expect(button(view.element, '方案 2').disabled).toBe(true)
    await act(async () => read.resolve(target))
    expect(f.respond).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ response: expect.objectContaining({
      answers: [{ questionId: 'q0', optionId: 'o0' }] }) }))
    await vi.waitFor(() => expect(view.element.querySelector('[data-phase="confirmed"]')).not.toBeNull())
  })

  it.each(['this page', 'another page'])('does not dispatch a permission if %s replaced the device record during its read', async page => {
    const f = await focus(permission()), read = deferred<AgentMuxAgentSession>()
    vi.mocked(f.client.readAgentSession).mockImplementationOnce(() => read.promise)
    await click(f.choice('允许本次'))
    expect(f.local.responses.size).toBe(0)
    const device = page === 'this page' ? getDeviceWorkface() : new DeviceWorkfaceStore(() => localStorage)
    await act(async () => { await device.replaceBackup(emptyDeviceWorkface()) })
    const replacement = device.snapshot().record
    await act(async () => read.resolve(waiting(permission())))
    expect(f.respond).not.toHaveBeenCalled()
    expect(f.local.responses.size).toBe(0)
    expect(device.snapshot().record).toEqual(replacement)
  })

  it('keeps a permission retryable when the device cannot durably save the checked answer', async () => {
    const f = await focus(permission())
    f.respond.mockImplementation(async input => receipt(input, 'hook-written'))
    const fault = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw Error('device write unavailable') })
    await click(f.choice('拒绝'))
    expect(f.respond).not.toHaveBeenCalled()
    const refused = [...f.local.responses.values()][0]!
    expect(refused.phase).toBe('rejected')
    expect(f.choice('拒绝').disabled).toBe(false)
    fault.mockRestore()
    await click(f.choice('拒绝'))
    expect(f.respond).toHaveBeenCalledExactlyOnceWith(refused.original!.input)
  })

  it('reads and answers one addressable question without the directory reader', async () => {
    const f = fixture()
    const request = { ...question(2), evidence: { ...evidence, source: 'native-rpc' as const, run: { runId: 'run-waiting' } } }
    f.sessions.set('waiting', waiting(request))
    vi.spyOn(f.client, 'agentSession').mockImplementation(() => { throw Error('Directory reader lost') })
    f.respond.mockImplementation(async input => receipt(input, 'bytes-accepted'))
    const view = await mount(<MobileLocalDraftsOwner><MobileNeedsYouAnswer client={f.client} connected agentSessionId="waiting"
      heading={() => null} onAnswered={vi.fn()} onOpen={vi.fn()} /></MobileLocalDraftsOwner>)
    expect(f.client.readAgentSession).toHaveBeenCalledExactlyOnceWith('waiting', expect.objectContaining({ signal: expect.any(AbortSignal) }))
    await click(button(view.element, '方案 2'))
    expect(f.client.readAgentSession).toHaveBeenCalledTimes(2)
    expect(f.respond).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ agentSessionId: 'waiting',
      expectedRequest: request, expectedRun: request.evidence.run,
      response: { kind: 'question', requestId: request.id, outcome: 'answered', answers: [{ questionId: 'q0', optionId: 'o1' }] } }))
    expect(view.element.querySelector('[data-phase="confirmed"]')).not.toBeNull()
  })

  it('records a lost Focus question reply without waiting for a report or repeating the answer', async () => {
    const f = await focus({ ...question(2), evidence: { ...evidence, source: 'native-rpc', run: { runId: 'run-waiting' } } })
    const report = vi.fn().mockReturnValue(new Promise(() => {}))
    f.client.forwardRpc = report
    f.respond.mockRejectedValueOnce(Object.assign(Error('private reply'), { detail: 'private detail' }))
    await click(f.choice('方案 2'))
    await vi.waitFor(() => expect(f.card.querySelector('[data-phase="unknown"]')).not.toBeNull())
    const input = f.respond.mock.calls[0]![0]
    expect(report).toHaveBeenCalledWith('message.delivery.report', { hostId: 'local',
      record: expect.objectContaining({ agentSessionId: 'waiting', operationId: input.operationId, stage: 'question.sync.unknown',
        expectedRunId: 'run-waiting', promptDigest: null }) }, {}, expect.objectContaining({ runtimeId: 'original-runtime' }))
    const record = report.mock.calls.find(([method]) => method === 'message.delivery.report')![1].record
    expect(JSON.stringify(record)).not.toMatch(/private|用哪种方案|方案 2|question-1|optionId|stack/)
    expect(f.local.diagnostics.get(record.logId)?.localSaved).toBe(true)
    expect(f.respond).toHaveBeenCalledTimes(1)
  })

  it('leaves a refused preflight retryable without answering an unseen replacement or a permission over a question-only connection', async () => {
    const f = await focus(permission())
    f.respond.mockImplementation(async input => receipt(input, 'hook-written'))
    const replacement = { ...permission(), permissionHook: { receiptId: 'replacement' } }
    f.sessions.set('waiting', waiting(replacement))
    await click(f.choice('允许本次'))
    expect(f.respond).not.toHaveBeenCalled()
    const original = [...f.local.responses.values()][0]!
    expect(original.phase).toBe('rejected')
    expect(f.choice('允许本次').disabled).toBe(false)
    f.sessions.set('waiting', waiting(permission()))
    Object.assign(f.client, { questionOnlyInteractions: true })
    await click(f.choice('允许本次'))
    expect(f.respond).not.toHaveBeenCalled()
    expect(f.choice('允许本次').disabled).toBe(true)
    Object.assign(f.client, { questionOnlyInteractions: false })
    await act(async () => f.emit({ type: 'agent-session', session: waiting(permission()) }))
    await click(f.choice('允许本次'))
    expect(f.respond).toHaveBeenCalledExactlyOnceWith(original.original!.input)
  })

  it.each(['before', 'after'] as const)('refreshes the original badge when a Focus answer settles %s opening another conversation', async timing => {
    const f = fixture(), pending = deferred<AgentMuxInteractionOperationReceipt>()
    f.sessions.set('waiting', waiting(permission()))
    f.client.runtimeIdentity = () => ({ hostId: 'host-original' } as ReturnType<typeof f.client.runtimeIdentity>)
    f.respond.mockImplementation(() => pending.promise)
    const other = { ...row, agentSessionId: 'peer', name: '另一个 Agent', state: 'working', group: 'working', stateMark: 'working' }
    const catalog = { spaces: [], zones: [], tabs: [], regions: [], locations: [], bindings: [], agentPresentation: [row, other] }
    const stale = deferred<{ catalog: typeof catalog }>(), refreshes: AbortSignal[] = []
    const status = vi.fn(() => ({ catalog: { ...catalog, agentPresentation: f.sessions.get('waiting')?.pendingInteraction ? [row, other] : [other] } }))
    let initial = true
    f.client.forwardRpc = vi.fn().mockImplementation(async (method, params, context) => {
      if (method !== 'space.ls') throw Error('Unexpected observation: ' + method)
      if (params.presentation === 'status') return status()
      if (initial) { initial = false; return { catalog } }
      refreshes.push(context.signal)
      return stale.promise
    })
    await getDeviceWorkface().updatePresentation({ selectedSessionId: null, hostUrl: '', panel: 'sessions' },
      { primary: 'focus', showSession: false, showGoalWork: false, identity: null, profile: null })
    const view = await mount(<MobileApp restoreWorkface client={f.client} connection={{ state: 'connected', message: '原 Host' }} platform={createBrowserPlatform()} />)
    const card = await waitForElement(view.element, '.mobile-needs-you-card')
    const open = button(view.element, '另一个 Agent · 更多操作').closest('li')!.querySelector<HTMLButtonElement>('.mobile-agent-row__open')!
    await click(button(card, '允许本次'))
    const input = f.respond.mock.calls[0]![0]
    expect(input.agentSessionId).toBe('waiting')
    const badge = () => view.element.querySelector('.mobile-back-badge')?.textContent
    if (timing === 'after') {
      await click(open)
      expect(badge()).toBe('1')
      expect(status).not.toHaveBeenCalled()
    }
    await act(async () => pending.resolve(receipt(input, 'hook-written')))
    if (timing === 'after') expect(status).toHaveBeenCalledOnce()
    else expect(refreshes).toHaveLength(1)
    await act(async () => f.emit({ type: 'agent-session', session: session('waiting') }))
    if (timing === 'before') {
      expect(refreshes).toHaveLength(2)
      await click(open)
      expect(refreshes.every(signal => signal.aborted)).toBe(true)
    }
    expect(status).toHaveBeenCalledTimes(timing === 'before' ? 1 : 2)
    expect(badge()).toBeUndefined()
    await act(async () => stale.resolve({ catalog }))
    expect(badge()).toBeUndefined()
    expect(view.element.querySelector('.mobile-conversation')?.getAttribute('data-agent-session-id')).toBe('peer')
    expect(f.respond).toHaveBeenCalledOnce()
    expect(f.submit).not.toHaveBeenCalled()
  })

  it('lets the person inspect the original permission on Focus and answer only the current same-title request', async () => {
    const described = (id: string, description: string, command: string): ReturnType<typeof permission> => ({
      ...permission(), id, title: '检查工作区', toolName: 'Shell',
      permissionHook: { receiptId: id }, toolDescription: description,
      toolInputShape: 'command-and-description', toolInput: JSON.stringify({ command, description })
    })
    const original = described('read-1', '核对源文件', 'git status --short')
    const next = described('read-2', '核对变更摘要', 'git diff --stat')
    const f = await focus(original)
    f.respond.mockImplementation(async input => receipt(input, 'hook-written'))
    expect(f.card.textContent).toContain('Shell · 来自工具请求')
    expect(f.card.textContent).toContain('核对源文件')
    expect(f.card.querySelector('pre')?.textContent).toBe('git status --short')
    const summary = f.card.querySelector('details summary')!
    await click(summary)
    expect(f.card.querySelector('details')?.open).toBe(true)
    expect(f.card.querySelector('details pre')?.textContent).toBe(JSON.stringify({ command: 'git status --short', description: '核对源文件' }))
    expect(f.respond).not.toHaveBeenCalled()
    expect(f.open).not.toHaveBeenCalled()
    const choice = f.choice('允许本次')
    choice.focus()
    await act(async () => f.emit({ type: 'agent-session', session: waiting(next) }))
    expect(f.card.querySelector('details')?.open).toBe(false)
    expect(f.card.textContent).not.toContain('核对源文件')
    expect(f.card.textContent).toContain('核对变更摘要')
    expect(f.card.querySelector('pre')?.textContent).toBe('git diff --stat')
    expect(document.activeElement).toBe(choice)
    await click(choice)
    expect(f.respond).toHaveBeenCalledOnce()
    expect(f.respond.mock.calls[0]![0]).toMatchObject({ expectedRequest: next,
      response: { kind: 'permission', requestId: 'read-2', decision: { outcome: 'selected', optionId: 'allow' } } })
    await vi.waitFor(() => expect(f.card.querySelector('.mobile-ticket-answer')?.getAttribute('data-phase')).toBe('confirmed'))
    expect(f.card.querySelector('pre')).toBeNull()
  })

  it('keeps every parameter visible on the ticket when the command alone would omit a field', async () => {
    const toolInput = JSON.stringify({ command: 'git status', description: '确认目录', cwd: '/other' })
    const f = await focus({ ...permission(), toolDescription: '确认目录', toolInput, toolInputShape: 'command-and-description' })
    expect(f.card.querySelector('pre')?.textContent).toBe(toolInput)
    expect(f.card.querySelector('details')).toBeNull()
    expect(f.respond).not.toHaveBeenCalled()
  })

  it('shows both scopes before submitting a same-name native permission choice', async () => {
    const f = await focus(permission([
      { id: 'once', label: '同意', kind: 'allow-once' },
      { id: 'persist', label: '同意', kind: 'allow-always' },
      { id: 'deny', label: '拒绝', kind: 'reject-always', description: '此目录' }
    ]))
    f.respond.mockImplementation(async input => receipt(input, 'hook-written'))
    const choices = [...f.card.querySelectorAll<HTMLButtonElement>('.mobile-ticket-answer__choices button')]
    expect(choices.map(node => node.textContent)).toEqual(['同意 仅本次', '同意 持续', '拒绝 持续此目录'])
    await click(choices[1]!)
    expect(f.respond.mock.calls.map(([input]) => input.response)).toEqual([
      { kind: 'permission', requestId: 'request-1', decision: { outcome: 'selected', optionId: 'persist' } }
    ])
  })

  it('saves on the device, answers the exact request once through Core, then collapses and refreshes the directory', async () => {
    const f = await focus(permission())
    f.respond.mockImplementation(async input => {
      // Observe ordering at the real SDK boundary, before its receipt can trigger the final save.
      expect(getDeviceWorkface().snapshot().record.conversation.responses.map(([, value]) =>
        (value as { original?: { input: { operationId: string } } }).original?.input.operationId)).toContain(input.operationId)
      return receipt(input, 'hook-written')
    })
    expect(f.card.querySelector('.mobile-ticket-answer__title')?.textContent).toBe('读取 ~/资料 目录')
    const before = f.reads.mock.calls.length
    await click(f.choice('允许本次'))
    expect(f.respond).toHaveBeenCalledTimes(1)
    const input = f.respond.mock.calls[0]![0]
    expect(input).toMatchObject({ agentSessionId: 'waiting', expectedRun: { runId: 'run-waiting' }, expectedRequest: permission(),
      response: { kind: 'permission', requestId: 'request-1', decision: { outcome: 'selected', optionId: 'allow' } } })
    expect(input.operationId).toEqual(expect.any(String))
    // The device record held the original answer before Core saw it.
    expect(getDeviceWorkface().snapshot().record.conversation.responses.map(([, value]) => (value as { original?: { input: { operationId: string } } }).original?.input.operationId)).toContain(input.operationId)
    await vi.waitFor(() => expect(f.card.querySelector('.mobile-ticket-answer')?.getAttribute('data-phase')).toBe('confirmed'))
    expect(f.card.querySelector('.mobile-ticket-answer__choices')).toBeNull()
    await vi.waitFor(() => expect(f.reads.mock.calls.length).toBe(before + 1))
    // Real SDK observations return distinct objects; neither may restart the directory poll.
    const pointRead = vi.spyOn(f.client, 'agentSession').mockImplementation(id => structuredClone(f.sessions.get(id)!))
    await act(async () => f.emit({ type: 'agent-session', session: waiting(permission()) }))
    await act(async () => f.emit({ type: 'agent-session', session: { ...waiting(permission()), updatedAt: 10 } }))
    expect(f.reads.mock.calls.length).toBe(before + 1)
    pointRead.mockRestore()
    expect(f.open).not.toHaveBeenCalled()
    // Core closes the request: the directory is read again at once, not on the next periodic read.
    const confirmedReads = f.reads.mock.calls.length
    await act(async () => f.emit({ type: 'agent-session', session: session('waiting') }))
    await vi.waitFor(() => expect(f.reads.mock.calls.length).toBeGreaterThan(confirmedReads))
  })

  it('keeps response operations and directory refreshes scoped to the exact request Run', async () => {
    const f = await focus(permission())
    f.respond.mockImplementation(async input => receipt(input, 'hook-written'))
    await click(f.choice('允许本次'))
    const original = f.respond.mock.calls[0]![0]
    const nextRequest = { ...permission(), evidence: { ...evidence, run: { runId: 'run-next' } } }
    await act(async () => f.emit({ type: 'agent-session', session: { ...waiting(nextRequest), run: { runId: 'run-next' } } }))
    expect(f.choice('允许本次').getAttribute('aria-pressed')).toBe('false')
    await click(f.choice('允许本次'))
    expect(f.respond).toHaveBeenCalledTimes(2)
    const next = f.respond.mock.calls[1]![0]
    expect(next.operationId).not.toBe(original.operationId)
    expect(next.expectedRun.runId).toBe('run-next')
    expect(next.expectedRequest.evidence?.run?.runId).toBe('run-next')
  })

  it('keeps focus but never carries a chosen option into a new request that reuses its choice id', async () => {
    const f = await focus(permission()), pending = deferred<AgentMuxInteractionOperationReceipt>()
    f.respond.mockRejectedValueOnce(Object.assign(new Error('The original request closed.'), { code: 'UNKNOWN_AGENT_INTERACTION', detail: 'interaction_unclaimed', controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 } }))
      .mockImplementationOnce(() => pending.promise)
    await click(f.choice('允许本次'))
    await vi.waitFor(() => expect(f.card.querySelector('.mobile-ticket-answer__issue')).not.toBeNull())
    const original = f.respond.mock.calls[0]![0], choice = f.choice('允许本次')
    expect(choice.disabled).toBe(false)
    expect(choice.getAttribute('aria-pressed')).toBe('false')
    choice.focus()
    expect(document.activeElement).toBe(choice)

    const nextRequest = { ...permission(), id: 'request-2', title: '读取第二项资料', permissionHook: { receiptId: 'hook-2' } }
    await act(async () => f.emit({ type: 'agent-session', session: waiting(nextRequest) }))
    const nextChoice = f.choice('允许本次')
    expect(nextChoice).toBe(choice)
    expect(document.activeElement).toBe(choice)
    expect(nextChoice.disabled).toBe(false)
    expect(nextChoice.getAttribute('aria-pressed')).toBe('false')
    expect(f.card.querySelector('.mobile-ticket-answer')?.getAttribute('data-request-id')).toBe('request-2')
    expect(f.respond).toHaveBeenCalledTimes(1)

    await click(nextChoice)
    expect(f.respond).toHaveBeenCalledTimes(2)
    const next = f.respond.mock.calls[1]![0]
    expect(next).toMatchObject({ agentSessionId: 'waiting', expectedRun: { runId: 'run-waiting' }, expectedRequest: nextRequest,
      response: { kind: 'permission', requestId: 'request-2', decision: { outcome: 'selected', optionId: 'allow' } } })
    expect(next.operationId).not.toBe(original.operationId)
    expect(nextChoice.getAttribute('aria-pressed')).toBe('true')
    expect(nextChoice.disabled).toBe(true)
    await act(async () => pending.resolve(receipt(next, 'hook-written')))
    await vi.waitFor(() => expect(f.card.querySelector('.mobile-ticket-answer')?.getAttribute('data-phase')).toBe('confirmed'))
    expect(f.respond).toHaveBeenCalledTimes(2)
    expect(f.open).not.toHaveBeenCalled()
  })

  it('never answers twice: a pending or unknown answer has no tappable choices and points to the conversation', async () => {
    const f = await focus(permission()), pending = deferred<AgentMuxInteractionOperationReceipt>()
    f.respond.mockImplementation(() => pending.promise)
    await click(f.choice('拒绝'))
    expect(f.card.querySelector('.mobile-ticket-answer')?.getAttribute('data-phase')).toBe('sending')
    expect([...f.card.querySelectorAll<HTMLButtonElement>('.mobile-ticket-answer__choices button')].every(value => value.disabled)).toBe(true)
    await click(f.choice('允许本次'))
    expect(f.respond).toHaveBeenCalledTimes(1)
    const input = f.respond.mock.calls[0]![0]
    await act(async () => pending.resolve(receipt(input, 'unknown')))
    await vi.waitFor(() => expect(f.card.querySelector('.mobile-ticket-answer')?.getAttribute('data-phase')).toBe('unknown'))
    expect(f.card.querySelector('.mobile-ticket-answer__choices')).toBeNull()
    await click([...f.card.querySelectorAll('button')].find(value => value.textContent === '打开对话查看')!)
    expect(f.open).toHaveBeenCalledWith('waiting', expect.objectContaining({ name: '资料整理' }))
    expect(f.respond).toHaveBeenCalledTimes(1)
  })

  it.each([undefined, { disposition: 'not_applied', confirmedInputBytes: 0 }])(
    'keeps the answer frozen if the Provider lost the request after Core reservation (%j)', async controlFailure => {
    const f = await focus(permission())
    f.respond.mockRejectedValueOnce(Object.assign(new Error('Request changed during settlement'), { code: 'UNKNOWN_AGENT_INTERACTION', controlFailure }))
    await click(f.choice('允许本次'))
    await vi.waitFor(() => expect(f.card.querySelector('.mobile-ticket-answer')?.getAttribute('data-phase')).toBe('unknown'))
    expect(f.card.querySelector('.mobile-ticket-answer__choices')).toBeNull()
    expect(f.respond).toHaveBeenCalledOnce()
  })

  it('treats a thrown transport failure as unknown, and an explicit Core rejection as retryable', async () => {
    const lost = await focus(permission())
    lost.respond.mockRejectedValue(new Error('socket closed'))
    await click(lost.choice('允许本次'))
    await vi.waitFor(() => expect(lost.card.querySelector('.mobile-ticket-answer')?.getAttribute('data-phase')).toBe('unknown'))
    expect(lost.respond).toHaveBeenCalledTimes(1)
    for (const view of mounted.splice(0)) { await act(async () => view.root.unmount()); view.element.remove() }
    localStorage.clear(); await getDeviceWorkface().replaceBackup(emptyDeviceWorkface())
    const refused = await focus(permission())
    refused.respond.mockRejectedValueOnce(Object.assign(new Error('The exact original interaction request changed.'), { code: 'UNKNOWN_AGENT_INTERACTION', detail: 'interaction_unclaimed', controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 } }))
    await click(refused.choice('允许本次'))
    await vi.waitFor(() => expect(refused.card.querySelector('.mobile-ticket-answer__issue')?.textContent).toBe('没能答复，可以再试一次'))
    expect(refused.choice('允许本次').disabled).toBe(false)
    await click(refused.choice('拒绝'))
    const inputs = refused.respond.mock.calls.map(([input]) => input)
    expect(inputs).toHaveLength(2)
    expect(inputs[1]!.operationId).not.toBe(inputs[0]!.operationId)
  })

  it.each(['confirmed', 'unknown', 'rejected'] as const)('settles an original %s answer after its ticket unmounts', async outcome => {
    const f = await focus(permission()), pending = deferred<AgentMuxInteractionOperationReceipt>()
    f.respond.mockImplementation(() => pending.promise)
    await click(f.choice('允许本次'))
    const input = f.respond.mock.calls[0]![0], original = [...f.local.responses.values()][0]!
    expect(original.phase).toBe('sending')
    await f.show(false)
    await act(async () => {
      if (outcome === 'rejected') pending.reject(Object.assign(new Error('request closed'), { code: 'UNKNOWN_AGENT_INTERACTION', detail: 'interaction_unclaimed', controlFailure: { disposition: 'not_applied', confirmedInputBytes: 0 } }))
      else pending.resolve(receipt(input, outcome === 'confirmed' ? 'hook-written' : 'unknown'))
    })
    await vi.waitFor(() => expect(original.phase).toBe(outcome))
    await vi.waitFor(() => expect(getDeviceWorkface().snapshot().record.conversation.responses[0]![1].phase).toBe(outcome))
    await f.show(true)
    expect(f.card.querySelector('.mobile-ticket-answer')?.getAttribute('data-phase')).toBe(outcome === 'rejected' ? 'idle' : outcome)
    expect(f.respond).toHaveBeenCalledTimes(1)
  })

  it('uses the explicitly replaced device record without remounting the page or losing its saved draft', async () => {
    const f = await focus(permission()), originalOwner = f.local
    originalOwner.drafts.set('kept-draft', '继续保留的草稿'); await originalOwner.save()
    const before = getDeviceWorkface().recordIdentity()
    await act(async () => { await getDeviceWorkface().replaceUnreadableWithCurrent() })
    expect(getDeviceWorkface().recordIdentity()).not.toBe(before)
    expect(f.local).not.toBe(originalOwner)
    expect(f.local.drafts.get('kept-draft')).toBe('继续保留的草稿')
    f.respond.mockImplementation(async input => receipt(input, 'hook-written'))
    await click(f.choice('允许本次'))
    expect(f.respond).toHaveBeenCalledTimes(1)
    expect(f.card.querySelector('.mobile-ticket-answer')?.getAttribute('data-phase')).toBe('confirmed')
    expect(JSON.parse(originalOwner.exportBackup()).workface.conversation.drafts).toContainEqual(['kept-draft', '继续保留的草稿'])
  })

  it('preserves an unstored draft alongside the imported draft through the actual editor, conflict Copy and device backup', async () => {
    const f = fixture(), copy = vi.fn().mockResolvedValue(true), owner = getDeviceWorkface()
    const view = await mount(<MobileLocalDraftsOwner><MobileConversationSurface client={f.client} agentSessionId="session-original"
      connection={{ state: 'connected', message: '已连接' }} platform={{ ...createBrowserPlatform(), copyText: copy }} /></MobileLocalDraftsOwner>)
    const originalEditor = editor(view.element), before = localStorage.getItem(DEVICE_WORKFACE_KEY)!
    const fault = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw Error('device write unavailable') })
    await paste(view.element, '仅在页面里的草稿')
    expect(originalEditor.textContent).toContain('仅在页面里的草稿')
    expect(localStorage.getItem(DEVICE_WORKFACE_KEY)).toBe(before)
    fault.mockRestore()
    const key = JSON.stringify(['draft', 'session-original'])
    const replacement = emptyDeviceWorkface(); replacement.conversation.drafts = [[key, '导入文件中的草稿']]
    await act(async () => { await owner.replaceBackup(replacement) })
    expect(editor(view.element)).toBe(originalEditor)
    expect(editor(view.element).textContent).toBe('导入文件中的草稿')
    const retained = [...view.element.querySelectorAll('details')].find(value => value.querySelector('summary')?.textContent === '保全的冲突内容')!
    expect(retained).toBeDefined()
    expect(retained.textContent).toContain('仅在页面里的草稿')
    await click(button(retained, '复制这份保全内容'))
    expect(copy).toHaveBeenLastCalledWith('仅在页面里的草稿', expect.any(Function))
    const backup = JSON.parse(owner.exportBackup()).workface
    expect(backup.conversation.drafts).toContainEqual([key, '导入文件中的草稿'])
    expect(backup.conversation.conflicts).toContainEqual({ bucket: 'drafts', key, value: '仅在页面里的草稿' })
    // Recovering the retained text uses the maintained editor; replacement never sends or replays it.
    await paste(view.element, copy.mock.calls.at(-1)![0])
    expect(editor(view.element).textContent).toContain('仅在页面里的草稿')
    expect(editor(view.element).textContent).toContain('导入文件中的草稿')
    expect(f.submit).not.toHaveBeenCalled(); expect(f.respond).not.toHaveBeenCalled()
  })

  it('keeps the original page owner and its backup after another page replaces the device record', async () => {
    const f = await focus(permission()), oldOwner = f.local
    oldOwner.drafts.set('draft-memory', '这页尚未保存的正文')
    // A separate device owner shares only the storage/lock, as another browser page does.
    const otherPage = new DeviceWorkfaceStore(() => localStorage)
    await otherPage.replaceBackup(emptyDeviceWorkface())
    const accepted = getDeviceWorkface().snapshot().record
    await f.show(true)
    expect(f.local).toBe(oldOwner)
    expect(f.local.drafts.get('draft-memory')).toBe('这页尚未保存的正文')
    expect(await oldOwner.save()).toBe(false)
    expect(oldOwner.recordChanged).toBe(true)
    expect(JSON.parse(oldOwner.exportBackup()).workface.conversation.drafts).toContainEqual(['draft-memory', '这页尚未保存的正文'])
    expect(getDeviceWorkface().snapshot().record).toEqual(accepted)
    expect(f.respond).not.toHaveBeenCalled()
  })

  it('keeps a late receipt with its old attempt and does not write it into a replacement record', async () => {
    const f = await focus(permission()), pending = deferred<AgentMuxInteractionOperationReceipt>()
    f.respond.mockImplementation(() => pending.promise)
    await click(f.choice('允许本次'))
    const input = f.respond.mock.calls[0]![0], oldOwner = f.local, original = [...oldOwner.responses.values()][0]!
    await act(async () => { await getDeviceWorkface().replaceBackup(emptyDeviceWorkface()) })
    const accepted = getDeviceWorkface().snapshot().record
    await act(async () => pending.resolve(receipt(input, 'hook-written')))
    expect(original.phase).toBe('confirmed')
    expect(getDeviceWorkface().snapshot().record).toEqual(accepted)
    expect(f.local.responses.size).toBe(0)
    expect(JSON.parse(oldOwner.exportBackup()).workface.conversation.responses[0][1].phase).toBe('confirmed')
    expect(f.respond).toHaveBeenCalledTimes(1)
  })

  it('uses only status events for ticket observations and never listens to terminal output', async () => {
    const f = await focus(permission())
    const onEvent = vi.spyOn(f.client, 'onEvent'), onStatus = vi.spyOn(f.client, 'onStatusEvent')
    await f.show(false); onEvent.mockClear(); onStatus.mockClear()
    await f.show(true)
    expect(onStatus).toHaveBeenCalled()
    // Directory observers use the qualified status channel too; no broad byte subscriber is needed.
    expect(onEvent).not.toHaveBeenCalled()
  })

  it('attributes a Mote ticket answer to the same exact occurrence as opening its conversation', async () => {
    const f = await focus(permission(), true)
    f.respond.mockImplementation(async input => receipt(input, 'hook-written'))
    await click(f.card.querySelector<HTMLButtonElement>('.mobile-needs-you-ticket')!)
    expect(f.open).toHaveBeenCalledWith('waiting', expect.objectContaining({ context: f.context, mote: expect.objectContaining({ spaceId: f.context.spaceId }) }))
    await click(f.choice('允许本次'))
    expect(f.respond.mock.calls[0]![0].moteSource).toEqual(f.context)
  })

  it('keeps a larger request as a summary that opens the conversation', async () => {
    const f = await focus(question(6))
    expect(f.card.querySelector('.mobile-ticket-answer')).toBeNull()
    await click(f.card.querySelector<HTMLButtonElement>('.mobile-needs-you-ticket')!)
    expect(f.open).toHaveBeenCalledWith('waiting', expect.objectContaining({ name: '资料整理' }))
    expect(f.respond).not.toHaveBeenCalled()
  })
})
