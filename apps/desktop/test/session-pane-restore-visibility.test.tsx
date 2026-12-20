const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
// @vitest-environment happy-dom
import { act, type ComponentProps, type ReactNode } from 'react'
import { type Root } from 'react-dom/client'
import { createClientUiRoot as createRoot } from './helpers/client-ui-render'
import { beforeEach, afterEach, describe, it, expect, vi, type MockInstance } from 'vitest'
import type { AgentSessionHistoryPage, AgentTimelineSnapshot } from '@agentmux/core'
import type { SessionSnapshot, AppConfig } from '../src/shared/contracts'
import { projectDesktopRuntimeEvent } from '../src/main/session-continuity-display'
import { useAppStore } from '../src/renderer/src/store'
import { api } from '../src/renderer/src/lib/api'
import { conversationPagePortFixture } from './helpers/conversation-page-port-fixture'
import { TerminalServiceNotices } from '../src/renderer/src/components/TerminalServiceNotices'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs'

// Keep the real terminal notice owner. The history-body case also mounts the actual
// ActivityView and original Core reader. Other cases inspect SessionPane's boundaries.
type ActivityBoundary = ComponentProps<typeof import('../src/renderer/src/components/ActivityView').ActivityView>
const captured = vi.hoisted(() => ({ activities: [] as ActivityBoundary[], terminalSessions: [] as SessionSnapshot[] }))
let reading: Awaited<ReturnType<typeof conversationPagePortFixture>> | undefined
vi.mock('../src/renderer/src/components/ActivityView', async importOriginal => {
  const { ActivityView } = await importOriginal<typeof import('../src/renderer/src/components/ActivityView')>()
  return { ActivityView: (props: ActivityBoundary) => {
    captured.activities.push(props)
    return reading ? <ActivityView {...props} /> : <div data-leaf="activity">{props.readingNotice}{props.readingAction}</div>
  } }
})
vi.mock('../src/renderer/src/components/TerminalView', () => ({
  TerminalView: ({ session, visible, readOnly, resumeFeedback }: { session: SessionSnapshot; visible: boolean; readOnly: boolean; resumeFeedback?: ComponentProps<typeof TerminalServiceNotices>['resumeFeedback'] }) => {
    captured.terminalSessions.push(session)
    return <div data-leaf="terminal" data-readonly={readOnly}><TerminalServiceNotices scope={session.id} visible={visible}
      {...(resumeFeedback ? { resumeFeedback } : {})} reveal={null} replayGeometry={null} viewportSync={null} continuation={null} /></div>
  }
}))

vi.mock('../src/renderer/src/components/AgentSessionComposer', () => ({ AgentSessionComposer: ({sessionId,disabled=false}: {sessionId:string;disabled?:boolean}) => <div data-leaf="composer" data-session={sessionId} data-disabled={String(disabled)} /> }))
vi.mock('../src/renderer/src/components/AgentRegionHeader', () => ({ AgentRegionHeader: ({sessionId,onHistory}: {sessionId:string;onHistory?:()=>void}) => <header data-leaf="header" data-session={sessionId}>{onHistory ? <button type="button" onClick={onHistory}>History</button> : null}</header> }))
vi.mock('../src/renderer/src/components/SessionConnectingSurface', () => ({ SessionConnectingSurface: () => <div data-leaf="connecting" /> }))
vi.mock('../src/renderer/src/components/SessionResultReview', () => ({ SessionResultReview: () => null }))
vi.mock('@agentmux/client-ui/components/AgentInteractionCard', () => ({ AgentInteractionCard: () => <div data-leaf="interaction" /> }))
vi.mock('../src/renderer/src/components/OpenDestinationBar', () => ({ OpenDestinationPopover: () => null }))
import { SessionPane } from '../src/renderer/src/components/SessionPane'

