// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AttentionRequestPanel } from '../src/renderer/src/components/AttentionRequestPanel'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import type { SessionSnapshot } from '../src/shared/contracts'

// The real Panel and Store consume the shared Card directly; no full Workbench or terminal mock is needed.
vi.hoisted(() => { vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true) })
const initial = useAppStore.getState()
let container: HTMLDivElement, root: Root
let consoleErrors: unknown[][]
function composerSession(): Extract<SessionSnapshot,{kind:'agent'}> {
  return { id:'agent-1',kind:'agent',providerId:'codex',executorId:'codex',hostId:'local',workspacePath:'/',
    promptSubmissionPredecessor:null,agentSessionUpdatedAt:1,label:'Workspace review',createdAt:1,updatedAt:1,latestOutputBytes:0,processState:'running',
    status:{state:'running',source:'run-process',observedAt:1},
    capabilities:{terminal:true,timeline:'complete-events',permission:'observe',providerResume:true,replyCorrelation:'none'},
    control:{kind:'agent',hostId:'local',agentSessionId:'agent-1',run:{runId:'run-agent-1'}} }
}
const pending = () => ({ ...composerSession(),status:{state:'waiting' as const,source:'native-hook' as const,observedAt:2},
  pendingInteraction:{kind:'permission' as const,id:'permission-1',agentSessionId:'agent-1',title:'Allow a change?',
    options:[{id:'once',label:'Allow once',kind:'allow-once' as const}],
    evidence:{source:'native-hook' as const,observedAt:2,run:{runId:'run-agent-1'},hookReceiptId:'receipt-1'}} })
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  container=document.createElement('div');document.body.append(container);root=createRoot(container)
  consoleErrors=[];vi.spyOn(console,'error').mockImplementation((...args)=>{consoleErrors.push(args)})
  const config=await api.config.get()
  config.workspaces=config.workspaces.map((workspace,index)=>({...workspace,path:index===0?'/':'/fixture/workspace-'+index,...(workspace.repoPath?{repoPath:'/fixture/project-'+index}:{})}))
  useAppStore.setState({config,sessions:[composerSession()],error:null,viewModes:{},activeWorkspaceId:config.workspaces[0]!.id})
})
afterEach(async () => { await act(async()=>root.unmount());container.remove();useAppStore.setState(initial,true);vi.restoreAllMocks();expect(consoleErrors).toEqual([]) })
const dom = { get container(){return container},render:async(content:import('react').ReactNode)=>{await act(async()=>root.render(content))},
  click:async(selector:string)=>{const button=container.querySelector<HTMLButtonElement>(selector);expect(button).not.toBeNull();await act(async()=>button!.click())} }

it('shows the original tool request description as plain text with its original command and actions', async () => {
  const session = pending(), toolDescription = 'Check staging <before the switch>', toolInput = JSON.stringify({ command: 'npm run check -- --staging', description: toolDescription })
  const request = { ...session.pendingInteraction, toolName: 'Bash', toolInput, toolDescription, toolInputShape: 'command-and-description' as const }
  useAppStore.setState({ sessions: [{ ...session, pendingInteraction: request }] })
  await dom.render(<AttentionRequestPanel sessionId={session.id} onClose={() => {}} />)
  const displayed = dom.container.querySelector('.agent-interaction__tool-description')
  expect(displayed?.querySelector('.agent-interaction__tool')?.textContent).toBe('Bash · From the tool request')
  expect(displayed?.textContent).toContain(toolDescription)
  expect(displayed?.children).toHaveLength(2)
  expect(dom.container.querySelector('.agent-interaction pre')?.textContent).toBe('npm run check -- --staging')
  expect(dom.container.querySelector<HTMLDetailsElement>('.agent-interaction__parameters')?.open).toBe(false)
  expect(dom.container.querySelector('.agent-interaction__parameters pre')?.textContent).toBe(toolInput)
  expect(dom.container.querySelector<HTMLButtonElement>('.agent-interaction__actions .is-primary')?.disabled).toBe(false)
  for (const originalInput of [
    JSON.stringify({ command: 'npm run check -- --staging', description: toolDescription, cwd: '/original/workdir' }),
    `{"command":"first","command":"second","description":${JSON.stringify(toolDescription)}}`
  ]) {
    await act(async () => { useAppStore.setState({ sessions: [{ ...session, pendingInteraction: { ...request, toolInput: originalInput } }] }) })
    expect(dom.container.querySelector('.agent-interaction pre')?.textContent).toBe(originalInput)
    expect(dom.container.querySelector('.agent-interaction__parameters')).toBeNull()
  }
  await act(async () => { useAppStore.setState({ sessions: [{ ...session, pendingInteraction: { ...session.pendingInteraction, id: 'next-request', toolInput } }] }) })
  expect(dom.container.querySelector('.agent-interaction__tool-description')).toBeNull()
  expect(dom.container.querySelector('.agent-interaction pre')?.textContent).toBe(toolInput)
})

