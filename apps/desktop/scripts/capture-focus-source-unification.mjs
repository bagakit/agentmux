import { browserSourceBuild } from '../../../packages/browser/scripts/source-build.mjs'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {createRequire} from 'node:module'
import {existsSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join,resolve,relative} from 'node:path'
import {pathToFileURL} from 'node:url'
import {runProbeProcess,listProbeProcesses} from './probe-process.mjs'

const root=resolve(import.meta.dirname,'../../..'),desktop=join(root,'apps/desktop')
assert.ok(process.argv[2]==='--evidence'&&process.argv[3]&&(process.argv.length===4||process.argv.length===5&&['--primary-only','--member-state','--unconfirmed','--source-recovery','--source-connection','--takeover-feedback','--task-layout','--addressing','--dense-map','--inline-rename','--agent-pins','--pin-spacing','--agent-mentions','--creation-relations','--card-relations','--fork-feedback','--card-recency','--workfaces'].includes(process.argv[4])),'Use --evidence <private evidence directory> [--primary-only|--member-state|--unconfirmed|--source-recovery|--source-connection|--takeover-feedback|--task-layout|--addressing|--dense-map|--inline-rename|--agent-pins|--pin-spacing|--agent-mentions|--creation-relations|--card-relations|--fork-feedback|--card-recency|--workfaces]')
const workfaces=process.argv[4]==='--workfaces', workfaceMutation=process.env.AGENTMUX_FOCUS_WORKFACE_MUTATION
assert.ok(!workfaces || !workfaceMutation || workfaceMutation==='first-region-only', 'Known Focus workface mutation')
const creationRelations=process.argv[4]==='--creation-relations', creationMutation=process.env.AGENTMUX_FOCUS_CREATION_MUTATION
const cardRelations=process.argv[4]==='--card-relations', cardRelationMutation=process.env.AGENTMUX_FOCUS_CARD_RELATION_MUTATION
assert.ok(!cardRelations || !cardRelationMutation || ['omit-return-arrow', 'detach-terminal', 'drop-route-reuse', 'dense-gutters', 'restore-middle-rail', 'short-arrow-approach', 'card-heading-flush'].includes(cardRelationMutation), 'Known Focus card relation mutation')
const forkFeedback=process.argv[4]==='--fork-feedback'
const cardRecency=process.argv[4]==='--card-recency', recencyMutation=process.env.AGENTMUX_FOCUS_RECENCY_MUTATION
assert.ok(!cardRecency || !recencyMutation || ['source-order', 'timeline-update-is-activity'].includes(recencyMutation), 'Known Focus recency mutation')
const denseMap=process.argv[4]==='--dense-map', addressing=denseMap||process.argv[4]==='--addressing'
const taskLayout=addressing||process.argv[4]==='--task-layout'||creationRelations||cardRelations||forkFeedback||cardRecency||workfaces,inlineRename=process.argv[4]==='--inline-rename'
const renameMutation = process.env.AGENTMUX_FOCUS_RENAME_MUTATION
assert.ok(!inlineRename || !renameMutation || ['hide-edit-body', 'separate-edit-actions'].includes(renameMutation), 'Known Focus rename mutation')
const mentions=process.argv[4]==='--agent-mentions'
const pinSpacing=process.argv[4]==='--pin-spacing'
const agentPins=pinSpacing||process.argv[4]==='--agent-pins', pinMutation=process.env.AGENTMUX_FOCUS_PIN_MUTATION
assert.ok(!agentPins || !pinMutation || ['unqualified-sid','unscoped-groups','omit-pin-menu','discard-pin-mode','identical-pin-glyphs','expand-ordinary-pin','discard-menu-choice','omit-priority-recap','full-width-pin-card','shortcuts-first','hide-pinned-heading','use-list-rows','duplicate-search-target','goal-in-heading','dense-pin-gutters','pin-independent-columns'].includes(pinMutation),'Known Focus Agent pin mutation')
assert.ok(!creationRelations || !creationMutation || ['omit-creation', 'ignore-route-obstacles', 'omit-creation-hover', 'same-direction-glyph', 'sideways-arrow-tangent', 'detach-creation-scroll', 'omit-related-paint', 'offset-ring-endpoint'].includes(creationMutation), 'Known Focus creation mutation')
const layoutMutation=process.env.AGENTMUX_FOCUS_LAYOUT_MUTATION
assert.ok(!taskLayout || !layoutMutation || ['omit-layout','hide-mandatory','repeat-result-idle','unqualified-subagents','omit-row-summary','expand-known-recovery','omit-detail-motion','ignore-interaction-range'].includes(layoutMutation),'Known Focus task layout mutation')
const sourceConnection=process.argv[4]==='--source-connection'
const sourceMutation=process.env.AGENTMUX_FOCUS_SOURCE_MUTATION
assert.ok(!sourceConnection || !sourceMutation || ['omit-location-issues','ignore-core-update-dismissal'].includes(sourceMutation),'Known Focus source mutation')
const takeoverFeedback=process.argv[4]==='--takeover-feedback',sourceRecovery=process.argv[4]==='--source-recovery',primaryOnly=process.argv[4]==='--primary-only',memberState=process.argv[4]==='--member-state',unconfirmed=process.argv[4]==='--unconfirmed'||sourceRecovery
const sourceOnly=mentions||taskLayout||inlineRename||agentPins||sourceRecovery||takeoverFeedback||sourceConnection
const evidence=resolve(process.argv[3]);await mkdir(evidence,{recursive:true})
const privateRoot=await mkdtemp(join(tmpdir(),'amux-focus-source-unification-')),fixture=join(desktop,'scripts/fixtures/focus-source-unification'),mainFixture=join(fixture,'main.cjs')
const require=createRequire(join(desktop,'package.json')), {build}=browserSourceBuild(createRequire(require.resolve('vite/package.json'))('esbuild'))
const hash=bytes=>createHash('sha256').update(bytes).digest('hex'),inputs=new Map(),transformations=[],logs=[]
const receipt={schema:'agentmux.focus-source-unification-scene.v1',framePolicy:forkFeedback?'fork-feedback':cardRelations?'card-relations':mentions?'agent-mentions':workfaces?'workfaces':cardRecency?'card-recency':creationRelations?'creation-relations':pinSpacing?'pin-spacing':agentPins?'agent-pins':denseMap?'dense-map':addressing?'focus-addressing':taskLayout?'task-layout':inlineRename?'inline-rename':sourceConnection?'source-connection':takeoverFeedback?'takeover-feedback':sourceRecovery?'source-recovery':unconfirmed?'unconfirmed-source':memberState?'source-member-state':primaryOnly?'source-primary-only':'all-scenes',capturedPass:false,captureOnly:true,aestheticReview:'not-performed',userAppRunRuntimeControlled:false,
  boundary:'Light Renderer-only actual App/Focus/Workbench/Stable/Store and installed Panel browser primary. Maintained typed preview API; only SessionPane PTY/Agent paint and unused Monaco painting leaves isolated. No Runtime/native simultaneous presentation, Writer, ordinary restart or user installation.'}
