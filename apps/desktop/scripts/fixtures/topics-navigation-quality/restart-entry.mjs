import { useLauncherState } from '../../../src/renderer/src/lib/launcher-state'
import { createElement as h } from 'react'
import { createWorkspaceLayout, addTabOccurrence, splitWorkbenchRegion } from '@agentmux/layout'
import { createClientUiRoot } from '../../../test/helpers/client-ui-render'
import { App } from '../../../src/renderer/src/App'
import { api } from '../../../src/renderer/src/lib/api'
import { useAppStore, checkpointSpatialWorkbench } from '../../../src/renderer/src/store'
import { projectPersistedWorkbench } from '../../../src/renderer/src/lib/workbench-persistence'
import { createWorkbenchTab, fileTabId, initialWorkbenchRegionId } from '../../../src/renderer/src/lib/workbench-tabs'
import { originalTopicAddress } from '../../../src/shared/space-addresses'
import { qualityTopics, seedTopicNavigation, topicCategory, topicConfig, topicWorkspace } from '../../../test/fixtures/topics-navigation-quality'
import '../../../src/renderer/src/styles/index.css'

const request=window.topicsRestartBoundary.request, {phase,scope,project}=await request('setup'), controls=[], fileOpens=[]
const originalPath='topic--view--quality-0/research.md',foreignFileId=fileTabId(topicWorkspace.id,originalPath)
const content='# Original research workface\n\nThe original file, layout and unsent work survive a real process restart.\n'
const repo = { ...topicWorkspace, id: 'search', name: 'Search', path: topicWorkspace.path + '/search' }
const trial = { ...repo, id: 'trial', path: topicWorkspace.path + '/trial', name: 'Trial', kind: 'worktree', repoPath: repo.path }
const projectConfig = { ...topicConfig, workspaces: [repo,trial] }
api.config.get=async()=>project ? projectConfig : topicConfig
if (project) api.git.worktrees=async()=>({kind:'not-a-git-repository',hostId:repo.hostId,workspacePath:repo.path,
  checkedAt:Date.now(),directories:[{kind:'directory',path:repo.path,canonicalPath:repo.path}]})