it('the attention view keeps a request from an earlier Run readable but unanswerable, as the Session card does', async () => {
  const session = pending()
  const respond = vi.spyOn(api.sessions, 'respondInteraction')
  const select = vi.spyOn(useAppStore.getState(), 'selectSession')
  // The Session already runs a newer Run; the request's own evidence still names the earlier one.
  useAppStore.setState({ sessions: [{ ...session, control: { ...session.control, run: { runId: 'run-agent-2' } } } as never] })
  await dom.render(<AttentionRequestPanel sessionId="agent-1" onClose={() => {}} />)
  const allow = [...dom.container.querySelectorAll<HTMLButtonElement>('.agent-interaction button')].find(button => button.textContent?.includes('Allow once'))
  expect(allow, dom.container.textContent ?? '').toBeDefined()
  expect(allow!.disabled).toBe(true)
  expect(dom.container.textContent).toContain('Allow a change?')
  await act(async () => allow!.click())
  expect(respond).not.toHaveBeenCalled()
  expect(document.activeElement?.closest('.attention-request-panel__header')).not.toBeNull()
  const open = [...dom.container.querySelectorAll<HTMLButtonElement>('.attention-request-panel__header button')].find(button => button.textContent?.trim() === 'Open Session')!
  await act(async () => open.click())
  expect(select).toHaveBeenCalledExactlyOnceWith(session.id)
  expect(useAppStore.getState().sessions[0]).toMatchObject({ pendingInteraction: session.pendingInteraction })
})

it('opening the attention view puts keyboard focus inside the request, on its safe first action', async () => {
  useAppStore.setState({ sessions: [pending()] })
  await dom.render(<AttentionRequestPanel sessionId="agent-1" onClose={() => {}} />)
  const focused = document.activeElement as HTMLElement | null
  // The request's own row receives focus, not the header's Open Session; its first action is the non-granting Cancel.
  expect(focused?.closest('.agent-interaction'), focused?.outerHTML ?? 'nothing focused').not.toBeNull()
  expect(focused?.textContent?.trim()).toBe('Cancel')
})

it('attention craft keeps current Run input available when auxiliary observation or request Run evidence is unknown', async () => {
  const session = pending()
  const { run: _run, ...evidence } = session.pendingInteraction.evidence
  const request = { ...session.pendingInteraction, evidence }
  useAppStore.setState({ sessions: [{ ...session, pendingInteraction: request,
    timelineObservation: { run: session.control.run, code: 'OBSERVATION_UNAVAILABLE', message: 'Retained history observation is unavailable.' } }] })
  const respond = vi.spyOn(api.sessions, 'respondInteraction').mockImplementation(async (control, value, intent) => ({
    ...intent, agentSessionId: control.agentSessionId, run: control.run, response: value, delivery: 'bytes-accepted', nativeAdoption: 'unknown'
  }))
  await dom.render(<AttentionRequestPanel sessionId={session.id} onClose={() => {}} />)
  const allow = dom.container.querySelector<HTMLButtonElement>('.agent-interaction__actions .is-primary')!
  expect(allow.disabled).toBe(false)
  await act(async () => allow.click())
  expect(respond).toHaveBeenCalledOnce()
  expect(respond.mock.calls[0]![0]).toEqual(session.control)
  expect(respond.mock.calls[0]![1]).toEqual({ kind: 'permission', requestId: request.id, decision: { outcome: 'selected', optionId: 'once' } })
  expect(useAppStore.getState().sessions[0]).toMatchObject({ pendingInteraction: request })
})

