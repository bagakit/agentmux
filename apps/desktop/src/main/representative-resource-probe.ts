import { app, type BrowserWindow } from 'electron'
import { readFile } from 'node:fs/promises'
import { totalmem } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { connectAgentMuxRpc, defaultAgentMuxControlSocketPath } from '@agentmux/core'
import { parseDesktopClientObservation, type DesktopClientObservation } from '../shared/client-observation.js'
import type { RuntimeController } from './runtime-controller.js'
import { selectWorkspace, type ResourceProbeTerminalReader } from './resource-probe.js'
import {
  evaluateRepresentativeResourceBudget,
  REPRESENTATIVE_ACTIVITY_MS,
  REPRESENTATIVE_SAMPLE_INTERVAL_MS,
  REPRESENTATIVE_WARM_MS,
  type RepresentativeRendererSample,
  type RepresentativeResourceEvidence,
  type RunCheck,
  type RunWatermark
} from './representative-resource-budget.js'

type RunIdentity = { runId: string; pid: number }
type Terminal = RunIdentity & { seededOutputBytes: number; workspaceId: string; regionId: string }
type Fixture = {
  revision: number
  tabs: Array<{ id: string; workspaceId: string; groupId: string; regionId: string }>
  runs: Terminal[]
}

function originalTerminals(workbench: DesktopClientObservation['workbench'], runs: Terminal[]) {
  const targets = new Map(workbench.tabs.flatMap(tab => tab.regions.map(region => [region.regionId, region] as const)))
  return runs.every(({ workspaceId, regionId, runId }) => {
    const region = targets.get(regionId)
    return region?.kind === 'terminal' && region.workspaceId === workspaceId && region.sessionId === runId &&
      region.control?.kind === 'terminal' && region.control.hostId === 'local' &&
      region.control.runId === runId && region.control.run.runId === runId
  })
}

async function waitFor<T>(description: string, read: () => Promise<T | undefined>, timeoutMs = 12_000): Promise<T> {
  const deadline = performance.now() + timeoutMs
  while (performance.now() < deadline) {
    const value = await read()
    if (value !== undefined) return value
    await delay(150)
  }
  throw new Error(`Representative workload did not confirm ${description}.`)
}

function rendererMetric(documentPid: number) {
  let renderer: Electron.ProcessMetric | undefined
  for (const candidate of app.getAppMetrics()) {
    if (candidate.pid !== documentPid) continue
    if (renderer) return null
    renderer = candidate
  }
  return renderer && /^(?:Tab|Renderer)$/i.test(renderer.type) ? renderer : null
}

/** Keep the exact working set for this document. The App process table is transient. */
async function sampleWindow(window: BrowserWindow, destination: RepresentativeRendererSample[], durationMs: number,
  documentGeneration: () => number, readProgress?: () => void) {
  const start = Math.floor(performance.now())
  let sampledAtMs = start
  let progressChecks = 0
  do {
    const elapsedMs = sampledAtMs - start
    const documentPid = window.webContents.getOSProcessId()
    const metric = rendererMetric(documentPid)
    destination.push({
      sampledAtMs, elapsedMs, collectionMs: Math.floor(performance.now()) - sampledAtMs,
      documentPid, creationTime: metric?.creationTime ?? null,
      documentGeneration: documentGeneration(),
      workingSetKiB: metric?.memory.workingSetSize ?? null
    })
    if (elapsedMs >= durationMs) break
    if (elapsedMs >= progressChecks * durationMs / 2) {
      progressChecks++
      readProgress?.()
    }
    // Anchor deadlines to the start. An early timer waits again; a late timer never backfills a missed interval.
    const due = sampledAtMs + REPRESENTATIVE_SAMPLE_INTERVAL_MS - elapsedMs % REPRESENTATIVE_SAMPLE_INTERVAL_MS
    sampledAtMs = Math.floor(performance.now())
    while (sampledAtMs < due) {
      await delay(due - sampledAtMs)
      sampledAtMs = Math.floor(performance.now())
    }
  } while (true)
}