api.providers.list=async options=>options?.observation?{catalog:[],warnings:[]}:[]
api.demands.list=async()=>[]
api.sessions.snapshot=async()=>({sessions:[],timelines:{},recoveryCandidates:[]})
api.spatial.read=()=>request('spatial-read')
api.spatial.commit=input=>request('spatial-commit',input)
api.spatial.retainLabels=values=>request('spatial-labels',values)
api.spatial.onChange=window.topicsRestartBoundary.onSpatialChange
api.ui.requestStorageFlush=()=>request('flush')
api.scratch.listTopics=async()=>qualityTopics
api.scratch.readTopic=async(_workspace,id)=>qualityTopics.find(topic=>topic.id===id)??null
api.scratch.ensureMote=async()=>({id:'launcher:leader',directoryPath:'topic--launcher--leader',topicPath:'topic--launcher--leader/topic.md',title:'Mote',summary:'',collaborators:[],soul:''})
api.spaceObjects.appearance=async()=>({local:true,icon:null})
api.files.readDirectory=async(_workspace,root)=>['research.md','decisions.md'].map(name=>({name,path:root?root+'/'+name:name,isDirectory:false,isSymlink:false}))
api.files.read=async(_workspace,path)=>({status:'read',document:{path,revision:'original-private-revision',content}})
api.files.observe=async()=>{}
api.files.unobserve=async()=>{}
api.topics.call=async method=>{if(method==='topic.category.ls')return {categories:[topicCategory],unavailable:[]};throw Error('Unsupported private Topics request: '+method)}
for(const name of ['launchAgent','launchTerminal','recover','stop','write','resume','interrupt']) api.sessions[name]=async()=>{controls.push(name);throw Error('This layout proof must not invoke Agent lifecycle: '+name)}
window.agentmux={git:{status:async()=>({kind:'not-a-git-repository',hostId:'local',workspacePath:topicWorkspace.path})}}
const initialize=useAppStore.getState().initialize
if(scope){
  const openFileAndReveal=useAppStore.getState().openFileAndReveal
  useAppStore.setState({openFileAndReveal:async(...args)=>{
    const opened=await openFileAndReveal(...args)
    fileOpens.push({path:args[0],opened,selection:useAppStore.getState().workbenchSpaceSelection})
    return opened
  }})
}
if (project) {
  api.files.readDirectory = async () => []
  const topics = api.topics.call
  let previewed = false
  const references = new Map()
  api.files.readPublic = async ({spaceId,zoneId,path}) => {
    const selection = useAppStore.getState().workbenchSpaceSelection
    if (selection.spaceId !== spaceId || selection.zoneId !== zoneId || path !== 'docs/ranking.md') throw Error('Unexpected Markdown file')
    return {resource:{hostId:repo.hostId,workspaceId:repo.id,workspacePath:repo.path,zonePath:repo.path,zoneId,path},
      result:{status:'read',document:{path,content:'# Title\n\n## Heading\nDetails\n',revision:'rev'}}}
  }
  api.topics.call = async (method,params) => {
    if (method === 'topic.project.links' || method === 'topic.project.link') {
      const { spaceId, topicZoneId, action, expectedRevision, link } = params
      const selection = useAppStore.getState().workbenchSpaceSelection
      if (spaceId !== selection.spaceId || topicZoneId !== selection.zoneId) throw Error('Another Topic')
      const previous = references.get(topicZoneId) ?? {spaceId,topicZoneId,revision:0,links:[]}
      if (method === 'topic.project.links') return previous
      if (previous.revision !== expectedRevision) throw Error('Stale link revision')
      const links = action==='add' ? [...previous.links,link] : previous.links.filter(value=>JSON.stringify(value)!==JSON.stringify(link))
      const next = {...previous,revision:previous.revision+1,links}
      references.set(topicZoneId,next)
      return {...next,diskDurability:'confirmed'}
    }
    if (method==='topic.knowledge.project') {
      const state=useAppStore.getState(), selection=state.workbenchSpaceSelection
      if (params.spaceId!==selection.spaceId) throw Error('Another project')
      const resource={hostId:repo.hostId,workspaceId:repo.id,workspacePath:repo.path,zonePath:repo.path,zoneId:selection.zoneId}
      // The controlled read after cancelling preview observes an external Markdown file.
      const documents = previewed ? [{sourceIndex:0,path:'docs/ranking.md',snippet:'Search ranking and indexing decisions'}] : []
      return {spaceId:params.spaceId,revision:1,unavailable:[],sources:[{resource,path:'.',kind:'directory'}],documents}
    }
    if (method==='topic.knowledge.template') {
      const selection=useAppStore.getState().workbenchSpaceSelection, r=params.resource
      if (params.action!=='preview'||params.topicId!==undefined||params.spaceId!==selection.spaceId||r.zoneId!==selection.zoneId||r.hostId!==repo.hostId||
        r.workspaceId!==repo.id||r.workspacePath!==repo.path||r.zonePath!==repo.path) throw Error('Unexpected template operation')
      previewed = true
      return {...params,preview:'b'.repeat(64),items:['README.md','refs','outcome'].map(path=>({path,kind:path==='README.md'?'file':'directory',status:'absent'}))}
    }
    return topics(method,params)
  }
}
if(phase==='seed') useAppStore.setState({mainSurface:'board'})
useAppStore.setState({initialize:async()=>{
  const dispose=await initialize()
  if (project) {
    if (phase === 'seed') {
      useLauncherState.getState().setSection(repo.id,'terminal','collapsed')
      useAppStore.setState({ activeWorkspaceId:repo.id,config:projectConfig, mainSurface:'workbench', loading:false,
        workspaceTool:'files-branches', toolsOpen:true, projectRailOpen:true, layouts:{[repo.id]:createWorkspaceLayout('search-group')}, tabs:{}, workbenchSpaceSelection:null })
      await checkpointSpatialWorkbench()
    }
    window.projectTopicLauncher=async()=>{
      const state=useAppStore.getState(), zoneId=state.workbenchSpaceSelection.zoneId
      const current=useAppStore.getState(), tab=Object.values(current.tabs).find(tab=>tab.space?.zoneId===zoneId)
      if (!tab) throw new Error('Missing original Topic launcher')
      useAppStore.setState({agentComposerDrafts:{...current.agentComposerDrafts,[tab.layout.activeRegionId]:'Original draft for '+zoneId}})
      await checkpointSpatialWorkbench()
    }
  } else if(phase==='seed') {
    seedTopicNavigation({collapsed:true})
    useAppStore.setState(state=>({tabs:Object.fromEntries(Object.entries(state.tabs).map(([id,tab],index)=>[id,{...tab,
      regions:{[tab.layout.activeRegionId]:{kind:'file',regionId:tab.layout.activeRegionId,workspaceId:topicWorkspace.id,path:`topic--view--quality-${index}/research.md`}}}]))}))
    const first=useAppStore.getState().tabs['topic-tab-0'], secondRegion='original-decisions-region'
    const layout=splitWorkbenchRegion(first.layout,first.layout.activeRegionId,'right',secondRegion)
    layout.root.ratio=.62;layout.activeRegionId='topic-region-0'
    const key=topicWorkspace.id+'\0'+originalPath
    useAppStore.setState(state=>({tabs:{...state.tabs,[first.id]:{...first,layout,regions:{...first.regions,
      [secondRegion]:{kind:'file',regionId:secondRegion,workspaceId:topicWorkspace.id,path:'topic--view--quality-0/decisions.md'}}}},
      documents:{[key]:{path:originalPath,revision:'original-private-revision',content:content+'\nOriginal unsaved file annotation.\n'}},dirtyDocuments:{[key]:true}}))
    if(scope){
      const otherTopic=qualityTopics[1],regionId=initialWorkbenchRegionId(foreignFileId)
      const foreign={...createWorkbenchTab(foreignFileId,{kind:'file',regionId,workspaceId:topicWorkspace.id,path:originalPath}),
        topicId:otherTopic.id,space:originalTopicAddress(topicWorkspace,otherTopic,{})}
      useAppStore.setState(state=>{
        const layout=addTabOccurrence(state.layouts[topicWorkspace.id],'topic-group',foreignFileId)
        if(!layout)throw Error('The original private Topic Group is unavailable')
        const tabs=Object.fromEntries(Object.entries(state.tabs).map(([id,tab])=>{
          const topic=qualityTopics.find(topic=>topic.id===tab.topicId)
          return [id,topic?{...tab,space:originalTopicAddress(topicWorkspace,topic,{})}:tab]
        }))
        const bindings=Object.fromEntries(qualityTopics.map(topic=>{
          const address=originalTopicAddress(topicWorkspace,topic,{})
          return [address.zoneId,{...state.spaceZoneBindings[address.zoneId],spaceId:address.spaceId,directoryPath:topic.physicalDirectoryPath}]
        }))
        return {tabs:{...tabs,[foreignFileId]:foreign},spaceZoneBindings:bindings,layouts:{...state.layouts,[topicWorkspace.id]:layout}}
      })
    }
    for(const [region,path] of [['topic-region-0',originalPath],[secondRegion,'topic--view--quality-0/decisions.md']])
      await useAppStore.getState().setEditorRegionMode(region,topicWorkspace.id,path,'preview')
  }
  window.topicsRestartReady=true
  return dispose
}})
window.topicsRestartFacts=()=>{
  const state=useAppStore.getState(),workbench=projectPersistedWorkbench(state)
  return {phase,scope,controls,projectTopicViews:state.projectTopicViews,fileOpens,foreignFileId,originalPath,seeded:phase==='seed',tabs:workbench.tabs,layouts:workbench.layouts,selection:state.workbenchSpaceSelection,
    drafts:state.agentComposerDrafts,documents:Object.fromEntries(Object.entries(state.documents).filter(([key])=>state.dirtyDocuments[key])),
    dirtyDocuments:Object.fromEntries(Object.entries(state.dirtyDocuments).filter(([,dirty])=>dirty)),collapsed:state.explorerCollapsed,activeWorkspaceId:state.activeWorkspaceId,
    mainSurface:state.mainSurface,focus:state.agentFocus,error:state.error,workbenchSave:state.workbenchSave,
    rows:document.querySelectorAll('.workspace-topic-entry').length,
    regions:[...document.querySelectorAll('[data-workbench-region-id]')].filter(node=>{
      if(!project) return true
      // Background panes can remain mounted with nonempty bounds until restart.
      const box=node.getBoundingClientRect()
      return node.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2))
    }).map(node=>node.dataset.workbenchRegionId).sort()}
}
createClientUiRoot(document.getElementById('root')).render(h(App))
