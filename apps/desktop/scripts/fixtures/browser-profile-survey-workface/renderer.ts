// Actual production entrypoint; no gallery, bridge replacement or second Survey owner.
import '../../../src/renderer/src/main'
import { useAppStore, prepareRendererUpdate, checkpointSpatialWorkbench } from '../../../src/renderer/src/store'
import { updateThemeSelection } from '@agentmux/client-ui/theme'
import { useLauncherState, initializeLauncherState, checkpointLauncherState } from '../../../src/renderer/src/lib/launcher-state'
import { warmLauncherId } from '../../../src/renderer/src/lib/warm-terminal-preview'
import { browserProfiles } from '../../../src/renderer/src/lib/browser-profiles'
import { api } from '../../../src/renderer/src/lib/api'
import { rendererPerformance } from '../../../src/renderer/src/lib/renderer-performance'
Object.assign(window, { profileSurveyNative: {
 read() { const s = useAppStore.getState(); return { loading: s.loading, tabs: s.tabs, layouts: s.layouts, activeWorkspaceId: s.activeWorkspaceId, mainSurface: s.mainSurface, surveySelection: s.surveyZoneSelection, surveyCollectedZones: s.surveyCollectedZones, surveyPageReferences: (s as unknown as Record<string, unknown>).surveyPageReferences, surveyProfileView:(s as unknown as Record<string,unknown>).surveyProfileView, configWorkspaces:s.config?.workspaces.map(({id,name,path,kind})=>({id,name,path,kind})), error: s.error, launcherDrafts: useLauncherState.getState().drafts, workbenchSpaceSelection: s.workbenchSpaceSelection } },
 async prepareTask(workspaceId: string) { await useAppStore.getState().selectWorkspace(workspaceId); useAppStore.getState().openLauncher({workspaceId,reveal:true}); const state=useAppStore.getState(), tab=Object.values(state.tabs).find(tab=>Object.values(tab.regions).some(region=>region.kind==='launcher'&&region.workspaceId===workspaceId)); if(!tab)throw Error('Original Launcher preparation did not create its real Region'); const region=Object.values(tab.regions).find(region=>region.kind==='launcher'&&region.workspaceId===workspaceId)!; const key=warmLauncherId({tabGroupId:state.layouts[workspaceId]!.activeGroupId,regionId:region.regionId}); await initializeLauncherState(); if(!useLauncherState.getState().setDraft(key,'prompt','Keep this original mixed task input'))throw Error('Original Launcher draft owner refused this input'); await checkpointLauncherState(); await prepareRendererUpdate(); return this.read() },
 async prepareLegacyWorkspace(workspaceId: string) { await useAppStore.getState().selectWorkspace(workspaceId); useAppStore.getState().openLauncher({workspaceId,reveal:true}); await prepareRendererUpdate(); return this.read() },
 selectPage(reference: { regionId: string; browserId: string }) { const s = useAppStore.getState(); s.setSurveyZoneSelection({kind:'page', ...reference} as never); s.setMainSurface('survey') },
 appearance(mode: 'dark' | 'light') { updateThemeSelection({...useAppStore.getState().config!.appearance,appAppearance:mode}) },
 refreshProfiles() { return browserProfiles.refresh() },
 surveyBrowsingState() { const state = useAppStore.getState(); return { times: state.surveyPageAddedAt, selection: state.surveyZoneSelection } },
 surveyCode() { return rendererPerformance.snapshot().surfaceModules.survey },
 openSurveyUrl(url: string) { return useAppStore.getState().openUrlInSurvey(url) },
 surveyDelivery(id: string) {
   const state = useAppStore.getState()
   return { agent: state.sessions.find(session => session.id === id)?.status, pending: state.agentSteerQueues[id]?.map(entry => ({ status: entry.status, error: entry.error, pages: (entry.text.match(/Website workface/g) ?? []).length, operationId: entry.operationId, receipt: entry.inputReceipt?.status, execution: entry.execution, reason: entry.inputReceipt?.control.waiting?.reason })),
     message: document.querySelector('.survey-error')?.textContent, status: document.querySelector('.survey-relation-notice')?.textContent,
     review: document.querySelector('.survey-batch-dialog')?.textContent, error: state.error }
 },
 // One private fault: an older spatial observation restores the very same Launcher
 // after Main has attached the native page. Leave production recovery and IPC intact.
 loseNextSurveyAttachment() {
   const { createSurveyBrowser } = useAppStore.getState()
   useAppStore.setState({ createSurveyBrowser(input) {
     useAppStore.setState({ createSurveyBrowser })
     return createSurveyBrowser({ ...input, onPrepared(prepared) {
       input.onPrepared(prepared)
       if (!prepared.createdBrowser || !prepared.reference || prepared.admission) return
       const { tabId, regionId } = prepared.reference
       const { tabs } = useAppStore.getState(), tab = tabs[tabId]!
       useAppStore.setState({ tabs: { ...tabs, [tabId]: { ...tab, regions: { [regionId]: { ...prepared.surface! } } } } })
     } })
   } })
 },
 async prepareSurveyDrag(workspaceId: string, pageUrl: string) {
   await useAppStore.getState().selectWorkspace(workspaceId)
   const original = await useAppStore.getState().createSurveyBrowser({ workspaceId, url: pageUrl + '?tab=one', entry: 'research', preparation: null, onPrepared() {} })
   const { tabId, regionId, groupId } = original.reference
   const target = { workspaceId, zoneId: original.zone.zoneId, tabGroupId: groupId, reveal: false }
   const unrelated = useAppStore.getState().openLauncher({ workspaceId, tabGroupId: groupId, reveal: false })
   const tabs = [tabId], regions = [regionId]
   for (const label of ['two', 'three']) {
     const id = useAppStore.getState().openLauncher(target)!
     const region = useAppStore.getState().tabs[id]!.layout.activeRegionId
     await useAppStore.getState().createBrowser(groupId, { tabId: id, regionId: region }, pageUrl + '?tab=' + label, undefined, workspaceId, workspaceId)
     tabs.push(id); regions.push(region)
   }
   const active = { tabId: tabs[1]!, regionId: regions[1]! }
   const state = useAppStore.getState()
   state.setSurveyZoneSelection({ zoneId: target.zoneId, selection: [active], active })
   state.setMainSurface('survey')
   await checkpointSpatialWorkbench()
   return { workspaceId, groupId, zoneId: target.zoneId, tabs, regions, unrelated }
 },
 async prepareSurveyGroups(zoneIds: string[]) {
   const state = useAppStore.getState(), expected = state.surveyOrganization
   const groups = ['Reading', 'Research notes', 'Archive'].map((name, i) => ({
     groupId: 'survey-collection-' + i, name, collapsed: i === 1, zoneIds: zoneIds.slice(i, i + 1)
   }))
   return state.setSurveyOrganization({ ...expected, ungrouped: expected.ungrouped.filter(id => !zoneIds.includes(id)), groups }, expected)
 },
 surveyGroups() { return useAppStore.getState().surveyOrganization.groups },
 checkpoint() { return prepareRendererUpdate('quit') },
 api,
} })