it('attention craft starts scoped permission on Cancel rather than the first grant', async () => {
  const session = pending()
  useAppStore.setState({ sessions: [{ ...session, pendingInteraction: { ...session.pendingInteraction,
    options: [...session.pendingInteraction.options, { id: 'always', label: 'Allow for this Session', kind: 'allow-always' }] } }] })
  const respond = vi.spyOn(api.sessions, 'respondInteraction')
  await dom.render(<AttentionRequestPanel sessionId={session.id} onClose={() => {}} />)
  expect(dom.container.querySelector('.agent-interaction__grants')).not.toBeNull()
  expect(document.activeElement).toBe(dom.container.querySelector('.agent-interaction__dismiss'))
  expect(respond).not.toHaveBeenCalled()
})

it('attention craft starts questions on Cancel before an answer can be sent', async () => {
  const session = pending()
  useAppStore.setState({ sessions: [{ ...session, pendingInteraction: { kind: 'question', id: 'question-one', agentSessionId: session.id,
    questions: [{ id: 'choice', prompt: 'Choose the target.', options: [{ id: 'first', label: 'Target one' }, { id: 'second', label: 'Target two' }] }],
    evidence: session.pendingInteraction.evidence } }] })
  const respond = vi.spyOn(api.sessions, 'respondInteraction')
  await dom.render(<AttentionRequestPanel sessionId={session.id} onClose={() => {}} />)
  expect(dom.container.querySelector('.agent-interaction__options')).not.toBeNull()
  expect(document.activeElement).toBe(dom.container.querySelector('.agent-interaction__dismiss'))
  expect(respond).not.toHaveBeenCalled()
})

it('attention craft uses the header when native confirmation prevents card decisions and keeps Open terminal available', async () => {
  const session = { ...pending(), interactionResponseUnavailableReason: 'The original native response is still being checked.' }
  useAppStore.setState({ sessions: [session] })
  const select = vi.spyOn(useAppStore.getState(), 'selectSession')
  await dom.render(<AttentionRequestPanel sessionId={session.id} onClose={() => {}} />)
  expect(document.activeElement?.closest('.attention-request-panel__header')).not.toBeNull()
  await dom.click('.agent-interaction__native-terminal')
  expect(useAppStore.getState().viewModes[session.id]).toBe('terminal')
  expect(select).toHaveBeenCalledExactlyOnceWith(session.id)
  expect(useAppStore.getState().sessions[0]).toMatchObject({ pendingInteraction: session.pendingInteraction })
  // The panel lands on the same live terminal as the Session's own card, not only its view mode.
  const landed = useAppStore.getState().workbenchSpaceSelection?.regionId
  expect(landed).toBeTruthy()
  expect(useAppStore.getState().regionCaretFocus).toMatchObject({ regionId: landed, target: 'terminal', reveal: 'latest' })
})

it('attention craft Open terminal on a Session that is not running opens its view without a caret nothing can take', async () => {
  // Same gate as the Session's own card: a Run that is not running shows its restore surface, not a terminal.
  const session = { ...pending(), processState: 'exited' as const, interactionResponseUnavailableReason: 'The original native response is still being checked.' }
  useAppStore.setState({ sessions: [session], regionCaretFocus: null })
  const select = vi.spyOn(useAppStore.getState(), 'selectSession')
  await dom.render(<AttentionRequestPanel sessionId={session.id} onClose={() => {}} />)
  await dom.click('.agent-interaction__native-terminal')
  expect(select).toHaveBeenCalledExactlyOnceWith(session.id)
  expect(useAppStore.getState().viewModes[session.id]).toBe('terminal')
  expect(useAppStore.getState().regionCaretFocus).toBeNull()
  expect(useAppStore.getState().sessions[0]).toMatchObject({ pendingInteraction: session.pendingInteraction })
})