try{
  if(mentions)receipt.boundary='Actual App, SessionPane, AgentSessionComposer, NewTabSurface and rich text references. Private synthetic session and history observations, isolated terminal paint. No real submission or launch.'
  if(inlineRename)receipt.boundary='Actual App, Focus task card and list, ContextMenu, inline rename, original Store naming and revision projection. Only the name/storage transport and unrelated PTY paint are isolated. No user App, Session or storage is changed.'
  if(agentPins)receipt.boundary='Actual Focus Agent menus, pinned projection, filtering, original local and Source navigation plus the original UI preference writer and two private Electron processes. Native Session observations and PTY painting are controlled. No user App, Session or storage is changed.'
  if(pinSpacing)receipt.boundary='Actual Focus pin actions, wide and narrow placements, and exact relation terminals in one private Electron process. Native Session observations and PTY painting are controlled. No user App, Session or storage is changed.'
  if(taskLayout)receipt.boundary='Production Focus rows, layout preference and source reader in an isolated Electron app. Typed session observations and adjacent PTY paint are fixture inputs. Original UI preference projection, private workbench storage and hydration across two Electron processes.'
  if(denseMap)receipt.boundary='Actual Focus map and layout Worker, private Session and history inputs, isolated PTY painting. Original workbench preference, selection and unsent draft across two Electron processes.'
  if(forkFeedback)receipt.boundary='Actual Desktop Focus Cards and List, original operation reconciliation and hover details. Owner IO uses typed private preview leaves.'
  if(cardRelations)receipt.boundary='Actual Desktop Renderer and Focus selection, ticket menu and directed message geometry. A private preview supplies typed original plan, message and creation facts; no user App or Runtime is touched.'
  if(cardRecency)receipt.boundary='Actual Focus card order, filters and original tabs across two private Electron processes. The original timeline and transport observations are controlled input.'
  if(creationRelations)receipt.boundary='Production Focus Cards, Compact list, history source projection and search in two private Electron processes. The fixture supplies typed creation records and Native I/O. Actual workbench storage, preference and original workface hydration are exercised.'
  if(takeoverFeedback)receipt.boundary='Actual App, ordinary Focus card, Region header, operation feedback, cancellation parser, existing Stop confirmation and Store persist/checkpoint/rehydration. Typed preview original-owner IO and Core graph observation, recorded writer admission after hydration, and PTY painting only. No user App/Run, Native writer durability, Core fencing or Provider recovery claim.'
  const packageRoots = { core:join(root,'packages/core'), demand:join(root,'packages/demand'), host:join(root,'apps/host') }
  const sourceExports = new Map(sourceOnly ? await Promise.all(Object.entries(packageRoots).map(async ([name, directory]) => [
    `@agentmux/${name}`, JSON.parse(await readFile(join(directory, 'package.json'), 'utf8')).exports
  ])) : [])
  const packageSources = {name:'current-agentmux-package-sources',setup(builder){
    if(sourceOnly)builder.onResolve({filter:/^@agentmux\/(?:core|demand|host)(?:\/|$)/},args=>{
      const name=args.path.split('/')[1], prefix=`@agentmux/${name}`, declared=sourceExports.get(prefix)
      const key='.'+args.path.slice(prefix.length)
      const match=Object.keys(declared).find(entry=>entry===key||entry.includes('*')&&key.startsWith(entry.split('*')[0])&&key.endsWith(entry.split('*')[1]))
      assert.ok(match,'Declared original package export '+args.path)
      const declaration=declared[match],target=typeof declaration==='string'?declaration:declaration.browser??declaration.import
      const suffix=match.includes('*')?key.slice(match.split('*')[0].length,key.length-match.split('*')[1].length):''
      const path=join(packageRoots[name],target.replace('*',suffix).replace(/^\.\/dist\/(?:src\/)?/,'./src/').replace(/\.js$/,'.ts'))
      assert.ok(existsSync(path),'Current original package source '+args.path)
      return{path}
    })
  }}
  let reader=join(root,'packages/core/dist/conversation-reader.js')
  if(sourceOnly){
    reader=join(privateRoot,'conversation-reader.mjs')
    const sourceReader=await build({absWorkingDir:root,entryPoints:[join(root,'packages/core/src/conversation-reader.ts')],outfile:reader,bundle:true,platform:'node',format:'esm',target:'node22',metafile:true,plugins:[packageSources],logLevel:'silent',banner:{js:"import{createRequire as recoveryRequire}from'node:module';const require=recoveryRequire(import.meta.url);"}})
    for(const file of Object.keys(sourceReader.metafile.inputs)){const path=resolve(root,file);if(!path.includes('/node_modules/'))inputs.set(path,hash(await readFile(path)))}
    receipt.readerPolicy='Current Core bounded reader, Demand and Desktop product sources; installed dependencies are pinned by the loaded bundle.'
  }else{
    const freshness=spawnSync(process.execPath,['--experimental-strip-types','--input-type=module','-e',`const {assertWorkspaceDistBuiltFromCurrentSource}=await import(${JSON.stringify(pathToFileURL(join(root,'vitest.dist-freshness.ts')).href)});await assertWorkspaceDistBuiltFromCurrentSource(${JSON.stringify(root)});`],{cwd:root,encoding:'utf8'})
    await writeFile(join(evidence,'freshness.log'),freshness.stdout+freshness.stderr);assert.equal(freshness.status,0,'Original public freshness guard')
  }
  const { ConversationReaderState, readAgentConversation } = await import(pathToFileURL(reader))
  const originalConversationState = new ConversationReaderState(), foreignBody='远端原始核查记录已返回，继续核对原设备上的分析结果。', foreignInput='请核对原设备上的分析数据，并保留这条原始输入。', sid='working', nativeSource={providerId:'codex',nativeSessionId:'original-foreign-native'}
  let originalConversationPage
  try { originalConversationPage=await readAgentConversation({hostId:'local',agentSessionId:sid,limit:3,maxBytes:65536,processDetails:'deferred'}, {
    state:originalConversationState,descriptor:{hostId:'local',agentSessionId:sid,state:'active',history:{providerId:'codex',nativeHandle:{kind:'provider',providerId:'codex',sessionId:nativeSource.nativeSessionId}}},
    captured:async()=>{throw Object.assign(Error('No captured source'),{code:'AGENT_CONVERSATION_SOURCE_UNAVAILABLE'})},nativeCheckpoint:async()=>({agentSessionId:sid,source:nativeSource,cursor:'0'}),
    nativePage:async()=>({agentSessionId:sid,source:nativeSource,items:[{id:'original-request',kind:'user-message',contentParts:[{kind:'text',text:foreignInput}],startedAt:Date.now()-2000},{id:'original-response',kind:'assistant-message',contentParts:[{kind:'text',text:foreignBody}],startedAt:Date.now()-1000}],nextCursor:null}),
    nativeChanges:async()=>{throw Error('Unused source continuation')},nativeRecord:async()=>{throw Error('Unused source record')}
  }) } finally { originalConversationState.dispose() }
  assert.equal(originalConversationPage.window.complete,true);assert.ok(originalConversationPage.items.length>0)
  receipt.previewConversation={owner:'Actual Core bounded reader with controlled native leaf',sha256:hash(JSON.stringify(originalConversationPage)),complete:true,items:originalConversationPage.items.length}
  const observe={name:'actual-app-focus-source-and-paint-leaf',setup(builder){
    builder.onResolve({filter:/\?url$/},args=>({path:createRequire(args.importer).resolve(args.path.slice(0,-4)),namespace:'actual-url'}))
    builder.onLoad({filter:/.*/,namespace:'actual-url'},async args=>{const bytes=await readFile(args.path),name='asset-'+hash(bytes).slice(0,12)+'.mjs';await writeFile(join(privateRoot,'out',name),bytes);return{contents:`export default new URL('./${name}',import.meta.url).href`,loader:'js'}})
    builder.onResolve({filter:/\?worker$/},args=>({path:createRequire(args.importer).resolve(args.path.slice(0,-7)),namespace:'actual-worker'}))
    builder.onLoad({filter:/.*/,namespace:'actual-worker'},async args=>{
      const name='worker-'+hash(args.path).slice(0,12)+'.js'
      await build({absWorkingDir:root,entryPoints:[args.path],outfile:join(privateRoot,'out',name),bundle:true,format:'esm',platform:'browser',target:'esnext',logLevel:'silent'})
      return{contents:`export default class extends Worker {constructor(options){super(new URL('./${name}',import.meta.url),{...options,type:'module'})}}`,loader:'js'}
    })
    builder.onLoad({filter:/\.[cm]?[jt]sx?$/},async({path})=>{
    if(!path.startsWith(root+'/')||path.includes('/node_modules/'))return
    const source=await readFile(path,'utf8');inputs.set(path,hash(source));const component=path.slice(path.lastIndexOf('/')+1)
    if ((addressing || creationRelations) && component === 'use-collaboration-layout.ts') {
      const file = join(desktop, 'src/renderer/src/lib/collaboration-layout.worker.ts')
      const worker = await build({absWorkingDir:root,entryPoints:[file],bundle:true,format:'esm',platform:'browser',target:'es2022',write:false,logLevel:'silent'})
      const script = worker.outputFiles[0].text
      inputs.set(file, hash(await readFile(file)))
      receipt.compiledLayoutWorker = hash(script)
      const workerUrl = "new URL('./collaboration-layout.worker.ts', import.meta.url)"
      assert.equal(source.split(workerUrl).length, 2, 'One real Map layout worker entry')
      // The fixture loads from file://. Bundle the real worker at a same-origin URL.
      return {contents:`const fixtureLayoutURL = URL.createObjectURL(new Blob([${JSON.stringify(script)}], { type: 'text/javascript' }))\n${source.replace(workerUrl, 'fixtureLayoutURL')}`,loader:'ts'}
    }
    if (cardRelations && component === 'focus-card-link-path.ts') {
      const anchor = 'const starts = ports(input.from, bidirectional)'
      assert.equal(source.split(anchor).length, 2, 'One actual Cards route calculation entry')
      let code = source.replace(anchor, 'window.__focusRouteCalls = (window.__focusRouteCalls ?? 0) + 1\n  ' + anchor)
      transformations.push({path:relative(root,path),fixture:'route-count',sourceSHA256:hash(source),loadedSHA256:hash(code)})
      const mutations = {
        'restore-middle-rail': ['...rails.filter(rail => !gaps.some(([low, high]) => rail >= low && rail <= high))', '...rails'],
        'short-arrow-approach': ['join: arrowed ? outward(port, FOCUS_RELATION_ARROW_LENGTH) : port.tip', 'join: arrowed ? outward(port, 1) : port.tip'],
      }
      if (Object.hasOwn(mutations, cardRelationMutation)) {
        const [original, replacement] = mutations[cardRelationMutation]
        assert.equal(code.split(original).length, 2, 'One Focus route mutation site')
        const mutated = code.replace(original, replacement)
        transformations.push({path:relative(root,path),mutation:cardRelationMutation,sourceSHA256:hash(code),loadedSHA256:hash(mutated)})
        code = mutated
      }
      return {contents:code,loader:'ts'}
    }
    if (cardRelations && (cardRelationMutation === 'drop-route-reuse'
      ? component === 'focus-card-link-layout.ts'
      : ['omit-return-arrow', 'detach-terminal'].includes(cardRelationMutation) && component === 'FocusCardConnections.tsx')) {
      const anchors = {
        'omit-return-arrow': ['markerStart={hasReturnArrow(edge) ? `url(#${arrow})` : undefined}', 'markerStart={undefined}'],
        'detach-terminal': ['d={edge.terminals}', 'd={`M 0 0 L 10 10 ${edge.terminals}`}'],
        'drop-route-reuse': ['if (previous?.input === input)', 'if (previous && false)'],
      }
      const [original, replacement] = anchors[cardRelationMutation]
      assert.equal(source.split(original).length, 2, 'One original relation behavior for the mutation')
      const code = source.replace(original, replacement)
      transformations.push({path:relative(root,path),mutation:cardRelationMutation,sourceSHA256:hash(source),loadedSHA256:hash(code)})
      return {contents:code,loader:component.endsWith('.tsx')?'tsx':'ts'}
    }
    if(cardRecency && (recencyMutation==='source-order' && component==='use-focus-card-order.ts' ||
      recencyMutation==='timeline-update-is-activity' && component==='agent-time.ts')){
      const target=recencyMutation==='source-order'
        ? 'return (second?.at ?? 0) - (first?.at ?? 0)'
        : 'const taskAt = nativeTaskTime(item, now)'
      const replacement=recencyMutation==='source-order'
        ? 'return 0'
        : "const taskAt = item.kind !== 'lifecycle' ? item.updatedAt : nativeTaskTime(item, now)"
      assert.equal(source.split(target).length,2,'Unique original recency owner')
      const code=source.replace(target,replacement)
      transformations.push({path:relative(root,path),mutation:recencyMutation,sourceSHA256:hash(source),loadedSHA256:hash(code)})
      return {contents:code,loader:'ts'}
    }
    if(workfaces && workfaceMutation==='first-region-only' && component==='focus-workfaces.ts'){
      const target='const regions = tab.regionIds.flatMap(regionId => {'
      assert.equal(source.split(target).length,2,'One original full region membership projection')
      const code=source.replace(target,'const regions = tab.regionIds.slice(0, 1).flatMap(regionId => {')
      transformations.push({path:relative(root,path),mutation:workfaceMutation,sourceSHA256:hash(source),loadedSHA256:hash(code)})
      return {contents:code,loader:'ts'}
    }
    if(creationRelations && creationMutation==='omit-creation' && component==='focus-agent-creations.ts'){
      const target='agentCreationIndex(sources, {'
      assert.equal(source.split(target).length,2,'One original creation observation')
      const code=source.replace(target,'agentCreationIndex([], {')
      transformations.push({path:relative(root,path),mutation:creationMutation,sourceSHA256:hash(source),loadedSHA256:hash(code)})
      return {contents:code,loader:'ts'}
    }
    if(creationRelations && creationMutation==='same-direction-glyph' && component==='FocusCardConnections.tsx'){
      const target="semanticIconComponent('object.agent-created-others')"
      assert.equal(source.split(target).length,2,'One product outgoing relationship glyph')
      const code=source.replace(target,"semanticIconComponent('object.agent-creation')")
      transformations.push({path:relative(root,path),mutation:creationMutation,sourceSHA256:hash(source),loadedSHA256:hash(code)})
      return {contents:code,loader:'tsx'}
    }
    if(creationRelations && creationMutation==='omit-creation-hover' && component==='FocusCardConnections.tsx'){
      const target='candidate => candidate.path.isPointInStroke(point)'
      assert.equal(source.split(target).length,2,'One product creation line hover hit test')
      const code=source.replace(target,'() => false')
      transformations.push({path:relative(root,path),mutation:creationMutation,sourceSHA256:hash(source),loadedSHA256:hash(code)})
      return {contents:code,loader:'tsx'}
    }
    if(creationRelations && creationMutation==='ignore-route-obstacles' && component==='focus-card-link-path.ts'){
      const target='for (const box of content) overlap += step * insideFraction(previous, point, box) * 6'
      assert.equal(source.split(target).length,2,'One priority for protected text along the curve')
      const code=source.replace(target,'void content')
      transformations.push({path:relative(root,path),mutation:creationMutation,sourceSHA256:hash(source),loadedSHA256:hash(code)})
      return {contents:code,loader:'ts'}
    }
    if(creationRelations && creationMutation==='sideways-arrow-tangent' && component==='focus-card-link-path.ts'){
      const target='join: arrowed ? outward(port, FOCUS_RELATION_ARROW_LENGTH) : port.tip'
      assert.equal(source.split(target).length,2,'One product arrow tangent')
      const code=source.replace(target,'join: arrowed ? outward({ tip: port.tip, normal: { x: port.normal.y, y: port.normal.x } }, FOCUS_RELATION_ARROW_LENGTH) : port.tip')
      transformations.push({path:relative(root,path),mutation:creationMutation,sourceSHA256:hash(source),loadedSHA256:hash(code)})
      return {contents:code,loader:'ts'}
    }
    if(creationRelations && creationMutation==='offset-ring-endpoint' && component==='focus-card-link-path.ts'){
      const target='badgePort(badge, side, radius)'
      assert.equal(source.split(target).length,2,'All actual ring ports share their painted radius')
      const code=source.replace(target,'badgePort(badge, side, radius + 3)')
      transformations.push({path:relative(root,path),mutation:creationMutation,sourceSHA256:hash(source),loadedSHA256:hash(code)})
      return {contents:code,loader:'ts'}
    }
    if(taskLayout && layoutMutation==='ignore-interaction-range' && component==='GlobalFocusSurface.tsx'){
      const target='if (!interactionAt || interactionAt + interactionDuration < now) return false'
      assert.equal(source.split(target).length,2,'One observed interaction matching decision')
      const code=source.replace(target,'if (false) return false')
      transformations.push({path:relative(root,path),mutation:layoutMutation,sourceSHA256:hash(source),loadedSHA256:hash(code)})
      return {contents:code,loader:'tsx'}
    }
    if(taskLayout && ['hide-mandatory','repeat-result-idle','omit-row-summary','expand-known-recovery'].includes(layoutMutation) && component==='FocusTaskListContent.tsx'){
      const target=layoutMutation==='omit-row-summary'?'const summary = listWorkDetail(context)':layoutMutation==='expand-known-recovery'?"const inlineRecovery = context.bucket === 'idle' && context.processState === 'interrupted'":"const showStatus = context.bucket !== 'results' && !inlineStatus && mandatoryAgentContextDetails(context, 'card')"
      assert.equal(source.split(target).length,2,'One owning task row visibility decision')
      const replacement=layoutMutation==='omit-row-summary'?'const summary = undefined':layoutMutation==='expand-known-recovery'?'const inlineRecovery = false':layoutMutation==='hide-mandatory'?'const showStatus = false':"const showStatus = !inlineStatus && mandatoryAgentContextDetails(context, 'card')"
      const code=source.replace(target,replacement)
      transformations.push({path:relative(root,path),mutation:layoutMutation,sourceSHA256:hash(source),loadedSHA256:hash(code)})
      return {contents:code,loader:'tsx'}
    }
    if(taskLayout && layoutMutation==='unqualified-subagents' && component==='agent-observation.ts'){
      const exactRun=' && roster.run.runId === session.control.run.runId'
      assert.equal(source.split(exactRun).length,2,'One original Run match in subagent observation')
      const code=source.replace(exactRun,'')
      transformations.push({path:relative(root,path),mutation:layoutMutation,sourceSHA256:hash(source),loadedSHA256:hash(code)})
      return {contents:code,loader:'ts'}
    }
    if(agentPins && pinMutation==='unqualified-sid' && component==='focus-agent-pins.ts'){
      const originalSource="JSON.stringify(['runtime', identity.runtimeId, identity.agentSessionId])"
      const originalHost="JSON.stringify(['host', control.hostId, control.agentSessionId])"
      assert.equal(source.split(originalSource).length,2,'One qualified Source pin key')
      assert.equal(source.split(originalHost).length,2,'One qualified local pin key')
      const code=source.replace(originalSource,"JSON.stringify(['agent', identity.agentSessionId])")
        .replace(originalHost,"JSON.stringify(['agent', control.agentSessionId])")
      transformations.push({path:relative(root,path),mutation:pinMutation,sourceSHA256:hash(source),loadedSHA256:hash(code)})
      return {contents:code,loader:'ts'}
    }
    if(agentPins && pinMutation==='unscoped-groups' && component==='focus-agent-pins.ts'){
      const target='export const focusAgentPinScope = (group: string) => \u0060${FOCUS_AGENT_PIN_SCOPE}:${group}\u0060'
      assert.equal(source.split(target).length,2,'One group scope owns saved Focus pins')
      const code=source.replace(target,'export const focusAgentPinScope = (_group: string) => FOCUS_AGENT_PIN_SCOPE')
      transformations.push({path:relative(root,path),mutation:pinMutation,sourceSHA256:hash(source),loadedSHA256:hash(code)})
      return {contents:code,loader:'ts'}
    }
    if (agentPins && pinMutation === 'identical-pin-glyphs' && component === 'icon-catalog.ts') {
      const target = "glyph: 'coiled-dragon-pin'"
      assert.equal(source.split(target).length, 2, 'The original pin-only glyph has one catalog mapping')
      const code = source.replace(target, "glyph: 'pin'")
      transformations.push({ path: relative(root, path), mutation: pinMutation, sourceSHA256: hash(source), loadedSHA256: hash(code) })
      return { contents: code, loader: 'ts' }
    }
    if (agentPins && (['hide-pinned-heading','use-list-rows'].includes(pinMutation) && component === 'FocusPinnedAgents.tsx' ||
      pinMutation === 'shortcuts-first' && component === 'focus-agent-pins.ts')) {
      const variants = {
        'hide-pinned-heading': ['label="Pinned"', 'label=""'],
        'shortcuts-first': ['entries.concat(shortcuts)', 'shortcuts.concat(entries)'],
        'use-list-rows': ['<FocusContextCards {...cards}', '<FocusContextCards {...cards} list'],
      }
      const [target, replacement] = variants[pinMutation]
      assert.equal(source.split(target).length, 2, 'The mutation reaches the shared Pinned card projection')
      const code = source.replace(target, replacement)
      transformations.push({ path: relative(root, path), mutation: pinMutation, sourceSHA256: hash(source), loadedSHA256: hash(code) })
      return { contents: code, loader: component.endsWith('.tsx') ? 'tsx' : 'ts' }
    }
    if (agentPins && pinMutation === 'discard-menu-choice' && component === 'FocusContextMenu.tsx') {
      const target = 'setFocusAgentPinMode(group, pinKey, value)'
      assert.equal(source.split(target).length, 2, 'The menu sends the explicitly chosen mode to the preference owner')
      const code = source.replace(target, "setFocusAgentPinMode(group, pinKey, 'pinned-only')")
      transformations.push({ path: relative(root, path), mutation: pinMutation, sourceSHA256: hash(source), loadedSHA256: hash(code) })
      return { contents: code, loader: 'tsx' }
    }
    if (agentPins && pinMutation === 'expand-ordinary-pin' && component === 'FocusContextCards.tsx') {
      const target = 'compact={shortcut}'
      assert.equal(source.split(target).length, 2, 'The card body passes its placement density to the shared row')
      const code = source.replace(target, 'compact={false}')
      transformations.push({ path: relative(root, path), mutation: pinMutation, sourceSHA256: hash(source), loadedSHA256: hash(code) })
      return { contents: code, loader: 'tsx' }
    }
    if (agentPins && pinMutation === 'duplicate-search-target' && component === 'FocusContextCards.tsx') {
      const target = 'const primary = !shortcut'
      assert.equal(source.split(target).length, 2, 'One owner assigns the primary search and reveal occurrence')
      const code = source.replace(target, 'const primary = true')
      transformations.push({ path: relative(root, path), mutation: pinMutation, sourceSHA256: hash(source), loadedSHA256: hash(code) })
      return { contents: code, loader: 'tsx' }
    }
    if (agentPins && pinMutation === 'goal-in-heading' && component === 'FocusContextRow.tsx') {
      const target = 'metadata={rename ? undefined : age}'
      assert.equal(source.split(target).length, 2, 'One full-card slot owns the original activity clock')
      const code = source.replace(target, 'metadata={rename ? undefined : <>{age}{goalLinks ? <span>{goalLinks.confirmedCount}</span> : null}</>}')
      transformations.push({ path: relative(root, path), mutation: pinMutation, sourceSHA256: hash(source), loadedSHA256: hash(code) })
      return { contents: code, loader: 'tsx' }
    }
    if (agentPins && pinMutation === 'discard-pin-mode' && component === 'focus-agent-pins.ts') {
      const target = "return mode === 'pinned-only' ? ONLY + key : key"
      assert.equal(source.split(target).length, 2, 'One writer encodes the chosen pin placement')
      const code = source.replace(target, 'return key')
      transformations.push({ path: relative(root, path), mutation: pinMutation, sourceSHA256: hash(source), loadedSHA256: hash(code) })
      return { contents: code, loader: 'ts' }
    }
    if(agentPins && pinMutation==='omit-pin-menu' && component==='FocusContextRow.tsx'){
      const target='onOpenChange={setMenuOpen}'
      assert.equal(source.split(target).length,2,'One pinned Agent menu opener')
      const code=source.replace(target,'onOpenChange={pinControl ? () => {} : setMenuOpen}')
      transformations.push({path:relative(root,path),mutation:pinMutation,sourceSHA256:hash(source),loadedSHA256:hash(code)})
      return {contents:code,loader:'tsx'}
    }
    if(sourceConnection && sourceMutation==='omit-location-issues' && component==='GlobalFocusSurface.tsx'){
      const target='locationIssues={sourceFacts.issues}'
      assert.equal(source.split(target).length,2,'One handoff to the source disclosure')
      const code=source.replace(target,'locationIssues={[]}')
      transformations.push({path:relative(root,path),mutation:sourceMutation,sourceSHA256:hash(source),loadedSHA256:hash(code)})
      return {contents:code,loader:'tsx'}
    }
    if(sourceConnection && sourceMutation==='ignore-core-update-dismissal' && component==='FocusSourceStatus.tsx'){
      const target='acknowledge(unread)'
      assert.equal(source.split(target).length,2,'One explicit acknowledgement for the Core update hint')
      const code=source.replace(target,'void unread')
      transformations.push({path:relative(root,path),mutation:sourceMutation,sourceSHA256:hash(source),loadedSHA256:hash(code)})
      return {contents:code,loader:'tsx'}
    }
    if((taskLayout || inlineRename || agentPins || mentions) && component==='store.ts'){
      let code=source
      if(taskLayout && layoutMutation==='omit-layout'){
        const target='focusTaskLayout: state.focusTaskLayout'
        assert.equal(source.split(target).length,2,'One actual persisted task layout field')
        code=code.replace(target,"focusTaskLayout: 'cards'")
      }
      code+='\n;globalThis.__taskLayoutAdmitWriter=openPersistWrites;'
      transformations.push({path:relative(root,path),isolated:'Admit the private fixture writer after its original hydration',mutation:taskLayout&&layoutMutation==='omit-layout'?layoutMutation:null,sourceSHA256:hash(source),loadedSHA256:hash(code)})
      return {contents:code,loader:'ts'}
    }
    if(takeoverFeedback&&component==='store.ts'){
      const original='return coreSpatialPersistence?.current?.graph ?? null'
      assert.ok(source.includes(original),'Original Core observation read')
      const code=source.replace(original,'return globalThis.__feedbackSpatialGraph ?? null')+'\n;globalThis.__feedbackAdmitWriter=()=>openPersistWrites();'
      transformations.push({path:relative(root,path),isolated:'Capture admits the real local user-document writer after hydration; only the Core spatial read leaf is controlled. Original serializer, merge, checkpoint and all operation/navigation logic remain loaded.',sourceSHA256:hash(source),loadedSHA256:hash(code)})
      return{contents:code,loader:'ts'}
    }
    if(!mentions && component==='SessionPane.tsx'){
      let code=`import {createElement as h,useEffect} from 'react';import{useAppStore}from ${JSON.stringify(join(desktop,'src/renderer/src/store.ts'))};export function SessionPane({sessionId,linkOrigin}){const key=linkOrigin.tabId+'/'+linkOrigin.regionId;useEffect(()=>{window.presentationLeaves.mounts.push(key);return()=>window.presentationLeaves.unmounts.push(key)},[key]);const draft=useAppStore(s=>s.agentComposerDrafts[sessionId]??'');return h('section',{'data-fixture-session':sessionId,'data-owner-tab':linkOrigin.tabId,'data-owner-region':linkOrigin.regionId,style:{display:'flex',flexDirection:'column',height:'100%',minHeight:0,padding:'16px',gap:'12px'}},h('small',{style:{color:'var(--text-muted)'}},'Isolated PTY painting · '+linkOrigin.regionId),h('strong',null,'Original Agent work surface'),h('textarea',{'aria-label':'Original draft '+key,value:draft,readOnly:true,style:{width:'100%',flex:1,minHeight:'80px',resize:'none'}}))}`
      if(takeoverFeedback){
        code=code.replace("import{useAppStore}","import{AgentRegionHeader}from "+JSON.stringify(join(desktop,'src/renderer/src/components/AgentRegionHeader.tsx'))+";import{regionExecutionHost}from "+JSON.stringify(join(desktop,'src/renderer/src/lib/region-execution-host.ts'))+";import{useAppStore}")
        code=code.replace("h('small',{style:{color:'var(--text-muted)'}},'Isolated PTY painting · '+linkOrigin.regionId)","h(AgentRegionHeader,{name:useAppStore.getState().agentNames[sessionId]??sessionId,executorLabel:'Codex',sessionId,sessionKind:'agent',executionHost:regionExecutionHost(useAppStore.getState().sessions.find(s=>s.id===sessionId)),regionId:linkOrigin.regionId,readOnly:false,onHistory:undefined})")
      }
      transformations.push({path:relative(root,path),isolated:'PTY/Agent painting only',sourceSHA256:hash(source),loadedSHA256:hash(code)})
      return{contents:code,loader:'js'}
    }
    if(component==='TerminalView.tsx'){
      const code=`import {createElement as h} from 'react';export function TerminalView({session}){return h('pre',{'data-fixture-source-terminal':session.id,style:{padding:'16px',fontFamily:'monospace',fontSize:'12px',lineHeight:1.6,whiteSpace:'pre-wrap'}},'Codex\\n\\n> 继续核查原设备上的分析结果\\n\\n原终端内容与输入保持在这个工作面。')}`
      transformations.push({path:relative(root,path),isolated:'Source terminal Native painting only; actual workface, Composer and source target retained',sourceSHA256:hash(source),loadedSHA256:hash(code)})
      return{contents:code,loader:'js'}
    }
    if(component==='EditorPane.tsx'||component==='GitBranchDiffPane.tsx'){
      const code=`export function ${component.slice(0,-4)}(){return null}`
      transformations.push({path:relative(root,path),isolated:'Unused Monaco painting; no file Region in this scene',sourceSHA256:hash(source),loadedSHA256:hash(code)})
      return{contents:code,loader:'js'}
    }
    return{contents:source,loader:path.endsWith('tsx')?'tsx':path.endsWith('ts')?'ts':'js'}
  });builder.onLoad({filter:/\.css$/},async({path})=>{
    if(!path.startsWith(root+'/')||path.includes('/node_modules/'))return
    const source=await readFile(path,'utf8'); inputs.set(path,hash(source))
    if (cardRelations && cardRelationMutation === 'card-heading-flush' && path.endsWith('/styles/focus-project-lanes.css')) {
      const original = '--focus-card-heading-gap: var(--sp-2);'
      assert.equal(source.split(original).length, 2, 'One Cards heading gap')
      const code = source.replace(original, '--focus-card-heading-gap: 0px;')
      transformations.push({path:relative(root,path),mutation:cardRelationMutation,sourceSHA256:hash(source),loadedSHA256:hash(code)})
      return { contents: code, loader: 'css' }
    }
    if (path.endsWith('/styles/focus-project-lanes.css') && (cardRelations && cardRelationMutation === 'dense-gutters' || agentPins && pinMutation === 'dense-pin-gutters')) {
      const selector = '.focus-agent-pins > .focus-context-group__cards'
      const original = selector + ' {\n  gap: var(--focus-card-gap, var(--sp-3));'
      assert.equal(source.split(original).length, 2, 'One original Cards and Pinned routing gap')
      const broken = agentPins ? original.replace(selector, '.focus-agent-pins > .unused-gap') : original.replace('var(--focus-card-gap, var(--sp-3))', 'var(--sp-1)')
      const code = source.replace(original, broken)
      transformations.push({path:relative(root,path),mutation:agentPins ? pinMutation : cardRelationMutation,sourceSHA256:hash(source),loadedSHA256:hash(code)})
      return { contents: code, loader: 'css' }
    }
    if (agentPins && pinMutation === 'pin-independent-columns' && path.endsWith('/styles/focus.css')) {
      const original = 'flex: 0 1 var(--focus-pin-card-width, clamp(200px, 33%, 320px));'
      assert.equal(source.split(original).length, 2, 'One measured width for complete Pins')
      const code = source.replace(original, 'flex: 0 1 clamp(200px, 33%, 320px);')
      transformations.push({path:relative(root,path),mutation:pinMutation,sourceSHA256:hash(source),loadedSHA256:hash(code)})
      return { contents: code, loader: 'css' }
    }
    if (agentPins && ['full-width-pin-card','omit-priority-recap'].includes(pinMutation) && path.endsWith('/styles/focus.css')) {
      const broken = pinMutation === 'full-width-pin-card'
        ? '.focus-agent-pins .focus-context-card[data-pin-mode="pinned-only"] { flex-basis: 100%; }'
        : '.focus-agent-pins [data-pin-mode="pinned-only"] .focus-context__recap { display: none; }'
      const code = source + '\n' + broken
      transformations.push({ path: relative(root, path), mutation: pinMutation, sourceSHA256: hash(source), loadedSHA256: hash(code) })
      return { contents: code, loader: 'css' }
    }
    if(creationRelations && creationMutation==='detach-creation-scroll' && path.endsWith('/styles/focus-project-lanes.css')){
      const target=/(\.focus-project-lanes__rows\s*\{[^}]*?\bposition:\s*)relative;/gu
      assert.equal([...source.matchAll(target)].length,1,'One creation scroll coordinate owner')
      const code=source.replace(target,'$1static;')
      transformations.push({path:relative(root,path),mutation:creationMutation,sourceSHA256:hash(source),loadedSHA256:hash(code)})
      return{contents:code,loader:'css'}
    }
    if (inlineRename && renameMutation && path.endsWith('/styles/focus-context.css')) {
      const broken = renameMutation === 'hide-edit-body'
        ? '.focus-context--renaming .focus-context__detail { visibility: hidden !important; }'
        : '.focus-context--renaming :is(button[aria-label="Save name"], button[aria-label="Cancel rename"]) { transform: translateY(125%) !important; }'
      const code = source + '\n' + broken
      transformations.push({ path: relative(root, path), mutation: renameMutation, sourceSHA256: hash(source), loadedSHA256: hash(code) })
      return { contents: code, loader: 'css' }
    }
    if(creationRelations && creationMutation==='omit-related-paint' && path.endsWith('/styles/focus-context.css')){
      const target=/\.focus-context-card\[data-focus-card-key\]\[data-focus-creation-related\] \{[^}]+\}/g
      assert.equal([...source.matchAll(target)].length,1,'One actual relationship paint rule')
      const code=source.replace(target,'')
      transformations.push({path:relative(root,path),mutation:creationMutation,sourceSHA256:hash(source),loadedSHA256:hash(code)})
      return{contents:code,loader:'css'}
    }
    if(taskLayout && layoutMutation==='omit-detail-motion' && path.endsWith('/styles/focus-toolbar.css')){
      const target='transition: opacity 180ms var(--ease-enter), transform 180ms var(--ease-enter);'
      assert.equal(source.split(target).length,2,'One actual Focus History disclosure transition')
      const code=source.replace(target,'transition: none;')
      transformations.push({path:relative(root,path),mutation:layoutMutation,sourceSHA256:hash(source),loadedSHA256:hash(code)})
      return{contents:code,loader:'css'}
    }
    return{contents:source,loader:'css'}
  })}}
  for(const file of ['main.cjs','entry.mjs',...(taskLayout||inlineRename||agentPins?['task-layout-controls.cjs']:[]),...(agentPins?['agent-pins.cjs']:mentions?['agent-mentions.cjs']:[]),...(cardRelations||creationRelations?['card-arrow.cjs']:[]),...(forkFeedback?['fork-feedback.cjs']:cardRelations?['card-relations.cjs','card-relations.mjs']:creationRelations?['creation-relations.cjs']:cardRecency?['card-recency.cjs']:workfaces?['workfaces.cjs']:denseMap?['dense-map.cjs','dense-map.mjs']:taskLayout?['task-layout-main.cjs']:[]),...(inlineRename?['inline-rename.mjs','inline-rename-main.cjs']:[]),...(takeoverFeedback?['feedback.mjs','feedback-main.cjs']:[]),...(sourceConnection?['connection.mjs','connection-main.cjs']:[])])inputs.set(join(fixture,file),hash(await readFile(join(fixture,file))))
  inputs.set(mainFixture,hash(await readFile(mainFixture)))
  inputs.set(new URL(import.meta.url).pathname,hash(await readFile(new URL(import.meta.url))))
  const out=join(privateRoot,'out');await mkdir(out)
  const renderer=join(out,'app.js')
  const buildResult=await build({entryPoints:[join(fixture,'entry.mjs')],outfile:renderer,bundle:true,platform:'browser',format:'esm',conditions:['production'],target:'es2022',jsx:'automatic',metafile:true,minify:workfaces,plugins:[packageSources,observe],logLevel:'silent',
    define:{__AGENTMUX_WEB_PREVIEW__:'true','process.env.NODE_ENV':'"production"'},loader:{'.webp':'file','.avif':'file','.gif':'file','.jpg':'file','.png':'file','.svg':'file','.woff2':'file','.woff':'file','.ttf':'file'}})
  receipt.metafile={inputCount:Object.keys(buildResult.metafile.inputs).length,outputs:Object.fromEntries(Object.entries(buildResult.metafile.outputs).map(([name,value])=>[relative(privateRoot,resolve(root,name)),{bytes:value.bytes}])),sha256:hash(JSON.stringify(buildResult.metafile))};receipt.inputs=Object.fromEntries([...inputs].map(([path,sha])=>[relative(root,path),sha]));receipt.transformations=transformations
  for(const suffix of ['App.tsx','GlobalFocusSurface.tsx','WorkspaceWorkbench.tsx','StableWorkbenchView.tsx','store.ts','focus-tab-projection.ts','agent-focus.ts'])assert.ok([...inputs.keys()].some(path=>path.endsWith('/'+suffix)),'Actual loaded '+suffix)
  if(denseMap)for(const suffix of ['AgentCollaborationMap.tsx','AgentCollaborationGraph.tsx','CollaborationMinimap.tsx','collaboration-layout.worker.ts'])assert.ok([...inputs.keys()].some(path=>path.endsWith('/'+suffix)),'Actual dense map consumer loaded '+suffix)
  if(workfaces)for(const suffix of ['FocusWorkfaces.tsx','focus-workfaces.ts'])assert.ok([...inputs.keys()].some(path=>path.endsWith('/'+suffix)),'Actual workface consumer loaded '+suffix)
  if(cardRecency)for(const suffix of ['agent-time.ts','use-focus-card-order.ts'])assert.ok([...inputs.keys()].some(path=>path.endsWith('/'+suffix)),'Actual recency consumer loaded '+suffix)
  if(cardRelations && cardRelationMutation)assert.equal(transformations.filter(change=>change.mutation===cardRelationMutation).length,1,'The actual renderer loads the requested card relation mutation once')
  if(mentions)for(const suffix of ['AgentSessionComposer.tsx','NewTabSurface.tsx','ComposerCompletionEditor.tsx','agent-directory.ts','agent-directory-inputs.ts','use-composer-candidates.tsx'])assert.ok([...inputs.keys()].some(path=>path.endsWith('/'+suffix)),'Actual mention consumer loaded '+suffix)
  if (agentPins && pinMutation) assert.equal(transformations.filter(change => change.mutation === pinMutation).length, 1, 'The requested pin mutation was loaded exactly once')
  if(agentPins)for(const suffix of ['FocusContextCards.tsx','FocusContextCardBody.tsx','FocusContextRow.tsx','AgentContextContent.tsx','FocusContextMenu.tsx','FocusPinnedAgents.tsx','focus-agent-pins.ts'])assert.ok([...inputs.keys()].some(path=>path.endsWith('/'+suffix)),'Actual pin consumer loaded '+suffix)
  if(takeoverFeedback)for(const suffix of ['AgentOperationFeedback.tsx','AgentRegionHeader.tsx','session-takeover-cancellation.ts','agent-operation.ts'])assert.ok([...inputs.keys()].some(path=>path.endsWith('/'+suffix)),'Actual cancellation consumer loaded '+suffix)
  if(sourceRecovery)for(const suffix of ['FocusContextMenu.tsx','AgentMenuContent.tsx','AgentInformationReader.tsx','use-focus-sources.tsx'])assert.ok([...inputs.keys()].some(path=>path.endsWith('/'+suffix)),'Actual recovery consumer loaded '+suffix)
  const html=join(out,'index.html');await writeFile(html,'<!doctype html><html><meta charset="utf-8"><link rel="stylesheet" href="./app.css"><div id="root"></div><script>window.__denseMapScene='+JSON.stringify(denseMap)+';window.__focusAddressingScene='+JSON.stringify(addressing)+';window.__taskLayoutScene='+JSON.stringify(taskLayout)+';window.__focusWorkfaceScene='+JSON.stringify(workfaces)+';window.__focusCardRecencyScene='+JSON.stringify(cardRecency)+';window.__focusCreationScene='+JSON.stringify(creationRelations||cardRelations||addressing)+';window.__focusForkFeedbackScene='+JSON.stringify(forkFeedback)+';window.__focusCardRelationsScene='+JSON.stringify(cardRelations)+';window.__inlineRenameScene='+JSON.stringify(inlineRename)+';window.__agentMentionsScene='+JSON.stringify(mentions)+';window.__focusPinSpacingScene='+JSON.stringify(pinSpacing)+';window.__agentPinsScene='+JSON.stringify(agentPins)+';window.__sourceConnectionScene='+JSON.stringify(sourceConnection)+';window.__takeoverFeedbackScene='+JSON.stringify(takeoverFeedback)+';window.__unconfirmedScene='+JSON.stringify(unconfirmed)+';window.__memberStateScene='+JSON.stringify(memberState)+';window.__originalForeignConversation='+JSON.stringify(originalConversationPage)+';window.__originalForeignBody='+JSON.stringify(foreignBody)+';window.__originalForeignInput='+JSON.stringify(foreignInput)+'</script><script type="module" src="./app.js"></script></html>')
  receipt.compiled={renderer:hash(await readFile(renderer)),css:hash(await readFile(join(out,'app.css')))}
  const env={...process.env,AGENTMUX_DESKTOP_USER_DATA:join(privateRoot,'user-data'),AGENTMUX_RUNTIME_DIRECTORY:join(privateRoot,'runtime'),AGENTMUX_STATE_DIRECTORY:join(privateRoot,'state')};delete env.ELECTRON_RUN_AS_NODE
  receipt.process=await runProbeProcess(require('electron'),[mainFixture,html,privateRoot,evidence,...(forkFeedback?['--fork-feedback']:cardRelations?['--card-relations']:mentions?['--agent-mentions']:pinSpacing?['--pin-spacing']:agentPins?['--agent-pins']:creationRelations?['--creation-relations']:cardRecency?['--card-recency']:workfaces?['--workfaces']:denseMap?['--dense-map']:addressing?['--addressing']:taskLayout?['--task-layout']:inlineRename?['--inline-rename']:sourceConnection?['--source-connection']:takeoverFeedback?['--takeover-feedback']:sourceRecovery?['--source-recovery']:unconfirmed?['--unconfirmed']:memberState?['--member-state']:primaryOnly?['--primary-only']:[])],{temporaryRoot:privateRoot,cwd:root,env,timeoutMs:60000,onLine:line=>logs.push(line)})
  receipt.actual=JSON.parse(await readFile(join(evidence,'actual.json'),'utf8'))
  assert.equal(receipt.process.exitCode,0,receipt.actual.failure?.message);assert.equal(receipt.actual.passed,true)
  if((taskLayout&&!cardRelations&&!forkFeedback)||agentPins&&!pinSpacing){
    const restoredEvidence=join(evidence,'restored');await mkdir(restoredEvidence,{recursive:true})
    receipt.restoreProcess=await runProbeProcess(require('electron'),[mainFixture,html,privateRoot,restoredEvidence,agentPins?'--agent-pins-restore':creationRelations?'--creation-relations-restore':cardRecency?'--card-recency-restore':workfaces?'--workfaces-restore':denseMap?'--dense-map-restore':addressing?'--addressing-restore':'--task-layout-restore'],{temporaryRoot:privateRoot,cwd:root,env,timeoutMs:60000,onLine:line=>logs.push(line)})
    const restored=JSON.parse(await readFile(join(restoredEvidence,'actual.json'),'utf8'))
    assert.equal(receipt.restoreProcess.exitCode,0,restored.failure?.message);assert.ok(restored.passed);assert.notEqual(restored.pid,receipt.actual.pid)
    assert.ok(restored.topology.tabs['ordinary-tab'] && restored.topology.drafts.working)
    assert.deepEqual(restored.topology,receipt.actual.topology,'Second process restores the same original Tabs, layouts and draft')
    if(addressing)assert.deepEqual(restored.selection,receipt.actual.selection,'Restart restores the original selected Region')
    receipt.restoration={firstPid:receipt.actual.pid,secondPid:restored.pid,layout:restored.layout,sameTopologyAndDrafts:true}
    if(agentPins){
      assert.deepEqual(restored.pins,receipt.actual.pins,'Second process restores both exact Agent pins and their order')
      assert.deepEqual(restored.placements, receipt.actual.placements, 'The restored board renders the same placements in the correct groups')
      receipt.restoration.pins=restored.pins
      receipt.restoration.placements=restored.placements
    }
    receipt.actual.frames.push(...restored.frames.map(frame=>({...frame,file:'restored/'+frame.file})))
  }
  if(takeoverFeedback){
    const saved=JSON.parse(await readFile(join(privateRoot,'original-consumer-state.json'),'utf8'))
    const restoredHtml=join(out,'restored.html');await writeFile(restoredHtml,(await readFile(html,'utf8')).replace('<script>','<script>window.__feedbackRestoreSerialized='+JSON.stringify(saved.serialized)+';'))
    const restoredEvidence=join(evidence,'restored');await mkdir(restoredEvidence,{recursive:true})
    receipt.restoreProcess=await runProbeProcess(require('electron'),[mainFixture,restoredHtml,privateRoot,restoredEvidence,'--takeover-feedback-restore'],{temporaryRoot:privateRoot,cwd:root,env,timeoutMs:60000,onLine:line=>logs.push(line)})
    const restored=JSON.parse(await readFile(join(restoredEvidence,'actual.json'),'utf8'))
    assert.equal(receipt.restoreProcess.exitCode,0,restored.failure?.message);assert.equal(restored.restoration.passed,true)
    receipt.restoration=restored.restoration;receipt.actual.frames.push(...restored.frames.map(frame=>({...frame,file:'restored/'+frame.file})))
  }
  receipt.frames=await Promise.all(receipt.actual.frames.map(async frame=>({...frame,sha256:hash(await readFile(join(evidence,frame.file)))})))
  assert.ok(cardRelations?receipt.frames.length===7:forkFeedback?receipt.frames.length===8:mentions?receipt.frames.length>=4:workfaces?receipt.frames.length===4:agentPins?receipt.frames.length>=6:denseMap?receipt.frames.length===12:addressing?receipt.frames.length===13:taskLayout?receipt.frames.length>=6:inlineRename?receipt.frames.length>=5:sourceConnection?receipt.frames.length>=6:takeoverFeedback?receipt.frames.length>=12:sourceRecovery?receipt.frames.length>=9:unconfirmed?receipt.frames.length===4:memberState?receipt.frames.length>=6:primaryOnly?receipt.frames.length===1&&receipt.frames[0].file==='unified-focus-source-primary.png':receipt.frames.length>=6,'Requested actual ordinary Focus scenes')
  receipt.sourceAfter=Object.fromEntries(await Promise.all([...inputs.keys()].map(async path=>[relative(root,path),hash(await readFile(path))])))
  receipt.unrelatedSourceDrift=Object.keys(receipt.inputs).filter(path=>receipt.sourceAfter[path]!==receipt.inputs[path])
  const relevant=cardRelations?Object.keys(receipt.inputs).filter(path=>/Focus|focus-|GoalPlan|goals.css|icon-catalog|icon-authored|collaboration-reading|agent-collaboration|card-relations|store.ts/.test(path)):mentions?Object.keys(receipt.inputs).filter(path=>/composer|Composer|agent-directory|agent-mentions|NewTabSurface|focus-control/.test(path)):taskLayout||inlineRename||agentPins?Object.keys(receipt.inputs).filter(path=>/Focus|focus-|agent-pins|store.ts|task-layout|inline-rename|display-label|[Ss]ubagent|[Aa]gent-[Oo]bservation|agent-status-decay|AgentInformation|SurfaceModeSwitch|surface-mode-switch|[Cc]ollaboration/.test(path)):takeoverFeedback?Object.keys(receipt.inputs).filter(path=>/AgentOperationFeedback|AgentRegionHeader|session-takeover|agent-operation|focus-source-unification/.test(path)):Object.keys(receipt.inputs)
  for(const path of relevant)assert.equal(receipt.sourceAfter[path],receipt.inputs[path],'Current relevant visual candidate remains stable '+path)
  receipt.capturedPass=true
}catch(error){receipt.failure={name:error.name,message:error.message,stack:error.stack};process.exitCode=1}
finally{
  await writeFile(join(evidence,'process.log'),logs.join('\n'))
  const remaining=await listProbeProcesses(-1,privateRoot);receipt.cleanup={privateRoot,remaining,removed:false,evidencePreserved:true}
  if(!remaining.length){await rm(privateRoot,{recursive:true});receipt.cleanup.removed=true}
  await writeFile(join(evidence,'receipt.json'),JSON.stringify(receipt,null,2)+'\n')
  console.log(JSON.stringify({capturedPass:receipt.capturedPass,evidence,failure:receipt.failure?.message,pendingIndependentVisualReview:true}))
}
