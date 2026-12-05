import { agentOperationKey } from '../../../src/renderer/src/lib/agent-operation'
import { createElement } from 'react'
import { createClientUiRoot as createRoot } from '../../../test/helpers/client-ui-render'
import { createWorkspaceLayout } from '@agentmux/layout'
import { updateThemeSelection } from '@agentmux/client-ui/theme'
import { App } from '../../../src/renderer/src/App'
import { api } from '../../../src/renderer/src/lib/api'
import { checkpointAgentOperations, restorePersistedUiState, useAppStore } from '../../../src/renderer/src/store'
import { restorePersistedWorkbench } from '../../../src/renderer/src/lib/workbench-persistence'
import { addWorkbenchRegion, createWorkbenchTab } from '../../../src/renderer/src/lib/workbench-tabs'
import { desktopSpatialGraph } from '../../../src/renderer/src/lib/desktop-spatial-state'
import { readFocusAgentPresentation } from '../../../src/renderer/src/lib/desktop-presentation'
import { workbenchSelectionCatalog } from '../../../src/renderer/src/lib/desktop-focus-navigation'
import { spaceMountKey } from '../../../src/shared/space-mount'
import '../../../src/renderer/src/styles/index.css'
import { prepareTakeoverFeedback } from './feedback.mjs'
import { prepareSourceConnection } from './connection.mjs'
import { prepareInlineRename } from './inline-rename.mjs'
import { prepareDenseMap } from './dense-map.mjs'
import { prepareCardRelations } from './card-relations.mjs'

// Original authority/Native process IO are controlled preview leaves. The App,
// source adapter, normal Context/lane/card/Reader/filter/menu remain production.
const memberStateMode=window.__memberStateScene===true,unconfirmedMode=window.__unconfirmedScene===true
const localTaskScene=window.__taskLayoutScene||window.__inlineRenameScene
const agentPinsScene=window.__agentPinsScene===true
const config=await api.config.get(),initial=await api.sessions.snapshot(),base=initial.sessions.find(s=>s.kind==='agent')
if(!base?.control?.run?.runId)throw Error('Existing typed preview Agent required')
const {pendingInteraction:_pending,...agent}=base,now=Date.now(),path='/original/analysis-project'
const workspace={id:'ordinary-analysis',hostId:'local',kind:'folder',path,name:window.__taskLayoutScene ? 'Release analysis' : '业务分析项目'}
const branches = localTaskScene ? [
  { name: 'web', taskId: 'branch-web' },
  { name: 'api', taskId: 'branch-api' },
].map(({name, taskId}) => ({ workspace: { ...workspace, id: 'analysis-' + name, name,
  path: path + '/.worktrees/' + name, repoPath: path, branch: name }, taskId })) : []