it('attention craft preserves existing panel focus when a replacement request arrives', async () => {
  useAppStore.setState({ sessions: [pending()] })
  await dom.render(<AttentionRequestPanel sessionId="agent-1" onClose={() => {}} />)
  const header = dom.container.querySelector<HTMLButtonElement>('.attention-request-panel__header button')!
  header.focus()
  const next = pending(); next.pendingInteraction.id = 'next-question'
  await act(async () => useAppStore.setState({ sessions: [next] }))
  expect(document.activeElement).toBe(header)
  expect(dom.container.querySelector('[data-request-id="next-question"]')).not.toBeNull()
})

const toggleReview = '.attention-request-panel__actions button[aria-expanded]'
const context = '.attention-request-panel__context'

it('Review later keeps the original unsent form mounted, without replying or carrying over to a different target', async () => {
  const session = pending()
  const request = { kind: 'question' as const, id: 'single', agentSessionId: session.id, evidence: session.pendingInteraction.evidence,
    questions: [{ id: 'notes', prompt: 'Any release notes?', acceptsText: true as const, options: [] }] }
  const current = { ...session, pendingInteraction: request }
  const respond = vi.spyOn(api.sessions, 'respondInteraction')
  const inspect = vi.spyOn(api.sessions, 'inspectInteraction')
  const write = vi.spyOn(api.ui, 'editAttentionQuestionDraft')
  useAppStore.setState({ sessions: [current] })
  await dom.render(<AttentionRequestPanel sessionId={session.id} onClose={() => {}} />)
  const field = () => container.querySelector<HTMLTextAreaElement>('.agent-interaction textarea')!
  const input = field()
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, 'Keep me')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  expect(container.querySelector(context)).toBeNull()
  await dom.click(toggleReview)
  expect(container.querySelector(toggleReview)?.textContent).toBe('Resume review')
  expect(container.querySelector('.attention-request-panel__later')?.textContent).toBe('Any release notes?')
  expect(input.closest('[hidden]')?.id).toBe(container.querySelector(toggleReview)?.getAttribute('aria-controls'))
  await act(async () => useAppStore.setState({ sessions: [structuredClone(current)] }))
  expect(container.querySelector(toggleReview)?.getAttribute('aria-expanded')).toBe('false')
  await dom.click(toggleReview)
  expect(field()).toBe(input)
  expect(field().value).toBe('Keep me')
  expect(field().closest('[hidden]')).toBeNull()
  await dom.click(toggleReview)
  const next = { ...current, pendingInteraction: { ...request, id: 'same-copy-new-id' } }
  await act(async () => useAppStore.setState({ sessions: [next] }))
  expect(container.querySelector(toggleReview)?.getAttribute('aria-expanded')).toBe('true')
  expect(field().value).toBe('')
  await dom.click(toggleReview)
  await act(async () => useAppStore.setState({ sessions: [{ ...next, control: { ...session.control, run: { runId: 'other' } } }] }))
  expect(container.querySelector(toggleReview)?.getAttribute('aria-expanded')).toBe('true')
  expect(field().closest('fieldset')?.disabled).toBe(true)
  await dom.click(toggleReview)
  await act(async () => useAppStore.setState({ sessions: [composerSession()] }))
  expect(container.querySelector(toggleReview)).toBeNull()
  expect(container.querySelector('.attention-request-panel__later')).toBeNull()
  expect(respond).not.toHaveBeenCalled()
  expect(inspect).not.toHaveBeenCalled()
  expect(write).not.toHaveBeenCalled()
})