const BODY='Original retained conversation body'
const config: AppConfig={version:9,hosts:[{id:'local',kind:'local',label:'Private typed host'}],executors:{codex:{label:'Private typed Codex',providerId:'codex',command:'codex',args:[],env:{},injectAgentMuxGuide:true}},workspaces:[{id:'ws',name:'Private typed project',hostId:'local',path:_hygiene_fixturePath("fixture"),kind:'folder'}],appearance:{terminalTheme:'graphite'},browser:{toolbar:{selectElement:true,screenshot:true,devTools:true,viewport:true,saveBookmark:true,more:true}}}
function agent(id:string,runId=`run-${id}`): Extract<SessionSnapshot,{kind:'agent'}>{return {id,kind:'agent',hostId:'local',workspacePath:_hygiene_fixturePath("fixture"),label:id,providerId:'codex',executorId:'codex',agentSessionUpdatedAt:_historyFixtureEpoch(0, 0, 1),promptSubmissionPredecessor:null,createdAt:_historyFixtureEpoch(0, 0, 1),updatedAt:_historyFixtureEpoch(0, 0, 1),processState:'running',status:{state:'running',source:'run-process',observedAt:_historyFixtureEpoch(0, 0, 1)},latestOutputBytes:0,capabilities:{terminal:true,timeline:'complete-events',permission:'observe',providerResume:true,replyCorrelation:'none'},control:{kind:'agent',hostId:'local',agentSessionId:id,run:{runId}}}}
function page(id:string): AgentSessionHistoryPage{return {agentSessionId:id,source:{providerId:'codex',nativeSessionId:`native-${id}`},items:[{id:'record-1',kind:'user-message',startedAt:_historyFixtureEpoch(0, 0, 100),contentParts:[{kind:'text',text:BODY}]},{id:'record-2',kind:'user-message',contentParts:[{kind:'text',text:BODY}]}],nextCursor:null}}
function timeline(id:string): AgentTimelineSnapshot{return {agentSessionId:id,revision:1,items:[{id:`submission-${id}`,agentSessionId:id,kind:'user_message',status:'complete',source:'user',createdAt:_historyFixtureEpoch(0, 0, 100),updatedAt:_historyFixtureEpoch(0, 0, 100),title:'Recorded prompt',content:BODY,authorAgentSessionId:'known-sender'}]}}
function pane(id:string,{visible=true,readOnly=false,surfaceKind='agent'}:{visible?:boolean;readOnly?:boolean;surfaceKind?:'agent'|'terminal'}={}) {return <SessionPane sessionId={id} surfaceKind={surfaceKind} interactiveResize={false} visible={visible} readOnly={readOnly} linkOrigin={{workspaceId:'ws',tabGroupId:'group',tabId:'tab',regionId:'region'}} />}
const initial=useAppStore.getState();let container:HTMLDivElement;let root:Root;let read:MockInstance<typeof api.sessions.historyPage>
async function flush(){await act(async()=>{for(let n=0;n<10;n++)await Promise.resolve()})}
async function render(node:ReactNode){await act(async()=>root.render(node));await flush()}
function seed(session:SessionSnapshot,mode:'activity'|'terminal'='activity'){useAppStore.setState({config,tabs:{tab:createWorkbenchTab('tab',{regionId:'region',workspaceId:'ws',kind:'agent',phase:'attached',sessionId:session.id})},sessions:[session],pendingAgentLaunches:{},recoveryCandidates:[],runtimeOwnershipWarnings:[],viewModes:{[session.id]:mode},timelines:{[session.id]:timeline(session.id)},agentNames:{},agentComposerDrafts:{[session.id]:'UNSENT_REAL_STORE_DRAFT'},agentSteerQueues:{}})}
function currentActivity(){expect(captured.activities.length).toBeGreaterThan(0);const props=captured.activities.at(-1);expect(props).toBeDefined();return props!}
beforeEach(()=>{vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);localStorage.clear();container=document.createElement('div');document.body.append(container);root=createRoot(container);captured.activities=[];captured.terminalSessions=[];read=vi.spyOn(api.sessions,'historyPage').mockImplementation(async control=>page(control.agentSessionId));seed(agent('a'))})
afterEach(async () => {
  try { await act(async () => root.unmount()) }
  finally {
    try { await reading?.close() }
    finally {
      reading = undefined
      container.remove(); useAppStore.setState(initial, true); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear()
    }
  }
})
function guardSessionControl() {
  const effects = (['recover', 'write', 'submitPrompt', 'launchAgent', 'stop'] as const).map(name =>
    vi.spyOn(api.sessions, name).mockImplementation(() => { throw new Error('Unexpected Session control: ' + name) }))
  return () => { for (const effect of effects) expect(effect).not.toHaveBeenCalled() }
}