const secondary = { ...workspace, id: 'original-archive', name: 'Archive', path: '/original/archive-project' }
const analysisHost = {id:'analysis-device',kind:'ssh',hostname:'analysis.example.invalid',label:'Analysis workstation',runtimeId:'original-other-runtime'}
const analysisWorkspace = {...workspace,id:'device-analysis',hostId:analysisHost.id,path:'/original/device-analysis',name:'Device analysis'}
const workspaces = [workspace, ...(window.__taskLayoutScene || agentPinsScene ? [secondary] : []), ...(agentPinsScene ? [analysisWorkspace] : []), ...branches.map(branch => branch.workspace)]
const definitions=[['working','核对发布版本与业务数据','working','running',now],['reading','核查跨版本分析记录','working','running',now-20*60000],['interrupted','继续上次保留的分析任务','disconnected','interrupted',now]]
if (window.__focusAddressingScene) definitions.push(['failed-report','核对投放报表','error','running',now])
if (window.__focusPinSpacingScene) definitions.push(
  ['pin-audit','复核原始回执','done','running',now], ['pin-rollout','检查灰度发布','working','running',now],
  ['pin-coverage','确认渠道覆盖率','working','running',now], ['pin-charts','梳理图表口径','done','running',now],
  ['pin-weekly','汇总质量变更','done','running',now], ['ordinary-results','交付业务分析','done','running',now],
  ['ordinary-idle','保留原移动端草稿','idle','running',now],
)
const sessions=definitions.map(([id,label,state,processState,at])=>({...agent,id,hostId:'local',workspacePath:agentPinsScene && id === 'interrupted' ? secondary.path : path,label,processState,status:{state,source:'native-hook',observedAt:at},semanticStatus:{state:state==='disconnected'?'working':state,source:'native-hook',observedAt:at,stateEnteredAt:at},control:{...agent.control,hostId:'local',agentSessionId:id,run:{runId:'original-run-'+id}}}))
if (window.__taskLayoutScene) {
 if (window.__focusAddressingScene) sessions.find(item => item.id === 'failed-report').status.detail = 'Failed'
 const interrupted = sessions.find(item => item.id === 'interrupted')
 interrupted.status.detail = 'The Runtime restarted and interrupted this Run.'
 sessions.push({...interrupted, id:'unobserved-run', label:'检查保留的原始运行', runUnobserved:true,
  status:{...interrupted.status, detail:'The original Run observation is unavailable.'},
  control:{...interrupted.control,agentSessionId:'unobserved-run',run:{runId:'original-run-unobserved'}}})
}
if(localTaskScene){
 for (const [index, {workspace: checkout, taskId}] of branches.entries()) {
  const observedAt = now + index - 1000
  const stateEnteredAt = window.__focusCreationScene ? observedAt - 20 * 60_000 : observedAt
  sessions.push({...sessions[0], id: taskId, label: '核对灰度报告与原始数据', workspacePath: checkout.path,
   status: {state:'working',source:'native-hook',observedAt},
   semanticStatus: {state:'working',source:'native-hook',observedAt,stateEnteredAt},
   control: {...sessions[0].control,agentSessionId:taskId,run:{runId:'original-run-'+taskId}}})
 }
 const scenario=[
  ['permission','核对付款回执的读取范围','waiting_permission'],
  ['coverage','补齐周报的渠道覆盖率','working'],
  ['rollout','确认灰度发布的分组差异','working'],
  ['audit','整理退款原因和核验材料','done'],
  ['summary','汇总近七日的异常交易','done'],
  ['handoff','复查移动端草稿恢复','idle'],
  ['retention','比较不同版本的留存口径','working'],
  ['exports','准备导出数据字典','working'],
  ['charts','校验图表的日期窗口','working'],
  ['reviews','追踪待核对的退款记录','done'],
  ['weekly','汇总一周的质量变更','done'],
  ['mobile','检查移动端转化漏斗','working'],
  ['slices','复核渠道与地区分组','working'],
  ['notes','归档本轮业务分析记录','done'],
 ]
 const creationTreeScene = window.__focusCreationScene && !window.__focusAddressingScene && !window.__focusCardRelationsScene
 for(const [index,[id,label,state]] of scenario.entries()){
  // The creation scene exercises a diagonal link to a lower Results row.
  const observedAt = window.__focusCreationScene && id === 'reviews' ? now - 1000
    : creationTreeScene && id === 'audit' ? now - 180_000 : now - index * 40_000
  sessions.push({...sessions[0],id,label,...(window.__taskLayoutScene && id === 'mobile' ? {workspacePath:secondary.path} : {}),status:{state,source:'native-hook',observedAt},
   semanticStatus:{state,source:'native-hook',observedAt,stateEnteredAt:observedAt},
   control:{...sessions[0].control,agentSessionId:id,run:{runId:'original-run-'+id}},
   ...(state==='waiting_permission'?{pendingInteraction:{id:'payment-read-request',kind:'permission',title:'允许读取付款回执？',operation:'read'}}:{})})
 }
}
if (window.__taskLayoutScene) {
 const child = (nativeAgentId, state, phase, observedAt, extra = {}) => ({
  nativeAgentId, hookReceiptId: `receipt-${nativeAgentId}`, state, phase, observedAt, ...extra,
 })
 function addRoster(id, runId, children, { rosterSessionId = `native-${id}`, unconfirmed = false } = {}) {
  const session = sessions.find(item => item.id === id)
  const nativeSessionId = `native-${id}`
  session.nativeSessionId = nativeSessionId
  session.nativeHandle = {kind: 'provider', providerId: session.providerId, sessionId: nativeSessionId}
  session.nativeSubagents = {run: {runId}, providerId: session.providerId, nativeSessionId: rosterSessionId, unconfirmed, sessions: children}
 }
 addRoster('working', 'original-run-working', [
  child('compare-release-data', 'working', 'running', now - 1000),
  child('check-payment-access', 'waiting', 'running', now - 2000, {waitingFor: 'permission'}),
  child('review-release-notes', 'done', 'ended', now - 25 * 60000, {outcome: 'completed'}),
  child('verify-rollback-plan', 'working', 'running', now - 25 * 60000),
 ])
 addRoster('rollout', 'previous-run-rollout', [child('historical-run-only', 'working', 'running', now - 1000)])
 addRoster('retention', 'original-run-retention', [child('other-native-session-only', 'working', 'running', now - 1000)], {rosterSessionId: 'native-replaced-retention'})
 addRoster('audit', 'original-run-audit', [], {unconfirmed: true})
}
const denseMap = window.__denseMapScene && prepareDenseMap({sessions, workspaces, workspace, now})
const localReply='已核对原始数据与发布记录，接下来定位异常项并给出可验证的结论。'
const timelines=Object.fromEntries(sessions.map(s=>[s.id,{agentSessionId:s.id,revision:1,items:[{id:'original-answer-'+s.id,agentSessionId:s.id,kind:'assistant_message',title:'Original answer',source:'native-hook',status:'complete',content:s.id==='working'?localReply:'原始分析内容与恢复位置仍然保留。',createdAt:now-30000,updatedAt:now-30000}]}]))
if (window.__taskLayoutScene) {
 timelines.working.items.push({id:'read-release-checks',agentSessionId:'working',kind:'tool_call',title:'Read release checklist',toolName:'Read',toolInput:JSON.stringify({file_path:path+'/release-checklist.md'}),source:'native-hook',status:'streaming',createdAt:now-1000,updatedAt:now-1000})
 timelines.audit.items[0].content='**退款材料已复核**，原始记录保留。'
 timelines.reading.items[0] = {...timelines.reading.items[0],kind:'user_message',content:'保留跨版本分析的原工作位置。'}
 for (const [id, author] of [['branch-api', {authorHuman:true}], ['coverage', {authorAgentSessionId:'automated-peer'}]]) {
  const createdAt = now - 10 * 60_000
  timelines[id].items.unshift({id:'held-input-'+id,agentSessionId:id,kind:'user_message',title:'Observed submitted input',
   source:id==='branch-api'?'user':'agentmux',status:'complete',content:'保留原任务范围。',createdAt,updatedAt:createdAt,...author})
 }
}
if (window.__focusCreationScene) for (const item of sessions) {
 const originalReply = timelines[item.id].items.find(record => record.kind === 'assistant_message')
 if (!originalReply) continue
 const time = Math.min(originalReply.createdAt, item.semanticStatus.stateEnteredAt)
 Object.assign(originalReply, { createdAt: time, updatedAt: time })
}
if (window.__focusCardRecencyScene) {
 const spans = { 'branch-web': 14 * 24 * 60, 'branch-api': 9, interrupted: 3 * 60, 'unobserved-run': null }
 for (const [id, minutes] of Object.entries(spans)) {
  const item = sessions.find(session => session.id === id)
  Object.assign(item, { status: { state: 'disconnected', source: 'run-process', observedAt: now },
   semanticStatus: undefined, processState:'interrupted' })
  const at = minutes === null ? null : now - minutes * 60_000
  const items = at === null ? [] : [{ ...timelines[id].items.at(-1), createdAt: at, updatedAt: at }]
  if (id !== 'unobserved-run') {
   const submittedAt = now - (id === 'branch-web' ? 1 : id === 'branch-api' ? 3 : 8 * 60) * 60_000
   items.push({ id:'original-input-'+id, agentSessionId:id, kind:'user_message', title:'Original human action',
    source:'user', status:id === 'branch-api' ? 'complete' : 'recorded', authorHuman:true, createdAt:submittedAt, updatedAt:now, content:'继续原任务。', publicContent:'confirmed',
    inputRef:{kind:'prompt',agentSessionId:id,expectedRun:item.control.run,submissionId:'original-input-'+id},
    inputOrigin:{queueId:'original-focus-queue',incarnation:'original-focus-run',sequence:1},
    inputSubmission:{status:'terminal-confirmed',observation:'closed'} })
  }
  timelines[id] = { agentSessionId:id, sourceHostId:'local', revision:1, items }
 }
 window.focusCardRecencyProof = {
  resumeWorking(id) {
   const at = Date.now() - 1
   const status = {state:'working',source:'native-hook',observedAt:at}
   useAppStore.setState(state => ({
    sessions: state.sessions.map(session => session.id === id ? {...session, status, semanticStatus:{...status,stateEnteredAt:at}} : session)
   }))
  },
  complete(id) {
   const at = Date.now() - 1
   useAppStore.setState(state => {
    const timeline = state.timelines[id]
    const original = timeline.items.findLast(item => item.kind === 'assistant_message')
    if (!original) throw Error('The completion needs its original Agent reply')
    const status = {state:'done',source:'native-hook',observedAt:at}
    return {
     sessions: state.sessions.map(session => session.id === id ? {...session, status, semanticStatus:{...status,stateEnteredAt:at}} : session),
     timelines: {...state.timelines, [id]: {...timeline, revision:timeline.revision+1, items:[
      ...timeline.items, {...original, id:'completed-result-'+id+'-'+at, content:'灰度核对已完成，异常项与原始记录均可回查。', createdAt:at, updatedAt:at}
     ]}}
    }
   })
  },
  addReply(id, minutes) {
   const at=now-minutes*60_000
   useAppStore.setState(state => {
    const timeline=state.timelines[id]
    return { timelines:{...state.timelines,[id]:{...timeline,revision:timeline.revision+1,items:[...timeline.items,
     {agentSessionId:id,kind:'assistant_message',title:'Confirmed activity',status:'complete',content:localReply,
      id:'new-confirmed-work',createdAt:at,updatedAt:at,source:'acp'}]}} }
   })
  },
  enter(active) { useAppStore.getState().setMainSurface(active ? 'agents' : 'workbench') },
  runs:() => Object.fromEntries(useAppStore.getState().sessions.map(session=>[session.id,session.control.run.runId])),
 }
}
const tab=createWorkbenchTab('ordinary-tab',{regionId:'ordinary-region',workspaceId:workspace.id,kind:'agent',phase:'attached',sessionId:'working'})
const originalTabs = [tab, ...sessions.filter(item => localTaskScene ? item.id !== 'working' : agentPinsScene && item.id === 'interrupted').map(item => {
 const location = workspaces.find(candidate => candidate.path === item.workspacePath)
 return createWorkbenchTab('tab-'+item.id,{regionId:'region-'+item.id,workspaceId:location.id,kind:'agent',phase:'attached',sessionId:item.id})
})]
if (window.__focusWorkfaceScene) {
 const browser = (regionId, title) => ({ regionId, workspaceId: workspace.id, kind: 'browser',
  id: regionId+'-browser', browserId: regionId+'-browser', mode:'normal', navigationId:regionId+'-document',
  profileId:null, title, url:'https://example.invalid/'+regionId, loading:false, canGoBack:false,
  canGoForward:false, viewport:{width:960,height:720}, error:null, driving:false, appLinkPrompt:null })
 const file = { regionId:'fixture-file', workspaceId:workspace.id, kind:'file', path:path+'/release-checklist.md' }
 const launcher = { regionId:'fixture-launcher', workspaceId:workspace.id, kind:'launcher' }
 const terminal = { regionId:'fixture-terminal', workspaceId:workspace.id, kind:'terminal', phase:'attached', sessionId:'fixture-terminal-session' }
 const terminalSession = { ...sessions[0], id:terminal.sessionId, kind:'terminal', providerId:null, label:'Release terminal',
  control:{kind:'terminal',hostId:'local',run:{runId:'original-terminal-run'}} }
 sessions.push(terminalSession)
 const mixed = addWorkbenchRegion({ ...tab, name:'Release investigation' }, tab.layout.activeRegionId, 'right', browser('fixture-mixed-browser','Release dashboard'))
 if (!mixed) throw Error('The mixed workface fixture requires its original split')
 originalTabs[0] = mixed
 originalTabs.push(createWorkbenchTab('fixture-file-tab',file), createWorkbenchTab('fixture-launcher-tab',launcher),
  createWorkbenchTab('fixture-browser-tab',browser('fixture-browser','Documentation portal')), createWorkbenchTab('fixture-terminal-tab',terminal))
}
window.presentationLeaves={mounts:[],unmounts:[]}
api.workspaces.listBranches=async()=>({kind:'not-a-git-repository',hostId:'local',workspacePath:path})
api.scratch.listTopics=async()=>[]
const reference={runtimeId:'original-local-runtime',spaceId:'original-project-space'},source={runtimeId:reference.runtimeId,ownerInstanceId:'original-source-instance'},key=spaceMountKey(reference)
const target={hostId:'local',reference,zoneId:'original-zone',workspaceId:workspace.id}
const members=[['working',reference.runtimeId,'local'],['interrupted',reference.runtimeId,'local'],['reading',reference.runtimeId,'local'],['working','original-other-runtime','original-agent-device'],['unobserved','unavailable-original-runtime','unavailable-agent-device']]
if(localTaskScene)members[0]=['coverage',reference.runtimeId,'local']
const sourceTabs=members.map((_,i)=>({tabId:'source-tab-'+i,zoneId:target.zoneId,workspaceId:workspace.id,name:null,regionIds:['source-region-'+i]}))
const sourceRegions=members.map(([sid,runtimeId,hostId],i)=>({regionId:'source-region-'+i,tabId:'source-tab-'+i,kind:'agent',agentSessionId:sid,runId:'source-run-'+i,creationOperationId:'source-create-'+i,execution:{hostId,runtimeId,cwd:path}}))
if(unconfirmedMode){
 Object.assign(sourceRegions[4],{regionId:'R6A39kP2s4Bd',agentSessionId:'4iSNA9U2sBCU',execution:null,runId:null});sourceTabs[4].regionIds=['R6A39kP2s4Bd']
 sourceTabs.push({tabId:'unknown-source-tab',zoneId:target.zoneId,workspaceId:workspace.id,name:null,regionIds:['B7C48mQ3t5Ce']})
 sourceRegions.push({regionId:'B7C48mQ3t5Ce',tabId:'unknown-source-tab',kind:'agent',agentSessionId:'4iSNA9U2sBCU',runId:null,execution:null})
}
for(let i=5;i<12;i++){sourceTabs.push({tabId:'source-tab-'+i,zoneId:target.zoneId,workspaceId:workspace.id,name:null,regionIds:['source-region-'+i]});sourceRegions.push({regionId:'source-region-'+i,tabId:'source-tab-'+i,kind:i===11?'launcher':'browser',agentSessionId:null,runId:null})}
// This original foreign Tab is mixed: primary selection must retain both Regions.
const browserPosition=sourceRegions.find(region=>region.regionId==='source-region-5')
if(!memberStateMode){browserPosition.tabId='source-tab-3';sourceTabs[3].regionIds.push(browserPosition.regionId);sourceTabs.splice(sourceTabs.findIndex(tab=>tab.tabId==='source-tab-5'),1)}
if(new Set(sourceRegions.map(region=>region.regionId)).size!==sourceRegions.length||new Set(sourceTabs.map(tab=>tab.tabId)).size!==sourceTabs.length)throw Error('Original scene topology identities must be unique')
const snapshot={reference,source,revision:5,scope:{space:{spaceId:reference.spaceId,kind:'folder',name:workspace.name,hostId:'local',directoryPath:path,projectId:'original-analysis'},zones:[{zoneId:target.zoneId,workspaceId:workspace.id,hostId:'local',kind:'directory',directoryPath:path,branch:'main'}],tabs:sourceTabs,regions:sourceRegions,bindings:[{zoneId:target.zoneId,spaceId:reference.spaceId}]}}
if (agentPinsScene) {
 // A second saved Zone supplies the Desktop route's independent Runtime witness.
 const zone = {...snapshot.scope.zones[0],zoneId:'retained-device-zone',workspaceId:analysisWorkspace.id,directoryPath:analysisWorkspace.path}
 snapshot.scope.zones.push(zone)
 Object.assign(sourceTabs.find(tab => tab.tabId === 'source-tab-4'),{zoneId:zone.zoneId,workspaceId:zone.workspaceId})
 snapshot.scope.bindings.push({zoneId:zone.zoneId,spaceId:reference.spaceId})
}
const opening={reference,source,revision:5},events=members.map(([sid,runtimeId,hostId],i)=>({...opening,type:'member',member:{hostId,runtimeId,agentSessionId:sid},state:i===4?{status:'unavailable',issue:{code:'ORIGINAL_SESSION_UNAVAILABLE',message:'原 Agent 的当前观察暂不可用，保留原任务与工作位置。'}}:{status:'observed',authority:{runtimeId,ownerInstanceId:runtimeId+'-instance'},session:{kind:'agent',sessionProjection:'summary',agentSessionId:sid,hostId,providerId:'codex',executorId:'codex',workspacePath:path,run:{runId:sourceRegions[i].runId},retiredRuns:[],createdAt:now-1000,updatedAt:now,semanticStatus:{state:'working',source:'native-hook',observedAt:now}}}}))
api.spaceMounts.watch=async()=>({initial:snapshot,dispose(){}})
let memberReadMode='missing',sourceChecks=0
const sessionObservers=new Set(),memberCalls=[]
const originalEvents=()=>events.filter((_,index)=>!unconfirmedMode||index!==4).map((event,index)=>memberStateMode&&index===3?{...event,state:memberReadMode==='observed'?event.state:memberReadMode==='pending'?{status:'pending'}:{status:'missing',authority:{runtimeId:event.member.runtimeId,ownerInstanceId:event.member.runtimeId+'-instance'}}}:event).concat(unconfirmedMode?[{...opening,type:'member',member:{hostId:null,runtimeId:null,agentSessionId:'4iSNA9U2sBCU'},occurrences:[{regionId:'R6A39kP2s4Bd'},{regionId:'B7C48mQ3t5Ce'}],state:{status:'unknown',issue:{code:'SPACE_SESSION_IDENTITY_UNCONFIRMED',message:'The original member has no confirmed execution Host or Runtime. Its membership and Run reference are retained.'}}}]:[])
api.spaceMounts.sessions=async(_target,emit,signal)=>{sourceChecks++;sessionObservers.add(emit);signal?.addEventListener('abort',()=>sessionObservers.delete(emit),{once:true});queueMicrotask(()=>originalEvents().forEach(observation=>emit({type:'observation',observation})));return{initial:opening,dispose(){sessionObservers.delete(emit)}}}