it('shows only a matching original hook receipt and distinguishes saved, uncertain and returned decisions', async () => {
  const session = pending()
  const request = session.pendingInteraction
  const response = { delivery: 'saved' as const, operationId: 'operation-original', responseDigest: 'digest',
    value: { kind: 'permission' as const, requestId: request.id, decision: { outcome: 'selected' as const, optionId: 'once' } } }
  const original = { ...request, permissionHook: { receiptId: request.evidence.hookReceiptId, response } }
  const current = { ...session, pendingInteraction: original, interactionResponseUnavailableReason: 'Check the original terminal.' }
  const respond = vi.spyOn(api.sessions, 'respondInteraction')
  const inspect = vi.spyOn(api.sessions, 'inspectInteraction')
  useAppStore.setState({ sessions: [current] })
  await dom.render(<AttentionRequestPanel sessionId={session.id} onClose={() => {}} />)
  const detail = () => container.querySelector<HTMLDetailsElement>(context)
  expect(detail()?.open).toBe(false)
  expect(detail()?.querySelector('summary')?.textContent).toBe('Hook response · Allow once · Saved · delivery unconfirmed')
  for (const id of ['receipt-1', request.id, session.id, session.control.run.runId, response.operationId]) {
    expect(detail()?.querySelector('dl')?.textContent).toContain(id)
  }
  for (const [delivery, status] of [['unknown', 'Delivery unknown'], ['connection-written', 'Returned to hook · adoption unknown']] as const) {
    await act(async () => useAppStore.setState({ sessions: [{ ...current, pendingInteraction: { ...original, permissionHook: {
      ...original.permissionHook, response: { ...response, delivery }
    } } }] }))
    expect(detail()?.querySelector('summary')?.textContent).toContain(status)
  }
  for (const changed of [
    { ...original, id: 'other-request' },
    { ...original, agentSessionId: 'other-session' },
    { ...original, evidence: { ...request.evidence, run: { runId: 'old-run' } } },
    { ...original, evidence: { ...request.evidence, hookReceiptId: 'other-hook' } },
    { ...original, options: [{ ...request.options[0]!, id: 'different' }] },
    request
  ]) {
    await act(async () => useAppStore.setState({ sessions: [{ ...current, pendingInteraction: changed }] }))
    expect(detail()).toBeNull()
    expect(container.textContent).toContain(request.title)
    expect(container.textContent).not.toContain(response.operationId)
  }
  expect(respond).not.toHaveBeenCalled()
  expect(inspect).not.toHaveBeenCalled()
})

it('keeps a delayed save failure actionable while folded without disclosing or sending the answers', async () => {
  const session = pending()
  const request = { kind: 'question' as const, id: 'folded-save', agentSessionId: session.id, evidence: session.pendingInteraction.evidence,
    questions: ['first', 'second'].map(id => ({ id, prompt: id, acceptsText: true as const, options: [] })) }
  const current = { ...session, pendingInteraction: request }
  const answer = { questionId: 'first', text: 'Private notes' }
  const read = vi.spyOn(api.ui, 'readAttentionQuestionDraft').mockResolvedValue({ answers: [], changedVersion: false })
  const write = vi.spyOn(api.ui, 'editAttentionQuestionDraft').mockRejectedValueOnce(new Error('disk unavailable')).mockResolvedValue([answer])
  const respond = vi.spyOn(api.sessions, 'respondInteraction')
  useAppStore.setState({ sessions: [current] })
  await dom.render(<AttentionRequestPanel sessionId={session.id} onClose={() => {}} />)
  const input = container.querySelector('textarea')!
  const toggle = container.querySelector<HTMLButtonElement>(toggleReview)!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, answer.text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    toggle.focus()
    toggle.click()
  })
  expect(write).not.toHaveBeenCalled()
  await act(async () => { await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1)) })
  const retry = () => Array.from(container.querySelectorAll('button')).find(button => button.textContent === 'Retry draft')
  const button = retry()!
  expect(button.closest('[hidden]')).toBeNull()
  expect(button.parentElement?.textContent).toContain('Couldn’t save')
  expect(button.parentElement?.textContent).not.toContain(answer.text)
  expect(document.activeElement).toBe(toggle)
  expect(input.closest('[hidden]')).not.toBeNull()
  await act(async () => { button.focus(); button.click() })
  expect(retry()).toBeUndefined()
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  expect(document.activeElement).toBe(toggle)
  expect(write).toHaveBeenCalledTimes(2)
  expect(write.mock.calls[1]).toEqual(write.mock.calls[0])
  expect(read).toHaveBeenCalledTimes(1)
  expect(respond).not.toHaveBeenCalled()
  await dom.click(toggleReview)
  expect(container.querySelector('textarea')?.value).toBe(answer.text)
})