import { DEFAULT_AGENT_CONTINUITY_POLICY } from '@agentmux/core'
import { fixtureEpoch as _historyFixtureEpoch } from '../../../test/fixture-values.mjs'
import { pendingResumeCause } from '../../../packages/core/test/helpers/resume-cause-fixture'

function retained(kind:'pending'|'starting'='pending',reason='active-manual'):Extract<SessionSnapshot,{kind:'agent'}>{const original=agent('a');return {...original,processState:'interrupted',status:{state:'exited',source:'run-process',observedAt:_historyFixtureEpoch(0, 0, 2)},continuity:{operationId:'original-restore',agentSessionId:'a',trigger:'startup',policy:{...DEFAULT_AGENT_CONTINUITY_POLICY},previousRun:original.control.run,admittedAt:_historyFixtureEpoch(0, 0, 2),observedAt:_historyFixtureEpoch(0, 0, 2),rechecks:0,kind,reason,evidence:{kind:'run-ended',state:'interrupted',observedAt:_historyFixtureEpoch(0, 0, 2)}}}}
async function history(){const button=[...container.querySelectorAll<HTMLButtonElement>('button')].find(button=>button.textContent==='History');expect(button).toBeDefined();await act(async()=>button!.click());await flush()}
function stage(){const node=container.querySelector('[data-loading-scope="region"]');expect(node).not.toBeNull();return node!}
function notice(){const node=container.querySelector('.activity-feed__read-notice');expect(node).not.toBeNull();return node!}
function unchanged(session:SessionSnapshot){expect(useAppStore.getState().sessions).toEqual([session]);expect(useAppStore.getState().agentComposerDrafts.a).toBe('UNSENT_REAL_STORE_DRAFT')}