const name='另一原设备上的独立核查任务'
api.spaceMounts.call=async(method,input)=>{
 if(method==='resources')return{hostId:input.hostId,runtimeId:input.hostId===analysisHost.id ? analysisHost.runtimeId : reference.runtimeId,workspaces:[]}
 if(method==='memberNameInspect')return{target:{runtimeId:input.name.target.runtimeId,kind:'agent-session',id:input.name.target.agentSessionId},current:{override:name,source:'manual',nameRevision:1},record:null,diskAcknowledgement:'not-observed'}
 if(method==='memberNameChange')throw Error('Capture does not mutate original names')
 throw Error('Unsupported original preview read '+method)
}
const foreignRegion = sourceRegions[3]
function originalConversationCall(member, method, request) {
 if (member.runtimeId !== foreignRegion.execution.runtimeId || member.agentSessionId !== foreignRegion.agentSessionId ||
     member.regionId !== foreignRegion.regionId || member.reference.runtimeId !== reference.runtimeId || member.reference.spaceId !== reference.spaceId) {
  throw Error('The fixture has no conversation for this Source member')
 }
 memberCalls.push({method,runtimeId:member.runtimeId,agentSessionId:member.agentSessionId})
 const page = window.__originalForeignConversation
 if (method === 'conversationRead') return structuredClone(page)
 if (method === 'conversationWatch') return {hostId:'local',agentSessionId:member.agentSessionId,sourceHostId:'local',scope:page.scope,coverage:page.coverage,readerId:'original-preview-reader'}
 if (method === 'conversationUnwatch') return
 if (method === 'conversationRelease') return {hostId:'local',agentSessionId:member.agentSessionId,sourceHostId:'local',viewId:request.viewId,released:true}
 throw Error('Original bounded conversation preview is not configured: '+method)
}
api.spaceMounts.reading=async({target:member})=>{
 if (member.kind !== 'conversation' || member.expectedAdmission?.kind !== 'creation' ||
     member.expectedAdmission.operationId !== foreignRegion.creationOperationId) throw Error('This original conversation is unavailable')
 return {initial:{id:JSON.stringify(['original-member',member.runtimeId,member.agentSessionId]),hostId:JSON.stringify(['original-member',member.runtimeId])},
  dispose(){},async call(method,request){return originalConversationCall(member,method,request)}}
}
api.spaceMounts.member=async(input,_listener)=>{
 const hostId=JSON.stringify(['original-member',input.target.runtimeId]),id=JSON.stringify(['original-member',input.target.runtimeId,input.target.agentSessionId])
 const session={...sessions[0],id,hostId,label:'Original foreign fallback',creation:{createOperationId:'source-create-3',initialPrompt:'unknown'},control:{kind:'agent',hostId,agentSessionId:input.target.agentSessionId,run:input.target.expectedRun}}
 return{initial:{id,hostId},dispose(){},async call(method,request){
  if(method==='read'){memberCalls.push({method,runtimeId:input.target.runtimeId,agentSessionId:input.target.agentSessionId});return session}
  return originalConversationCall(input.target,method,request)
 }}
}
const restoreLayout = (window.__taskLayoutScene || agentPinsScene) && localStorage.getItem('agentmux-workbench-v1') !== null
const restoreWorkbench = window.__feedbackRestoreSerialized || restoreLayout
const projectVisits = window.__taskLayoutScene ? [
 ['saved-release-check', '复查上一轮的发布清单'], ['saved-chart-check', '核对历史图表口径'], ['saved-workface', '继续保留的分析工作面'],
].map(([sessionId, name], index) => ({ sessionId, focusedAt: now - (index + 1) * 60000,
 identity: {kind:'agent', providerId:'codex', hostId:'local', name, workspacePath:path, project:{id:workspace.id,name:workspace.name}} })) : []
