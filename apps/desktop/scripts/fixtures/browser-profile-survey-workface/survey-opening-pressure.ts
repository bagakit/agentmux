import { SURVEY_PIN_SCOPE, surveyPinKey } from '../../../src/renderer/src/lib/survey-pins'
import { surveyPageKey } from '../../../src/renderer/src/lib/survey-page-organization'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { Worker } from 'node:worker_threads'
import { mintObjectId } from '@agentmux/core/object-id'
import { AgentMuxSpatialStateStore } from '@agentmux/core/spatial-state'
import type { WorkbenchUserStateStore } from '../../../src/main/workbench-user-state'

const savedPages = 160
const unrelatedTabs = 440

/** Use the same private Profile and both original persistence owners from the first process. */
export async function seedSurveyOpeningPressure(spatialPath: string, userState: WorkbenchUserStateStore, unrelatedWorkspaceId: string) {
  const spatial = new AgentMuxSpatialStateStore(spatialPath)
  const original = await spatial.read(), saved = await userState.read()
  assert.ok(original && saved, 'The first process must save the source workface')
  const document = JSON.parse(saved)
  const references: { regionId: string; browserId: string }[] = document.state.surveyPageReferences
  assert.ok(references?.length, 'The fixture must extend a real saved Survey list')
  const { graph } = original
  const sourceRegion = graph.regions.find(region => region.regionId === references[0]?.regionId)
  const sourceTab = graph.tabs.find(tab => tab.tabId === sourceRegion?.tabId)
  const sourceZone = graph.zones.find(zone => zone.zoneId === sourceTab?.zoneId)
  assert.ok(sourceRegion && sourceTab && sourceZone)
  const sourceBrowser = graph.resources['region:' + sourceRegion.regionId]
  assert.ok(sourceBrowser && typeof sourceBrowser === 'object' && !Array.isArray(sourceBrowser) &&
    typeof sourceBrowser.url === 'string' && typeof sourceBrowser.profileId === 'string')
  const sourceSpace = graph.resources['tab:' + sourceTab.tabId]
  assert.ok(sourceSpace && typeof sourceSpace === 'object' && !Array.isArray(sourceSpace) &&
    sourceSpace.space && typeof sourceSpace.space === 'object' && !Array.isArray(sourceSpace.space))
  const originalZoneMetadata = graph.resources['zone:' + sourceZone.zoneId]
  const group = (workspaceId: string) => {
    const layout = graph.layouts[workspaceId]
    const active = layout?.groups.find(item => item.id === layout.activeGroupId)
    assert.ok(active, 'The saved layout must include the original destination Group')
    return active
  }
  const browserGroup = group(sourceTab.workspaceId), unrelatedGroup = group(unrelatedWorkspaceId)
  const unrelatedZone = graph.zones.find(zone => zone.workspaceId === unrelatedWorkspaceId)
  assert.ok(unrelatedZone)
  const entries: { tabId: string; regionId: string }[] = []
  let savedTarget: { url: string; regionId: string; browserId: string } | undefined
  for (let index = 0; index < unrelatedTabs + savedPages; index++) {
    const tabId = mintObjectId(), regionId = mintObjectId()
    const browser = index >= unrelatedTabs
    const workspaceId = browser ? sourceTab.workspaceId : unrelatedWorkspaceId
    const zoneId = browser ? mintObjectId() : unrelatedZone.zoneId
    const targetGroup = browser ? browserGroup : unrelatedGroup
    graph.tabs.push({ tabId, workspaceId, zoneId, name: null, regionIds: [regionId] })
    graph.regions.push({ tabId, regionId, kind: browser ? 'browser' : 'launcher', agentSessionId: null, runId: null,
      execution: null, ...(browser ? { browserId: regionId } : {}) })
    graph.tabLayouts[tabId] = { root: { type: 'leaf', regionId }, activeRegionId: regionId }
    targetGroup.tabOrder.push(tabId)
    graph.resources['tab:' + tabId] = { titleRegionId: regionId,
      ...(browser ? { space: { ...sourceSpace.space, zoneId } } : {}) }
    graph.resources['region:' + regionId] = { workspaceId }
    entries.push({ tabId, regionId })
    if (browser) {
      const url = new URL(sourceBrowser.url)
      url.searchParams.set('sample', 'saved-pressure-' + index)
      graph.zones.push({ ...sourceZone, zoneId })
      if (originalZoneMetadata !== undefined) graph.resources['zone:' + zoneId] = originalZoneMetadata
      graph.resources['region:' + regionId] = { ...sourceBrowser, browserId: regionId, url: url.href, title: 'Saved pressure page ' + index }
      references.push({ regionId, browserId: regionId })
      savedTarget = { url: url.href, regionId, browserId: regionId }
    }
  }
  assert.ok(savedTarget)
  document.state.surveyCollectedZones = { ...document.state.surveyCollectedZones, [sourceZone.zoneId]: true }
  document.state.surveyOrganization = { ungrouped: [], groups: [
    { groupId: mintObjectId(), name: 'Reference reading', zoneIds: [sourceZone.zoneId], collapsed: false }
  ] }
  const [pinned, earlier] = references.slice(-savedPages)
  assert.ok(pinned && earlier)
  const previous = new Date()
  previous.setDate(previous.getDate() - 1)
  document.state.surveyPageAddedAt[surveyPageKey(earlier)] = previous.getTime()
  document.state.pinnedItems = { ...document.state.pinnedItems, [SURVEY_PIN_SCOPE]: [surveyPinKey({ kind: 'page', ...pinned })] }
  await spatial.commit({ expectedRevision: original.revision, graph })
  await userState.write(JSON.stringify(document))
  return { tabs: graph.tabs.length, regions: graph.regions.length, savedPages: references.length, entries, references, savedTarget }
}

/** A single competing thread, with actual CPU time counted only for completed work. */
export async function startSurveyOpeningPressure() {
  const load = new Int32Array(new SharedArrayBuffer(3 * Int32Array.BYTES_PER_ELEMENT))
  const worker = new Worker(`
    const { parentPort, workerData } = require('node:worker_threads')
    const load = new Int32Array(workerData)
    const origin = Date.now()
    let ready = false
    while (!Atomics.load(load, 2)) {
      const start = Date.now()
      const cpuBefore = process.threadCpuUsage()
      while (Date.now() - start < 10) {}
      const cpu = process.threadCpuUsage(cpuBefore)
      Atomics.add(load, 0, cpu.user + cpu.system)
      Atomics.store(load, 1, Date.now() - origin)
      if (!ready) { ready = true; parentPort.postMessage(origin) }
      Atomics.wait(load, 2, 0, 10)
    }
  `, { eval: true, workerData: load.buffer })
  try {
    const [origin] = await once(worker, 'message') as [number]
    return {
      sample: () => ({ cpuMicros: Atomics.load(load, 0), mostRecentWorkAgeMs: Date.now() - origin - Atomics.load(load, 1) }),
      async stop() { Atomics.store(load, 2, 1); Atomics.notify(load, 2); await worker.terminate() },
    }
  } catch (error) {
    await worker.terminate()
    throw error
  }
}