it.each([0, 128])('restores only this local draft once with %i unrelated sessions and no history reads or metadata writes', async count => {
  const session = pending()
  const subject = { ...session, pendingInteraction: { kind: 'question' as const, id: 'multi', agentSessionId: session.id,
    questions: ['first', 'second'].map(id => ({ id, prompt: id, acceptsText: true as const, options: [] })),
    evidence: session.pendingInteraction.evidence } }
  const read = vi.spyOn(api.ui, 'readAttentionQuestionDraft').mockResolvedValue({ answers: [{ questionId: 'first', text: 'Private draft' }], changedVersion: false })
  const edit = vi.spyOn(api.ui, 'editAttentionQuestionDraft')
  const page = vi.spyOn(api.sessions, 'historyPage')
  const timeline = vi.spyOn(api.sessions, 'timeline')
  const inspect = vi.spyOn(api.sessions, 'inspectInteraction')
  const respond = vi.spyOn(api.sessions, 'respondInteraction')
  const unrelated = Array.from({ length: count }, (_, index) => ({ ...composerSession(), id: 'unrelated-' + index }))
  useAppStore.setState({ sessions: [subject, ...unrelated] })
  await dom.render(<AttentionRequestPanel sessionId={session.id} onClose={() => {}} />)
  const source = container.querySelector(context)
  expect(source?.querySelector('summary')?.textContent).toBe('Draft restored from this device')
  expect(source?.textContent).not.toContain('Private draft')
  expect(source?.textContent).not.toContain('Operation')
  expect(source?.textContent).toContain('multi')
  const field = container.querySelector<HTMLTextAreaElement>('textarea')!
  expect(field.value).toBe('Private draft')
  await dom.click(toggleReview)
  await act(async () => useAppStore.setState({ sessions: [subject, ...unrelated.map(item => ({ ...item, updatedAt: 8 }))] }))
  await dom.click(toggleReview)
  expect(container.querySelector('textarea')).toBe(field)
  expect(container.querySelector(context)).toBe(source)
  expect(read).toHaveBeenCalledExactlyOnceWith({ hostId: subject.hostId, agentSessionId: subject.id, runId: subject.control.run.runId, request: subject.pendingInteraction })
  for (const call of [edit, page, timeline, inspect, respond]) expect(call).not.toHaveBeenCalled()
})

it('reopens a folded request when its Session reports an error with a healthy Run', async () => {
  const session = pending()
  const respond = vi.spyOn(api.sessions, 'respondInteraction')
  useAppStore.setState({ sessions: [session] })
  await dom.render(<AttentionRequestPanel sessionId={session.id} onClose={() => {}} />)
  await dom.click(toggleReview)
  const button = container.querySelector<HTMLButtonElement>('.agent-interaction__actions .is-primary')!
  expect(button.closest('[hidden]')).not.toBeNull()
  await act(async () => useAppStore.setState({ sessions: [{ ...session, status: { ...session.status, state: 'error' } }] }))
  expect(container.querySelector(toggleReview)).toBeNull()
  expect(container.querySelector('.agent-interaction__actions .is-primary')).toBe(button)
  expect(button.closest('[hidden]')).toBeNull()
  expect(button.disabled).toBe(false)
  await act(async () => useAppStore.setState({ sessions: [session] }))
  expect(container.querySelector(toggleReview)?.getAttribute('aria-expanded')).toBe('true')
  expect(respond).not.toHaveBeenCalled()
})