if (window.__taskLayoutScene) {
 for (const [sessionId, minutes] of [['working', 4], ['reading', 45], ['branch-web', 1500], ['coverage', 1]]) {
  projectVisits.push({sessionId, focusedAt:now - minutes * 60_000, identity:{
   kind:'agent', providerId:'codex', hostId:'local', name:sessions.find(item=>item.id===sessionId).label,
   workspacePath:path,project:{id:workspace.id,name:workspace.name},...(sessionId === 'coverage' ? {source:{runtimeId:null,agentSessionId:sessionId}} : {})
  }})
 }
}
useAppStore.setState({loading:false,initialize:async()=>()=>{},config:{...config,workspaces,hosts:[{id:'local',kind:'local',label:'Original local device'},...(agentPinsScene ? [analysisHost] : []),...(window.__taskLayoutScene ? [{id:'fixture-archive-device',kind:'ssh',hostname:'archive.example.invalid',label:'Archive device'}] : [])],
 ...(localTaskScene || agentPinsScene ? {focus:{...config.focus,previewTrigger:'keyboard'}} : {})},
 sessions,agentNames:{...Object.fromEntries(sessions.map(s=>[s.id,s.label])),...denseMap?.names},timelines,
 tabs:restoreWorkbench?{}:Object.fromEntries(originalTabs.map(item => [item.id,item])),
 layouts:restoreWorkbench?{}:Object.fromEntries(workspaces.map((item,index) => [item.id,createWorkspaceLayout(index ? item.id+'-group' : 'ordinary-group',[...originalTabs.filter(tab => tab.workspaceId === item.id).map(tab => tab.id), ...(window.__focusWorkfaceScene && item.id===secondary.id ? ['fixture-file-tab'] : [])])])),
 activeWorkspaceId:workspace.id,mainSurface:'agents',focusView:'list',toolsOpen:false,projectRailOpen:false,agentFocus:{execution:{sessionId:null,history:projectVisits},pmo:{sessionId:null}},agentComposerDrafts:restoreWorkbench?{}:{working:'原未发送草稿',...(denseMap ? {'project-platform-storage-0':'回归前核对持久化迁移清单，保留原草稿。'} : {}),...(window.__taskLayoutScene ? {'region-branch-api':'核对 API 灰度回执的草稿'} : {})},mountedSpaceInputs:{[key]:{target,drafts:{}}},mountedSpaceObservations:{},mountedSpaceSessions:{},selectedSpaceMount:null})