export async function measureRepresentativeWorkface(window: BrowserWindow, runtime: RuntimeController, fixturePath: string,
  inspectTerminal: ResourceProbeTerminalReader) {
  const evidence: RepresentativeResourceEvidence = {
    hostMemoryBytes: totalmem(), rendererPid: 0, rendererCreationTime: null, documentGenerationChanges: 0, fixtureRevision: 0,
    restoredTabs: 0, restoredRegions: 0, restoredWorkspaces: 0, restoredRuns: [],
    visibleRunId: '', alternateRunId: '', warmInputEcho: false, burstOutputBytes: 0,
    activityFinishedMs: null, alternateInputEcho: false, returnedInputEcho: false, warm: [], activity: []
  }
  const warm: RepresentativeRendererSample[] = [], activity: RepresentativeRendererSample[] = []
  evidence.warm = warm; evidence.activity = activity
  const rpc = await connectAgentMuxRpc({ endpoint: { transport: 'unix', path: defaultAgentMuxControlSocketPath() } })
  const documentGeneration = () => evidence.documentGenerationChanges
  const navigation = (event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>) => {
    if (event.isMainFrame && !event.isSameDocument) evidence.documentGenerationChanges++
  }
  window.webContents.on('did-start-navigation', navigation)
  let issue: string | null = null
  let loadedIdentity: DesktopClientObservation['main'] | null = null
  let lastTerminalObservation: unknown = null
  let originalRunCountAtRestore = 0
  let lastTarget: Terminal | undefined
  let failedPresentation: unknown = null
  let lastRestoreObservation: unknown = null
  try {
    const fixture: Fixture = JSON.parse(await readFile(fixturePath, 'utf8'))
    const [visible, , alternate] = fixture.runs
    if (!visible || !alternate || visible.workspaceId === alternate.workspaceId) throw new Error('Missing original Terminal fixture targets.')
    const snapshot = await waitFor('the restored Renderer workbench and Core topology revision', async () => {
      const signal = AbortSignal.timeout(4_000)
      const receipt = await rpc.call('app.inspect', {}, { signal }).catch(error => {
        const code = (error as { code?: string }).code
        if (signal.aborted || code === 'CONTROL_TIMEOUT') {
          lastRestoreObservation = { code: code ?? 'READ_DEADLINE' }
          return undefined
        }
        throw error
      })
      if (!receipt) return undefined
      const { observation } = receipt
      const inspected = parseDesktopClientObservation(observation)
      if (inspected.main.pid !== process.pid) throw new Error('Workbench observation belongs to a different Desktop Main process.')
      const state = inspected.workbench
      const progress = { loading: state.loading, revision: state.persistence?.spatial.revision ?? null, tabCount: state.tabs.length }
      lastRestoreObservation = progress
      if (state.loading || (state.persistence?.spatial.revision ?? 0) < fixture.revision) return undefined
      if (!originalTerminals(state, fixture.runs)) {
        lastRestoreObservation = { ...progress, issue: 'Original Terminal controls not confirmed for their fixture Regions.' }
        return undefined
      }
      loadedIdentity = inspected.main
      return state
    }, 40_000)
    evidence.fixtureRevision = snapshot.persistence?.spatial.revision ?? 0
    const tabs = new Map(snapshot.tabs.map(tab => [tab.id, tab]))
    const projected = fixture.tabs.filter(expected => {
      const tab = tabs.get(expected.id)
      return tab?.workspaceId === expected.workspaceId && tab.regions.some(region => region.regionId === expected.regionId) &&
        snapshot.layouts[expected.workspaceId]?.groups.some(group => group.id === expected.groupId && group.tabOrder.includes(expected.id))
    })
    evidence.restoredTabs = projected.length
    evidence.restoredRegions = projected.reduce((sum, tab) => sum + (tabs.get(tab.id)?.regions.length ?? 0), 0)
    evidence.restoredWorkspaces = new Set(projected.map(tab => tab.workspaceId)).size
    evidence.rendererPid = window.webContents.getOSProcessId()
    evidence.rendererCreationTime = rendererMetric(evidence.rendererPid)?.creationTime ?? null
    const client = runtime.rpcClients().find(item => item.hostId === 'local')?.client
    if (!client) throw new Error('Original local Core consumer unavailable.')

    const runFacts = async (terminal: RunIdentity) => {
      const { run } = await client.runtimeSubject({ kind: 'terminal-run', runId: terminal.runId })
      if (!run || run.runId !== terminal.runId || run.pid !== terminal.pid || run.state !== 'running') {
        throw new Error(`Original fixture Run ${terminal.runId} is unavailable or changed identity.`)
      }
      return run
    }
    originalRunCountAtRestore = (await Promise.all(fixture.runs.map(runFacts))).length
    const ready = async (terminal: Terminal) => await waitFor(`visible input-ready Terminal ${terminal.regionId}`, async () => {
      const view = await inspectTerminal(terminal.regionId, AbortSignal.timeout(3_000))
      lastTerminalObservation = { regionId: terminal.regionId, view: view ?? null }
      return view?.runId === terminal.runId && view.visible && view.liveReady && view.acceptsInput && !view.readOnly &&
        view.buffer.baseY > 0 ? view : undefined
    })
    const selectTerminal = async (terminal: Terminal) => {
      lastTarget = terminal
      await selectWorkspace(window, terminal.workspaceId)
      return await ready(terminal)
    }
    const echo = async (terminal: Terminal, key: string) => {
      const before = await runFacts(terminal)
      const selector = `[data-workbench-region-id=${JSON.stringify(terminal.regionId)}] .xterm-helper-textarea`
      const focused = await window.webContents.executeJavaScript(`(() => {
        const target = document.querySelector(${JSON.stringify(selector)});
        if (!target || !target.getClientRects().length) return false;
        target.focus(); return document.activeElement === target && document.hasFocus();
      })()`)
      if (!focused) throw new Error(`Original Terminal ${terminal.regionId} did not take real keyboard focus.`)
      window.webContents.sendInputEvent({ type: 'char', keyCode: key })
      return await waitFor(`same-Run PTY echo after keyboard input ${key}`, async () => {
        const replay = await client.readRunReplay({ runId: terminal.runId }, before.latestOutputBytes, 'raw')
        if (replay.run.runId !== terminal.runId || replay.run.pid !== terminal.pid || replay.gap) return undefined
        const bytes = Buffer.concat(replay.replay.map(chunk => Buffer.from(chunk.dataBytes)))
        return bytes.includes(`resource-probe-echo:${key}`) ? replay.run.latestOutputBytes - before.latestOutputBytes : undefined
      })
    }

    if (!window.isVisible()) throw new Error('The representative Desktop window is not visible.')
    if (process.platform === 'darwin') app.focus({ steal: true })
    window.moveTop()
    window.focus()
    window.webContents.focus()
    await selectTerminal(visible)
    evidence.visibleRunId = visible.runId
    evidence.alternateRunId = alternate.runId
    evidence.warmInputEcho = await echo(visible, 'w') > 0
    const runs: RepresentativeResourceEvidence['restoredRuns'] = fixture.runs.map(run => ({ ...run, warm: [], activity: [], final: null }))
    evidence.restoredRuns = runs
    const observe = async (run: RunIdentity, check: RunCheck | RunWatermark, closed: AbortSignal) => {
      try {
        const fact = await runFacts(run)
        if (closed.aborted) return
        if ('outputBytes' in check) check.outputBytes = fact.latestOutputBytes
      } catch (error) {
        if (closed.aborted) return
        check.issue = error instanceof Error ? error.message : String(error)
      }
      check.returnedAtMs = performance.now()
    }
    const measurePhase = async (phase: 'warm' | 'activity', duration: number) => {
      // Never hold the window open for an observation. Unanswered reads stay unknown.
      const phaseEnd = new AbortController()
      const readProgress = () => {
        for (const run of runs) {
          const read: RunWatermark = { requestedAtMs: performance.now(), returnedAtMs: null, outputBytes: null }
          run[phase].push(read)
          void observe(run, read, phaseEnd.signal)
        }
      }
      try { await sampleWindow(window, phase === 'warm' ? warm : activity, duration, documentGeneration, readProgress) }
      finally { phaseEnd.abort() }
    }
    await measurePhase('warm', REPRESENTATIVE_WARM_MS)

    const activityStart = performance.now()
    const sampling = measurePhase('activity', REPRESENTATIVE_ACTIVITY_MS)
    try {
      evidence.burstOutputBytes = await echo(visible, 'p')
      await selectTerminal(alternate)
      evidence.alternateInputEcho = await echo(alternate, 'a') > 0
      await selectTerminal(visible)
      evidence.returnedInputEcho = await echo(visible, 'r') > 0
      evidence.activityFinishedMs = Math.ceil(performance.now() - activityStart)
    } finally {
      await sampling
    }
    // One deadline for the full batch. This checks liveness only, outside both scoring windows.
    const deadline = AbortSignal.timeout(4_000)
    const finalChecks = runs.map(run => {
      run.final = { requestedAtMs: performance.now(), returnedAtMs: null }
      return observe(run, run.final, deadline)
    })
    await Promise.race([Promise.all(finalChecks), new Promise<void>(resolve => {
      deadline.addEventListener('abort', () => resolve(), { once: true })
    })])
  } catch (error) {
    issue = error instanceof Error ? error.message : String(error)
    if (lastTarget && !window.isDestroyed()) {
      const region = `[data-workbench-region-id=${JSON.stringify(lastTarget.regionId)}]`
      const workspace = `.workspace-workbench-slot[data-workspace-id=${JSON.stringify(lastTarget.workspaceId)}]`
      failedPresentation = await window.webContents.executeJavaScript(`(() => ({
        documentVisibility: document.visibilityState, documentFocused: document.hasFocus(),
        workspaceVisible: document.querySelector(${JSON.stringify(workspace)})?.getAttribute('data-visible') ?? null,
        regionRects: document.querySelector(${JSON.stringify(region)})?.getClientRects().length ?? null
      }))()`).catch(() => null)
    }
  } finally {
    window.webContents.off('did-start-navigation', navigation)
    await rpc.dispose()
  }
  return { ...evaluateRepresentativeResourceBudget(evidence), loadedIdentity, originalRunCountAtRestore,
    lastRestoreObservation, lastTerminalObservation, failedPresentation, evidence, issue }
}