describe('actual SessionPane restoration presentation',()=>{
  const terminal = (id: string, processState: SessionSnapshot['processState']): SessionSnapshot => {
    const { hostId, workspacePath, createdAt, status, control: { run } } = agent(id)
    return { id, kind: 'terminal', hostId, workspacePath, label: id, createdAt, updatedAt: createdAt,
      processState, status: { ...status, state: processState === 'running' ? 'running' : 'exited' },
      latestOutputBytes: 4096, providerId: null, control: { kind: 'terminal', hostId, run, runId: run.runId } }
  }

 it.each(['exited', 'interrupted'] as const)('checks the original unobserved %s Terminal before offering restart', async processState => {
  const confirmed = { ...terminal('t', processState), ...(processState === 'interrupted' ? { interruptionReason: 'daemon_restart' } : {}) }
  const original = { ...confirmed, runUnobserved: true as const }
  useAppStore.setState({ sessions: [original] })
  const noControl = guardSessionControl()
  const recover = vi.spyOn(useAppStore.getState(), 'recoverSession').mockResolvedValue(undefined)
  const refresh = vi.spyOn(useAppStore.getState(), 'refreshSession').mockResolvedValue(undefined)
  await render(pane('t', { surfaceKind: 'terminal' }))
  expect(recover).not.toHaveBeenCalled()
  const banner = container.querySelector('.terminal-recovery')!
  expect(banner.querySelector('strong')?.textContent).toBe('Terminal state unconfirmed')
  expect(banner.textContent).not.toMatch(/process exited|Restart terminal/)
  const check = banner.querySelector('button')!
  expect(check.textContent).toContain('Check again')
  await act(async () => check.click())
  expect(refresh).toHaveBeenCalledExactlyOnceWith(original.id)
  expect(captured.terminalSessions.at(-1)?.control).toEqual(original.control)
  expect(recover).not.toHaveBeenCalled()
  await act(async () => useAppStore.setState({ sessions: [confirmed] }))
  await flush()
  if (processState === 'interrupted') {
    expect(recover).toHaveBeenCalledExactlyOnceWith(original.id, undefined, { trigger: 'startup', inspectTerminal: false })
  } else {
    expect(recover).not.toHaveBeenCalled()
    expect(container.querySelector('.terminal-recovery button')?.textContent).toContain('Restart terminal')
  }
  noControl()
 })

 it('directs a read-only pending recovery to its Project without advertising a missing action', async () => {
  const original = retained('pending', 'operation-unconfirmed')
  seed(original)
  const noControl = guardSessionControl()
  await render(pane('a', { readOnly: true }))
  expect(stage().textContent).toContain('Recovery is not confirmed')
  expect(stage().textContent).toContain('Open this Session in its Project')
  expect(stage().textContent).not.toContain('Choose Continue original')
  expect(stage().querySelector('.session-recovery-actions button')).toBeNull()
  noControl()
  unchanged(original)
 })

 it('mounts ended terminal history on first display and retains the opened reader', async () => {
  const ended = Array.from({ length: 24 }, (_, n) => terminal(`retained-terminal-${n}`, 'exited'))
  const running = terminal('running-terminal', 'running')
  const unobserved = { ...terminal('unobserved-terminal', 'interrupted'), runUnobserved: true as const }
  const sessions = [...ended, running, unobserved]
  useAppStore.setState({ sessions })
  const display = (visibleId?: string) => render(<>{sessions.map(session => <div key={session.id} data-terminal={session.id}>
    <SessionPane sessionId={session.id} surfaceKind="terminal" interactiveResize={false} visible={session.id === visibleId}
      linkOrigin={{ workspaceId: 'ws', tabId: session.id, regionId: session.id }} />
  </div>)}</>)
  const leaf = (id: string) => container.querySelector(`[data-terminal="${id}"] [data-leaf="terminal"]`)

  await display()
  expect(container.querySelectorAll('[data-leaf="terminal"]')).toHaveLength(2)
  expect(leaf(running.id)).not.toBeNull()
  expect(leaf(unobserved.id)).not.toBeNull()

  const original = ended[0]!
  await display(original.id)
  const reader = leaf(original.id)!
  expect(reader).not.toBeNull()
  expect(captured.terminalSessions.find(session => session.id === original.id)?.control).toEqual(original.control)
  expect(container.querySelectorAll('[data-leaf="terminal"]')).toHaveLength(3)
  const selection = document.createElement('textarea')
  selection.value = 'Original terminal output'
  reader.append(selection)
  selection.setSelectionRange(9, 17)
  await display(running.id)
  await display(original.id)
  expect(leaf(original.id)).toBe(reader)
  expect(selection.isConnected).toBe(true)
  expect([selection.selectionStart, selection.selectionEnd]).toEqual([9, 17])
  expect(useAppStore.getState().sessions).toBe(sessions)
 })

 it('shows the exact private durable Core/public resume cause in the actual original workface', async () => {
  const f = await pendingResumeCause(), sid = f.decoded.session.agentSessionId
  const original = { ...agent(sid, f.decoded.session.run.runId), processState: 'interrupted' as const }
  seed(original)
  useAppStore.getState().applyEvent({ type: 'core', hostId: 'local', event: projectDesktopRuntimeEvent({ type: 'agent-session', session: f.decoded.session }) })
  const recover = vi.spyOn(useAppStore.getState(), 'recoverSession').mockResolvedValue(undefined)
  await render(pane(sid))
  expect(container.textContent).toContain('Recovery is not confirmed')
  expect(container.textContent).toContain('AGENT_RESUME_ORIGINAL_RUN_UNCONFIRMED')
  expect(container.textContent).toContain(f.saved.continuity!.error!)
  expect(useAppStore.getState().agentComposerDrafts[sid]).toBe('UNSENT_REAL_STORE_DRAFT')
  expect(useAppStore.getState().sessions[0]!.control.run).toEqual(f.previous.run)
  expect([...container.querySelectorAll('button')].some(button => button.textContent?.includes('Continue original'))).toBe(true)
  expect(recover).not.toHaveBeenCalled()
  expect(f.reader.start).not.toHaveBeenCalled(); expect(f.reader.inputCount()).toBe(0)
 })
 it('keeps the same confirmed running Run usable while retaining its older pending cause for diagnostics', async () => {
  const original = retained('pending', 'operation-unconfirmed')
  original.continuity!.error = 'Original recovery observation was unconfirmed.'
  seed(original); await render(pane('a'))
  expect(container.textContent).toContain(original.continuity!.error)
  // Typed Core/Runtime process projection; no PID, text or timeout qualification.
  const running = { ...original, processState: 'running' as const, status: agent('a').status }
  await act(async () => useAppStore.setState({ sessions: [running] })); await flush()
  expect(container.querySelector('[data-loading-scope="region"]')).toBeNull()
  expect(container.querySelector('.activity-feed__read-notice')).toBeNull()
  expect(container.textContent).not.toContain('Original recovery observation was unconfirmed.')
  expect(container.querySelector('[data-leaf="composer"]')?.getAttribute('data-disabled')).toBe('false')
  expect(useAppStore.getState().sessions[0]).toEqual(running)
  expect(useAppStore.getState().agentComposerDrafts.a).toBe('UNSENT_REAL_STORE_DRAFT')
  await act(async () => useAppStore.getState().setViewMode('a', 'terminal')); await flush()
  expect(container.querySelector('[data-leaf="terminal"]')).not.toBeNull()
  expect(captured.terminalSessions.at(-1)?.control).toEqual(original.control)
 })
 it('keeps a legacy original error without inventing a code and does not attribute it to a different Session or Run', async () => {
  const original = retained('pending', 'operation-unconfirmed')
  original.continuity!.error = 'Original owner remains unconfirmed.'
  seed(original); await render(pane('a'))
  expect(container.textContent).toContain(original.continuity!.error)
  expect(container.textContent).not.toContain('AGENT_RESUME_')
  for (const operation of [{ ...original.continuity!, agentSessionId: 'another-session' },
    { ...original.continuity!, previousRun: { runId: 'another-run' } }]) {
    await act(async () => useAppStore.setState({ sessions: [{ ...original, continuity: operation }] })); await flush()
    expect(container.textContent).not.toContain('Original owner remains unconfirmed.')
    expect(useAppStore.getState().agentComposerDrafts.a).toBe('UNSENT_REAL_STORE_DRAFT')
  }
  const live = { ...agent('a', 'healthy-new-run'), continuity: original.continuity }
  await act(async () => useAppStore.setState({ sessions: [live] })); await flush()
  expect(container.querySelector('[data-loading-scope="region"]')).toBeNull()
  expect(container.textContent).not.toContain('Original owner remains unconfirmed.')
  expect(container.querySelector('[data-leaf="composer"]')).not.toBeNull()
  expect(useAppStore.getState().agentComposerDrafts.a).toBe('UNSENT_REAL_STORE_DRAFT')
 })

 it('keeps unknown frontend observation off the connected terminal and rechecks the same Session without Resume or input',async()=>{
  const original=agent('a');original.terminalFrontend={run:original.control.run,frontendId:'original-frontend',state:'unknown',backendState:'unknown',source:'managed-process',observedAt:_historyFixtureEpoch(0, 0, 100),message:'Original frontend control observation unavailable'}
  seed(original,'terminal')
  const recover=vi.spyOn(useAppStore.getState(),'recoverSession').mockResolvedValue(undefined)
  const noControl = guardSessionControl()
  const read=vi.spyOn(api.sessions,'refresh').mockResolvedValue(original)
  await render(pane('a'))
  const terminal=container.querySelector('[data-leaf="terminal"]')!;expect(terminal).not.toBeNull()
  // Controlled terminal leaf: prove SessionPane does not replace its mounted reader.
  // Actual xterm bytes and geometry are qualified by the private product fixture.
  const reader=document.createElement('textarea');reader.value='Original terminal reading selection';terminal.append(reader);reader.focus();reader.setSelectionRange(9,17)
  expect(container.querySelector('.terminal-recovery')).toBeNull()
  expect(terminal.getAttribute('data-readonly')).toBe('false')
  expect(terminal.querySelector('.service-disclosure__trigger')?.textContent).toContain('Terminal connection unconfirmed')
  expect(terminal.querySelector('.service-disclosure__details')?.textContent).toContain('Original frontend control observation unavailable')
  expect([...container.querySelectorAll('button')].some(button=>button.textContent?.trim()==='Resume')).toBe(false)
  const refresh=()=>[...container.querySelectorAll<HTMLButtonElement>('button')].find(button=>button.textContent?.includes('Refresh observation'))!
  expect(refresh()).toBeDefined();await act(async()=>refresh().click());await flush()
  expect(read).toHaveBeenCalledExactlyOnceWith(original.control);expect(recover).not.toHaveBeenCalled()
  expect(container.querySelector('.service-disclosure')).not.toBeNull();expect(container.querySelector('.terminal-recovery')).toBeNull()
  read.mockRejectedValueOnce(new Error('Original Host recheck unavailable'))
  await act(async()=>refresh().click());await flush()
  expect(container.querySelector('.service-disclosure')?.textContent).toContain('Original Host recheck unavailable')
  expect(container.querySelector('.terminal-recovery')).toBeNull();expect(recover).not.toHaveBeenCalled()
  const attached={...original,terminalFrontend:{...original.terminalFrontend!,state:'attached' as const,backendState:'running' as const,observedAt:_historyFixtureEpoch(0, 0, 200)}}
  read.mockResolvedValue(attached);await act(async()=>refresh().click());await flush()
  expect(read).toHaveBeenCalledTimes(3);expect(recover).not.toHaveBeenCalled();expect(container.querySelector('.service-disclosure')).toBeNull()
  expect(container.querySelector('[data-leaf="terminal"]')).toBe(terminal);expect(reader.isConnected).toBe(true)
  noControl()
  expect(reader.value).toBe('Original terminal reading selection');expect([reader.selectionStart,reader.selectionEnd]).toEqual([9,17])
  expect(useAppStore.getState().sessions[0]?.control).toEqual(original.control);expect(useAppStore.getState().agentComposerDrafts.a).toBe('UNSENT_REAL_STORE_DRAFT')
 })
 it('keeps confirmed detached Resume separate from unknown and ignores a frontend observation for another Run',async()=>{
  const original=agent('a');original.terminalFrontend={run:original.control.run,frontendId:'original-frontend',state:'detached',backendState:'running',source:'managed-process',observedAt:_historyFixtureEpoch(0, 0, 100)}
  seed(original,'terminal');const recover=vi.spyOn(useAppStore.getState(),'recoverSession').mockResolvedValue(undefined);const refresh=vi.spyOn(api.sessions,'refresh')
  await render(pane('a'));const terminal=container.querySelector('[data-leaf="terminal"]')!
  expect(container.querySelector('.terminal-recovery')?.textContent).toContain('Terminal disconnected')
  const resume=[...container.querySelectorAll<HTMLButtonElement>('button')].find(button=>button.textContent?.trim()==='Resume')!;expect(resume).toBeDefined()
  await act(async()=>resume.click());expect(recover).toHaveBeenCalledWith(original.id,expect.any(String));expect(refresh).not.toHaveBeenCalled()
  const wrongRun={...original,terminalFrontend:{...original.terminalFrontend!,state:'unknown' as const,run:{runId:'previous-run'}}}
  await act(async()=>useAppStore.setState({sessions:[wrongRun]}));await flush()
  expect(container.querySelector('.terminal-recovery')).toBeNull();expect(container.querySelector('.service-disclosure')).toBeNull()
  expect(container.querySelector('[data-leaf="terminal"]')).toBe(terminal);expect(useAppStore.getState().agentComposerDrafts.a).toBe('UNSENT_REAL_STORE_DRAFT')
 })
 it('shows exact automatic Core starting in both original stage and retained history without a local recovery request',async()=>{
  const original = retained('starting', 'interrupted-working')
  const native = page(original.id)
  reading = await conversationPagePortFixture(original.control, native.source, async () => native)
  const noControl = guardSessionControl()
  seed(original)
  const recover = vi.spyOn(useAppStore.getState(), 'recoverSession'), reopen = vi.spyOn(useAppStore.getState(), 'reopenRetiredSession')
  await render(pane('a'))
  expect(stage().getAttribute('data-loading-phase')).toBe('recovering');expect(stage().textContent).toContain('Restoring your session');expect(stage().getAttribute('aria-busy')).toBe('true')
  await history()
  expect(currentActivity().conversationReading).toMatchObject({ enabled: true, opened: true, reference: original.control })
  const record = () => container.querySelector('[data-native-record-id="record-1"]')?.textContent
  const deadline = Date.now() + 3000
  while (!record()?.includes(BODY) && Date.now() < deadline) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)) })
  }
  expect(record()).toContain(BODY)
  expect(notice().querySelector('strong')?.textContent).toBe('Restoring your session')
  expect(reading.nativeRead).toHaveBeenCalled()
  for (const control of reading.controls) expect(control).not.toHaveBeenCalled()
  noControl()
  expect(currentActivity().displayState).toBe('exited');expect(recover).not.toHaveBeenCalled();expect(reopen).not.toHaveBeenCalled();unchanged(original)
 })
 it('shows pending, then starting, then healthy at the same mounted Session without changing its draft or invoking recovery',async()=>{
  const pending=retained();seed(pending);const recover=vi.spyOn(useAppStore.getState(),'recoverSession');await render(pane('a'));expect(stage().textContent).toContain('Waiting to restore');expect(stage().getAttribute('data-loading-phase')).toBe('parked')
  await history();expect(notice().textContent).toContain('Automatic recovery of interrupted work is disabled')
  await act(async()=>useAppStore.setState({sessions:[retained('starting','interrupted-working')]}));expect(notice().querySelector('strong')?.textContent).toBe('Restoring your session')
  const live={...agent('a','new-run'),continuity:{...pending.continuity!,kind:'resumed' as const,newRun:{runId:'new-run'}}};await act(async()=>useAppStore.setState({sessions:[live]}));await flush()
  expect(container.querySelector('.activity-feed__read-notice')).toBeNull();expect(currentActivity().displayState).toBe('running');expect(recover).not.toHaveBeenCalled();unchanged(live)
 })
 it.each(['runtime-unverified','provider-unverified','operation-unconfirmed'].flatMap(reason=>['exited','error'].map(state=>({reason,state}))))('keeps $reason with $state status explicitly unknown instead of declaring a restore failure or process exit',async({reason,state})=>{
  const original = retained('pending', reason)
  original.status = { ...original.status, state: state as 'exited' | 'error' }
  seed(original)
  const noControl = guardSessionControl()
  const recover = vi.spyOn(useAppStore.getState(), 'recoverSession').mockResolvedValue(undefined)
  const resumePending = reason === 'operation-unconfirmed'
  const title = resumePending ? 'Recovery is not confirmed' : 'Session state unconfirmed'
  await render(pane('a'))
  expect(stage().textContent).toContain(title)
  expect(stage().getAttribute('data-loading-phase')).toBe('parked')
  expect(stage().textContent).not.toContain('Agent process exited')
  await history()
  expect(notice().querySelector('strong')?.textContent).toBe(title)
  expect(recover).not.toHaveBeenCalled()
  const action = container.querySelector<HTMLButtonElement>('[data-leaf="activity"] .session-recovery-actions > button')
  if (resumePending) {
    expect(action?.textContent?.trim()).toBe('Continue original')
    expect(action?.disabled).toBe(false)
    await act(async () => action!.click())
    expect(recover).toHaveBeenCalledExactlyOnceWith(original.id, undefined, { trigger: 'manual', inspectTerminal: false })
  } else {
    expect(action?.disabled).toBe(false)
    expect(action?.textContent?.trim()).toBe('Restore original')
  }
  noControl()
  unchanged(original)
 })
 it.each(['exited', 'interrupted'] as const)('keeps an unobserved %s placeholder unknown on recovery, history and retained output', async processState => {
  const detail = 'Original Host observation is unavailable.'
  const original = { ...retained(), continuity: undefined, runUnobserved: true as const, processState,
    status: { state: 'error' as const, source: 'run-process' as const, observedAt: _historyFixtureEpoch(0, 0, 2), detail } }
  seed(original)
  const noControl = guardSessionControl()
  const recover = vi.spyOn(useAppStore.getState(), 'recoverSession').mockResolvedValue(undefined)
  await render(pane('a'))
  expect(stage().getAttribute('data-loading-phase')).toBe('parked')
  expect(stage().textContent).toContain('Session state unconfirmed')
  expect(stage().textContent).toContain(detail)
  await history()
  expect(notice().textContent).toContain('Session state unconfirmed')
  const output = [...container.querySelectorAll<HTMLButtonElement>('[data-leaf="activity"] button')].find(button => button.textContent === 'Read original output')
  expect(output?.disabled).toBe(false)
  await act(async () => output!.click())
  const banner = container.querySelector('.terminal-recovery')
  expect(banner?.textContent).toContain('Session state unconfirmed')
  expect(banner?.classList.contains('status--disconnected')).toBe(true)
  expect(banner?.textContent).toContain(detail)
  expect(banner?.textContent).not.toContain('process exited')
  expect(captured.terminalSessions.at(-1)?.control).toEqual(original.control)
  expect(container.querySelector('[data-leaf="terminal"]')?.getAttribute('data-readonly')).toBe('true')
  expect(recover).not.toHaveBeenCalled()
  noControl()
  unchanged(original)
 })
 it.each(['foreign-session','old-run','wrong-new-run'])('does not apply %s starting to this retained or healthy Run',async mode=>{
  const original=retained('starting','interrupted-working');original.continuity={...original.continuity!,...(mode==='foreign-session'?{agentSessionId:'foreign'}:mode==='old-run'?{previousRun:{runId:'old-run'}}:{newRun:{runId:'different-new-run'}})};seed(original);await render(pane('a'))
  expect(stage().getAttribute('data-loading-phase')).toBe('parked');expect(stage().textContent).not.toContain('Restoring your session');await history();expect(notice().textContent).not.toContain('Restoring your session')
  const healthy={...original,processState:'running' as const,status:agent('a').status};await act(async()=>useAppStore.setState({sessions:[healthy]}));await flush();expect(container.querySelector('.activity-feed__read-notice')).toBeNull();unchanged(healthy)
 })
 it('shows a boundary DTO with current starting and a running process without changing pending/reading/action eligibility',async()=>{
  // Core normally publishes the new Run and resumed atomically; this protects the typed presentation boundary only.
  const original={...retained('starting','interrupted-working'),processState:'running' as const,status:agent('a').status};seed(original);await render(pane('a'))
  expect(notice().querySelector('strong')?.textContent).toBe('Restoring your session');expect(currentActivity().readingAction).toBeUndefined();expect(currentActivity().conversationReading?.enabled).toBe(true);expect(container.querySelector('[data-loading-scope="region"]')).toBeNull();unchanged(original)
 })
 it.each([
  {continuity:'unavailable' as const,continuityReason:'provider-unavailable' as const,title:'Provider unavailable on this Host',disabled:false},
  {continuity:'conflict' as const,continuityConflict:'lifecycle-busy' as const,title:'Another operation is using this Agent',disabled:true},
  {continuity:'conflict' as const,continuityConflict:'session-run-changed' as const,title:'This Agent already moved to a newer Run',disabled:false}
 ])('keeps the original failure/conflict reason and original action for $title',async({title,disabled,...status})=>{
  const original={...retained(),continuity:undefined,status:{state:'error' as const,source:'run-process' as const,observedAt:_historyFixtureEpoch(0, 0, 2),...status}};seed(original);await render(pane('a'))
  expect(stage().getAttribute('data-loading-phase')).toBe('failed');expect(stage().textContent).toContain(title)
  const button=[...stage().querySelectorAll<HTMLButtonElement>('button')].find(button=>/Restore original|Waiting for operation|Re-read original/.test(button.textContent??''));expect(button).toBeDefined();expect(button!.disabled).toBe(disabled)
  await history();expect(notice().querySelector('strong')?.textContent).toBe(title);expect(currentActivity().readingAction).toBeDefined();unchanged(original)
 })
 it('does not present an old continuity failure on a confirmed healthy newer Run',async()=>{
  const original={...agent('a','healthy-new-run'),continuity:{...retained('starting').continuity!,kind:'unavailable' as const},status:{...agent('a').status,continuity:'unavailable' as const,continuityReason:'provider-unavailable' as const}};seed(original);await render(pane('a'))
  expect(container.querySelector('.activity-feed__read-notice')).toBeNull();expect(container.querySelector('[data-loading-scope="region"]')).toBeNull();expect(currentActivity().conversationReading?.enabled).toBe(true);unchanged(original)
 })
 it('distinguishes a confirmed current process exit from Session retirement and keeps its original cause',async()=>{
  const original={...retained(),continuity:undefined,processState:'exited' as const,status:{state:'exited' as const,source:'run-process' as const,observedAt:_historyFixtureEpoch(0, 0, 2),exitReason:'user-stopped' as const}};seed(original);await render(pane('a'))
  expect(stage().textContent).toContain('Agent process exited');expect(stage().textContent).toContain('You stopped this session.');await history();expect(notice().querySelector('strong')?.textContent).toBe('Agent process exited');unchanged(original)
 })
})