if(localTaskScene || agentPinsScene || window.__agentMentionsScene){

 api.ui.requestStorageFlush=async()=>{}
 await useAppStore.persist.rehydrate()
 if(restoreLayout){
  const state=useAppStore.getState()
  const topology=restorePersistedWorkbench({config:state.config,sessions:state.sessions,persisted:state.restoredWorkbench,
   createTabGroupId:()=>{throw Error('Expected the original persisted Tab Group')},retiredSessionIds:new Set()})
  useAppStore.setState({...restorePersistedUiState(state.config,state),...topology,restoredWorkbench:null})
 }
 const arranged = useAppStore.getState()
 const originalSpatial = await api.spatial.read()
 await api.spatial.commit({expectedRevision:originalSpatial?.revision??0,graph:desktopSpatialGraph(denseMap ? denseMap.spatialInput(arranged) : arranged,[])})
 if (agentPinsScene) await api.config.save(arranged.config, config)
 else api.config.get = async () => arranged.config
 api.sessions.snapshot = async () => ({...initial,sessions,timelines,recoveryCandidates:[]})
 api.demands.list = async () => []
 const dispose = await useAppStore.getInitialState().initialize()
 dispose()
 useAppStore.setState(arranged,true)
 globalThis.__taskLayoutAdmitWriter()
 if (window.__focusCreationScene || agentPinsScene) {
  const historySources = api.sessions.historySources
  const originalRelations = agentPinsScene ? [['working','working',{kind:'runtime',runtimeId:foreignRegion.execution.runtimeId}]] : [
   ['coverage', 'working', {kind:'local'}], ['reviews', 'working', {kind:'local'}], ['audit', 'coverage', {kind:'local'}],
   ['mobile', 'working', {kind:'local'}], ['permission', 'working', {kind:'local'}],
   ['summary', 'working', {kind:'runtime',runtimeId:'unconfirmed-creator-device'}],
  ]
  const subjects = originalRelations.map(([id, parent, owner]) => {
   const session = sessions.find(row => row.id === id)
   const runId = owner.kind === 'runtime' && owner.runtimeId === foreignRegion.execution.runtimeId ? foreignRegion.runId : 'original-run-'+parent
   return {agentSessionId:id,hostId:'local',state:'active',history:{
    providerId: session.providerId,executorId: session.executorId,workspacePath: session.workspacePath,createdAt:now,
    creation:{createOperationId:'original-creation-'+id,initialPrompt:'not-requested',createdBy:{agentSessionId:parent,owner,run:{runId}}}
   }}
  })
  if (denseMap) subjects.push(...denseMap.sources)
  api.sessions.historySources = async options => {
   if (denseMap) window.denseMapProof.historyReads++
   const original = await historySources(options)
   return options?.observation ? {...original,sources:subjects} : subjects
  }
 }
 if (window.__taskLayoutScene && !window.__focusCreationScene) {
  const historySources = api.sessions.historySources
  let reads = 0, resolved = false, finish
  api.sessions.historySources = async options => {
   const result = await historySources(options)
   if (!options?.observation) return result
   if (++reads > 1 && !resolved) await new Promise(resolve => { finish = resolve })
   return resolved ? result : { ...result, warnings: [{ hostId: 'fixture-archive-device', code: 'RUNTIME_UNAVAILABLE', availability: 'unverified',
    step: 'Reading retained History sources', message: 'The saved device has not completed its Runtime connection.', recovery: 'Open its connection settings.' }] }
  }
  window.focusSourceProof = { reads: () => reads, pending: () => Boolean(finish), settle() { const release = finish; finish = undefined; release?.() },
   recover() { resolved = true; this.settle() } }
 }
 window.taskLayoutProof={selection:()=>useAppStore.getState().workbenchSpaceSelection,restored:restoreLayout,topology:()=>{const state=useAppStore.getState();return {tabs:state.tabs,layouts:state.layouts,drafts:state.agentComposerDrafts}},checkpoint:async()=>{await checkpointAgentOperations();return JSON.parse(localStorage.getItem('agentmux-workbench-v1')).state.focusTaskLayout},settleChild(){
  useAppStore.setState(state => ({ sessions: state.sessions.map(session => session.id !== 'working' ? session : {
   ...session, nativeSubagents: { ...session.nativeSubagents, sessions: session.nativeSubagents.sessions.map(child => child.nativeAgentId !== 'compare-release-data' ? child : {
    ...child, hookReceiptId: 'receipt-release-data-completed', state: 'done', phase: 'ended', outcome: 'completed', observedAt: Date.now(),
   }) },
  }) }))
 }}
 window.taskLayoutProof.listOperations = visible => {
  const { sessions, agentOperations } = useAppStore.getState()
  const next = { ...agentOperations }
  for (const [id, kind, phase] of [['working','restart','pending'], ['coverage','restart','unconfirmed'], ['rollout','stop','failed'], ['failed-report','restart','unconfirmed']]) {
   const { control } = sessions.find(session => session.id === id)
   const operation = { kind, phase, control, subject:{hostId:control.hostId, agentSessionId:control.agentSessionId},
    operationId:'original-' + kind + '-' + id, startedAt:now, message:phase === 'unconfirmed' ? '未收到原重启操作的回执。' : undefined }
   if (visible) next[agentOperationKey(operation)] = operation
   else delete next[agentOperationKey(operation)]
  }
  useAppStore.setState({ agentOperations: next })
 }
 window.taskLayoutProof.checkpointView = async () => {
  await checkpointAgentOperations()
  return JSON.parse(localStorage.getItem('agentmux-workbench-v1')).state.focusView
 }
 if (window.__focusCreationScene) window.taskLayoutProof.refreshCreationHosts = () => {
  useAppStore.setState(state => ({ config: { ...state.config, hosts: [...state.config.hosts] } }))
 }
}
if (window.__focusForkFeedbackScene) {
 const operationId = 'retained-fork', childId = 'fork-child', calls = []
 let retired = false
 const source = { hostId: 'local', agentSessionId: 'working' }
 const original = useAppStore.getState().executeControl
 useAppStore.setState({ executeControl: async request => {
  if (request.operation !== 'space.inspect' || request.target?.requestId !== operationId) return original(request)
  calls.push(['space', request.target.requestId])
  return { operation: 'space.inspect', request: { requestId: operationId, known: false, report: null } }
 } })
 api.sessions.resolveCreationSessionId = async (host, request) => {
  calls.push(['resolve', host, request])
  if (host !== 'local' || request !== operationId) throw Error('Mismatched original Fork identity')
  return childId
 }
 api.sessions.creation = async (host, id) => {
  calls.push(['creation', host, id])
  if (host !== 'local' || id !== childId) throw Error('Mismatched created Agent')
  const history = { forkedFrom: source, creation: { createOperationId: operationId, persistence: 'confirmed', initialPrompt: 'not-requested' } }
  return retired ? { kind: 'retired-agent', hostId: host, agentSessionId: childId, history }
   : { kind: 'agent', hostId: host, agentSessionId: childId, ...history }
 }
 const key = agentOperationKey({ kind: 'fork', subject: source, operationId })
 let retained
 window.forkFeedbackProof = {
  calls,
  retireChild() { retired = true },
  held: () => useAppStore.getState().agentOperations[key],
  show(visible) {
   const state = useAppStore.getState(), operations = { ...state.agentOperations }
   if (visible) operations[key] = retained ?? {
    kind: 'fork', subject: source, operationId, phase: 'unconfirmed', startedAt: now,
    admittedReference: true, receiptRead: 'needed',
   }
   else { retained = operations[key]; delete operations[key] }
   useAppStore.setState({ agentOperations: operations })
  },
 }
}
if (window.__focusCardRelationsScene) prepareCardRelations({ api, useAppStore, now, runtimeId: reference.runtimeId })
if (agentPinsScene) {
 const readingIndex = sessions.findIndex(session => session.id === 'reading')
 const savedReading = sessions[readingIndex]
 const longName = '核对发布版本与业务数据并复查回滚清单和异常指标'
 const originalName = useAppStore.getState().agentNames.working
 const goalTitles = ['核查发布指标', '验证运行恢复', '保全原始回执']
 const footerGoals = Object.fromEntries(goalTitles.map((title, index) => {
  const id = 'footer-goal-' + (index + 1)
  return [id, {id, title, description:'', status:index === 2 ? 'done' : 'in_progress',
   priority:'normal', projectId:null, projectName:null, sessionIds:[], source:'default-topic',
   createdAt:now, updatedAt:now, participations:[{id, operationId:id, hostId:'local',
    agentSessionId:'working', kind:'discussion', entryPoint:'original-goal-entry', recordedAt:now}]}]
 }))
 window.agentPinsProof = {
  restored: restoreLayout,
  useLongName(enabled) {
   useAppStore.setState(state => {
    const agentNames = {...state.agentNames}
    if (enabled) agentNames.working = longName
    else if (originalName === undefined) delete agentNames.working
    else agentNames.working = originalName
    return {agentNames}
   })
  },
  setFooterGoals(enabled) { useAppStore.setState({demands: enabled ? footerGoals : {}}) },
  reveal(hostId, agentSessionId) {
   useAppStore.getState().revealFocusAgent({hostId, agentSessionId})
  },
  revealObservation() {
   const { focusAgentReveal } = useAppStore.getState()
   return {pending: focusAgentReveal?.pending, observation: readFocusAgentPresentation(focusAgentReveal)}
  },
  clearReveal() { useAppStore.getState().clearFocusAgentReveal() },
  readGraph() {
   const state = useAppStore.getState()
   return {tabs: state.tabs, layouts: state.layouts, drafts: state.agentComposerDrafts}
  },
  selection() {
   const state = useAppStore.getState()
   return {local: state.agentFocus.execution.sessionId, source: state.selectedSpaceMount}
  },
  observeReading(observed) {
   useAppStore.setState(state => {
    const next = state.sessions.filter(session => session.id !== 'reading')
    if (observed) next.splice(readingIndex, 0, savedReading)
    return {sessions: next}
   })
  },
  closeReading() {
   const run = savedReading.control.run
   useAppStore.getState().applyEvent({ type: 'core', hostId: savedReading.hostId, event: {
    type: 'run-removed', agentSessionId: savedReading.control.agentSessionId, run,
    evidence: { source: 'user', observedAt: Date.now(), run }
   } })
  },
  async checkpoint() {
   await checkpointAgentOperations()
   return Object.fromEntries(Object.entries(JSON.parse(localStorage.getItem('agentmux-workbench-v1')).state.pinnedItems ?? {}).filter(([key]) => key.startsWith('focus:agents')))
  },
  rememberReadingPin() {
   useAppStore.getState().togglePinnedItem('focus:agents', JSON.stringify(['host','local','reading']))
  },
 }
}
if (window.__focusWorkfaceScene) window.focusWorkfaceProof = {
 mainSurface: () => useAppStore.getState().mainSurface,
 topology: () => { const state=useAppStore.getState(); return {tabs:state.tabs,layouts:state.layouts,drafts:state.agentComposerDrafts} },
 selection: () => useAppStore.getState().workbenchSpaceSelection,
 history: () => useAppStore.getState().agentFocus.execution.history,
 checkUnrelatedOutput() {
  const state = useAppStore.getState(), catalog = workbenchSelectionCatalog(state)
  const row = document.querySelector('[data-focus-workface-tab=ordinary-tab]')
  let changed = 0
  const observer = new MutationObserver(records => { changed += records.length })
  observer.observe(row, { attributes: true, childList: true, characterData: true, subtree: true })
  useAppStore.setState({ timelines: { ...state.timelines,
    'branch-api': { ...state.timelines['branch-api'], revision:(state.timelines['branch-api']?.revision ?? 0) + 1 } } })
  return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
   changed += observer.takeRecords().length
   observer.disconnect()
   resolve({ unchangedCatalog: workbenchSelectionCatalog(useAppStore.getState()) === catalog,
     unchangedRow: row === document.querySelector('[data-focus-workface-tab=ordinary-tab]') && changed === 0 })
  })))
 },
 restored: restoreLayout,
 async checkpoint() { await checkpointAgentOperations() }
}
if (window.__agentMentionsScene) {
 const at = Date.now() - 6 * 60_000, recap = '已核对发布清单，正在复查回滚步骤。'
 const state = useAppStore.getState(), key = JSON.stringify(['host', 'local', 'reading'])
 useAppStore.setState({
  agentNames: {...state.agentNames, reading:'发布核查', interrupted:'发布核查'},
  sessions:state.sessions.map(agent => ['reading', 'interrupted'].includes(agent.id) ? {...agent, label:'发布核查', semanticStatus:undefined} : agent),
  timelines: {...state.timelines, interrupted: {agentSessionId:'interrupted', revision:1, items:[]},
   reading: {agentSessionId:'reading', sourceHostId:'local', revision:1, items:[{id:'reading-recap', agentSessionId:'reading',
    kind:'assistant_message', source:'native-hook', status:'complete', createdAt:at, updatedAt:at, content:recap}]}},
  pinnedItems:{['focus:agents:' + JSON.stringify(['local', workspace.id])]:[key]}
 })
 window.agentMentionsProof = {at, recap, drafts:() => useAppStore.getState().agentComposerDrafts,
  promoteOther() {
   const current = useAppStore.getState(), at = Date.now(), id = 'interrupted'
   const scope = 'focus:agents:' + JSON.stringify(['local', workspace.id])
   useAppStore.setState({
    pinnedItems: {...current.pinnedItems, [scope]:[...current.pinnedItems[scope], JSON.stringify(['host', 'local', id])]},
    timelines: {...current.timelines, [id]:{agentSessionId:id, sourceHostId:'local', revision:2, items:[{id:'new-update', agentSessionId:id,
     kind:'assistant_message', source:'native-hook', status:'complete', createdAt:at, updatedAt:at, content:'部署回执已到。'}]}}
   })
  }
 }
}
if(window.__inlineRenameScene)prepareInlineRename({api,useAppStore})
if(window.__sourceConnectionScene)prepareSourceConnection({api,snapshot,opening,useAppStore})
if(window.__takeoverFeedbackScene)await prepareTakeoverFeedback({api,useAppStore,workspace,sessions,tab})
createRoot(document.getElementById('root')).render(createElement(App))
window.unifiedFocusProof={ready:true,holdNextCheck(){memberReadMode='pending'},failCheck(){for(const emit of sessionObservers)emit({type:'error',error:{code:'ORIGINAL_METADATA_READER_UNAVAILABLE',message:'The original metadata stream became unavailable while checking. Your saved work is kept.'}})},finishCheck(){memberReadMode='observed';for(const emit of sessionObservers)for(const observation of originalEvents())emit({type:'observation',observation})},sourceChecks(){return sourceChecks},memberCalls,foreignRuntime:'original-other-runtime',localName:sessions[0].label,foreignName:name,localReply,foreignReply:window.__originalForeignBody,foreignInput:window.__originalForeignInput,theme(appAppearance){updateThemeSelection({themeId:'graphite',appAppearance})},facts(){const state=useAppStore.getState();return{selected:state.selectedSpaceMount,source:state.mountedSpaceInputs[key],runs:state.sessions.map(s=>s.control.run),drafts:state.agentComposerDrafts,sourceRegions:snapshot.scope.regions.length}}}
