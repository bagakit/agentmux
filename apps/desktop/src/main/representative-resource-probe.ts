import { app, type BrowserWindow } from 'electron'
import { readFile } from 'node:fs/promises'
import { totalmem } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { connectAgentMuxRpc, defaultAgentMuxControlSocketPath } from '@agentmux/core'
import { parseDesktopClientObservation, type DesktopClientObservation } from '../shared/client-observation.js'
import type { RuntimeController } from './runtime-controller.js'
import { findVisibleTerminal } from './terminal-probe-observer.js'
import { selectWorkspace, type ResourceProbeTerminalReader } from './resource-probe.js'
import {
  evaluateRepresentativeResourceBudget,
  evaluatePairedResources, pairedSchedule, pairedCheckpoints,
  PAIRED_RUN_COUNT, PAIRED_TAB_COUNT, PAIRED_SAMPLE_INTERVAL_MS,
  type PairedMode, type PairedEvidence, type PairedRun, type PairedInput, type PairedScene,
  REPRESENTATIVE_ACTIVITY_MS, REPRESENTATIVE_BURST_BYTES,
  REPRESENTATIVE_SAMPLE_INTERVAL_MS,
  REPRESENTATIVE_WARM_MS,
  type RepresentativeRendererSample,
  type RepresentativeResourceEvidence,
  type RunCheck,
  type RunWatermark
} from './representative-resource-budget.js'

type RunIdentity = { runId: string; pid: number; agentSessionId?: string }
type Terminal = PairedRun
type Fixture = {
  mode?: PairedMode
  draft?: string
  revision: number
  tabs: Array<{ id: string; workspaceId: string; groupId: string; regionId: string }>
  runs: Terminal[]
}

function originalTerminals(workbench: DesktopClientObservation['workbench'], runs: Terminal[]) {
  const targets = new Map(workbench.tabs.flatMap(tab => tab.regions.map(region => [region.regionId, region] as const)))
  return runs.every(({ workspaceId, regionId, runId, agentSessionId }) => {
    const region = targets.get(regionId)
    if (agentSessionId) return region?.kind === 'agent' && region.workspaceId === workspaceId &&
      region.sessionId === agentSessionId && region.control?.kind === 'agent' &&
      region.control.hostId === 'local' && region.control.agentSessionId === agentSessionId && runId === region.control.run.runId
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
  documentGeneration: () => number, readProgress?: (due: number) => void, checkpoints = [0, durationMs / 2],
  intervalMs = REPRESENTATIVE_SAMPLE_INTERVAL_MS) {
  const start = Math.floor(performance.now())
  let sampledAtMs = start
  let progressChecks = 0
  do {
    const elapsedMs = sampledAtMs - start
    const documentPid = window.webContents.getOSProcessId()
    const metric = rendererMetric(documentPid)
    const returnedAt = performance.now()
    destination.push({
      sampledAtMs, elapsedMs, collectionMs: (intervalMs === REPRESENTATIVE_SAMPLE_INTERVAL_MS ? Math.floor(returnedAt) : returnedAt) - sampledAtMs,
      documentPid, creationTime: metric?.creationTime ?? null,
      documentGeneration: documentGeneration(),
      workingSetKiB: metric?.memory.workingSetSize ?? null
    })
    if (elapsedMs >= durationMs) break
    const checkpoint = checkpoints[progressChecks]
    if (checkpoint !== undefined && elapsedMs >= checkpoint) {
      progressChecks++
      readProgress?.(checkpoint)
    }
    // Anchor deadlines to the start. An early timer waits again; a late timer never backfills a missed interval.
    const due = sampledAtMs + intervalMs - elapsedMs % intervalMs
    sampledAtMs = Math.floor(performance.now())
    while (sampledAtMs < due) {
      await delay(due - sampledAtMs)
      sampledAtMs = Math.floor(performance.now())
    }
  } while (true)
}

export async function measureRepresentativeWorkface(window: BrowserWindow, runtime: RuntimeController, fixturePath: string,
  inspectTerminal: ResourceProbeTerminalReader) {
  const workface = {
    hostMemoryBytes: totalmem(), rendererPid: 0, rendererCreationTime: null, documentGenerationChanges: 0, fixtureRevision: 0,
    restoredTabs: 0, restoredRegions: 0, restoredWorkspaces: 0
  }
  const evidence: RepresentativeResourceEvidence = {
    ...workface, restoredRuns: [], visibleRunId: '', alternateRunId: '', warmInputEcho: false, burstOutputBytes: 0,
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
  let paired: PairedEvidence | undefined
  let mode: PairedMode | undefined
  const restart = process.env?.AGENTMUX_DESKTOP_RESOURCE_RESTART === '1'
  let issue: string | null = null
  let loadedIdentity: DesktopClientObservation['main'] | null = null
  let lastTerminalObservation: unknown = null
  let originalRunCountAtRestore = 0
  let lastTarget: Terminal | undefined
  let failedPresentation: unknown = null
  let lastRestoreObservation: unknown = null
  try {
    const fixture: Fixture = JSON.parse(await readFile(fixturePath, 'utf8'))
    mode = fixture.mode
    if (mode) paired = { ...workface, restoredRuns: fixture.runs, scenes: [], continuity: null, restartInput: null }
    const [visible, , alternate] = fixture.runs
    if (!visible || !alternate || (!mode && visible.workspaceId === alternate.workspaceId)) throw new Error('Missing original Terminal fixture targets.')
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
      const { run } = await client.runtimeSubject(terminal.agentSessionId ? { kind: 'agent-session', agentSessionId: terminal.agentSessionId }
        : { kind: 'terminal-run', runId: terminal.runId })
      if (!run || run.runId !== terminal.runId || run.pid !== terminal.pid || run.state !== 'running') {
        throw new Error(`Original fixture Run ${terminal.runId} is unavailable or changed identity.`)
      }
      return run
    }
    originalRunCountAtRestore = (await Promise.all(fixture.runs.map(runFacts))).length
    const readView = async (terminal: Terminal) => {
      const view = await inspectTerminal(terminal.regionId, AbortSignal.timeout(3_000))
      lastTerminalObservation = { regionId: terminal.regionId, view: view ?? null }
      return view?.runId === terminal.runId && view.visible && view.liveReady && view.acceptsInput && !view.readOnly &&
        view.buffer.baseY > 0 ? view : undefined
    }
    const ready = async (terminal: Terminal) => await waitFor(`visible input-ready Terminal ${terminal.regionId}`, () => readView(terminal))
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
    if (paired && mode) {
      lastTarget = visible
      const { fixtureRevision, restoredTabs, restoredRegions, restoredWorkspaces, rendererPid, rendererCreationTime } = evidence
      Object.assign(paired, { fixtureRevision, restoredTabs, restoredRegions, restoredWorkspaces, rendererPid, rendererCreationTime })
      await runPair(window, fixture, mode, restart, paired, {
        documentGeneration, runFacts, observe, readView,
        readWorkbench: async () => {
          const { observation } = await rpc.call('app.inspect', {}, { signal: AbortSignal.timeout(4_000) })
          const result = parseDesktopClientObservation(observation)
          if (result.main.pid !== process.pid || !originalTerminals(result.workbench, fixture.runs))
            throw new Error('Original private Main or Region bindings changed.')
          return result.workbench
        },
        replay: async (before, marker, key) => {
          const replay = await client.readRunReplay({ runId: visible.runId }, before, 'raw')
          if (replay.run.runId !== visible.runId || replay.run.pid !== visible.pid || replay.gap) return undefined
          const bytes = Buffer.concat(replay.replay.map(chunk => Buffer.from(chunk.dataBytes)))
          // The fixture writes its burst and framed echo together, after any
          // earlier output. Replay can also include unrelated heartbeats.
          const frame = '\r\n' + marker + '\r\n'
          const at = bytes.indexOf(frame)
          const burst = key === 'p' ? REPRESENTATIVE_BURST_BYTES : 0
          if (at < burst) return undefined
          return { rawBytes: bytes.length, outputStart: before + at - burst, outputEnd: before + at + Buffer.byteLength(frame) }
        }
      })
    } else {
      await selectTerminal(visible)
      evidence.visibleRunId = visible.runId
      evidence.alternateRunId = alternate.runId
      evidence.warmInputEcho = await echo(visible, 'w') > 0
      const runs: RepresentativeResourceEvidence['restoredRuns'] = fixture.runs.map(run => ({ ...run, warm: [], activity: [], final: null }))
      evidence.restoredRuns = runs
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
    }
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
  if (paired && mode) {
    paired.documentGenerationChanges = documentGeneration()
    const result = evaluatePairedResources(mode, restart, paired)
    return { ...result, coverage: issue ? 'missing' : result.coverage, evidence: paired, loadedIdentity, issue,
      lastRestoreObservation, lastTerminalObservation, failedPresentation }
  }
  return { ...evaluateRepresentativeResourceBudget(evidence), loadedIdentity, originalRunCountAtRestore,
    lastRestoreObservation, lastTerminalObservation, failedPresentation, evidence, issue }
}

// This is a private fixture reader, not an input authority. Inspect the original
// mounted xterm; onRender confirms a visible row, not an OS compositor frame.
async function runPair(window: BrowserWindow, fixture: Fixture, mode: PairedMode, restart: boolean, evidence: PairedEvidence,
  { documentGeneration, runFacts, observe, readView, readWorkbench, replay }: {
    documentGeneration: () => number
    runFacts: (run: RunIdentity) => Promise<{ latestOutputBytes: number; acceptedInputBytes: number | null }>
    observe: (run: RunIdentity, check: RunCheck | RunWatermark, signal: AbortSignal) => Promise<void>
    readView: (run: Terminal) => Promise<unknown>
    readWorkbench: () => Promise<DesktopClientObservation['workbench']>
    replay: (offset: number, marker: string, key: PairedInput['key']) =>
      Promise<Pick<PairedInput, 'rawBytes' | 'outputStart' | 'outputEnd'> | undefined>
  }) {
  const primary = fixture.runs[0]
  const tab = fixture.tabs.find(tab => tab.regionId === primary?.regionId)
  if (!primary?.agentSessionId || !tab || !fixture.draft || !['long', 'rehearsal'].includes(mode) ||
    fixture.runs.length !== PAIRED_RUN_COUNT || new Set(fixture.tabs.map(tab => tab.id)).size !== PAIRED_TAB_COUNT ||
    new Set(fixture.tabs.map(tab => tab.regionId)).size !== PAIRED_TAB_COUNT || evidence.restoredTabs !== PAIRED_TAB_COUNT)
    throw new Error('Paired resource fixture is missing the original Agent, workface or draft.')
  const { regionId, workspaceId, agentSessionId, runId, pid } = primary
  const schedule = pairedSchedule(mode)
  const duration = schedule.reduce((sum, interval) => sum + interval.durationMs, 0)
  const checkpoints = pairedCheckpoints(mode)
  const activities = schedule.filter(interval => interval.phase === 'activity').map(interval => interval.startMs)
  let sequence = restart ? 2 * (1 + activities.length) : 0
  const renderer = async <T>(body: string): Promise<T> => await window.webContents.executeJavaScript(`(async () => {
    const term = (${findVisibleTerminal.toString()})(${JSON.stringify(regionId)})
    const visible = el => el?.getClientRects().length && !el.closest('[hidden],[inert]') && getComputedStyle(el).visibility === 'visible'
    ${body}
  })()`)
  const reader = async (scene: PairedScene['scene']) => {
    if (documentGeneration() || !window.isVisible() || window.webContents.getOSProcessId() !== evidence.rendererPid ||
      !await readView(primary)) return undefined
    return await renderer<boolean>(`
      const focus = document.querySelector('.global-focus-surface')
      return !!term && document.visibilityState === 'visible' && visible(term.element) &&
        Boolean(visible(focus)) === ${scene === 'focus'} &&
        [...document.querySelectorAll('.xterm')].filter(visible).length === 1
    `) ? true : undefined
  }
  const originalSelection = async (scene: PairedScene['scene']) => {
    const state = await readWorkbench()
    if (scene === 'focus') return state.mainSurface === 'agents' && state.focus.executionSessionId === agentSessionId ? true : undefined
    const layout = state.layouts[workspaceId]
    return state.mainSurface === 'workbench' && state.activeWorkspaceId === workspaceId && layout?.activeGroupId === tab.groupId &&
      layout.groups.some(group => group.id === tab.groupId && group.activeTabId === tab.id) &&
      state.tabs.some(item => item.id === tab.id && item.layout.activeRegionId === regionId) ? true : undefined
  }
  const input = async (scene: PairedScene['scene'], key: PairedInput['key'], deadline = Infinity): Promise<PairedInput> => {
    const marker = 'resource-probe-echo:' + key + ':' + ++sequence
    const { acceptedInputBytes: inputBefore, latestOutputBytes } = await runFacts(primary)
    if (!await reader(scene) || inputBefore === null) throw new Error('Original reader or input cursor unavailable.')
    const armed = await renderer<boolean>(`
      const target = term?.element.querySelector('.xterm-helper-textarea')
      if (!visible(target)) return false
      target.focus()
      if (document.activeElement !== target || !document.hasFocus()) return false
      const marker = ${JSON.stringify(marker)}
      const marked = (start, end) => {
        const b = term.buffer.active
        for (let row = start; row <= end; row++)
          if (b.getLine(b.viewportY + row)?.translateToString(true).trim() === marker) return true
        return false
      }
      if (marked(0, term.rows - 1)) return false
      window.__resourceVisibleEcho = new Promise(resolve => {
        const done = value => { clearTimeout(timer); subscription.dispose(); resolve(value) }
        const timer = setTimeout(() => done(false), 5000)
        const subscription = term.onRender(({start, end}) => {
          if (visible(term.element) && marked(start, end)) done(true)
        })
      })
      return true
    `)
    const sentAtMs = performance.now()
    if (!armed || sentAtMs >= deadline || documentGeneration() || window.webContents.getOSProcessId() !== evidence.rendererPid)
      throw new Error('Original reader lost focus or activity window before input.')
    window.webContents.sendInputEvent({ type: 'char', keyCode: key })
    const [renderedAtMs, raw] = await Promise.all([
      window.webContents.executeJavaScript('window.__resourceVisibleEcho').then(visible => {
        if (visible !== true) throw new Error('Original xterm did not render the new visible echo.')
        return performance.now()
      }),
      waitFor('new same-Run raw echo and acknowledged keyboard input', async () => {
        const output = await replay(latestOutputBytes, marker, key)
        if (!output) return undefined
        const after = await runFacts(primary)
        if (after.acceptedInputBytes === null || after.acceptedInputBytes <= inputBefore) return undefined
        return { ...output, rawAtMs: performance.now(), inputBefore, inputAfter: after.acceptedInputBytes }
      })
    ])
    return { key, sequence, runId, sentAtMs, renderedAtMs, ...raw }
  }

  const open = async (scene: PairedScene['scene']) => {
    if (scene === 'terminal') await selectWorkspace(window, workspaceId)
    const selector = scene === 'focus'
      ? `.global-focus-surface button.focus-context[data-session-id=${JSON.stringify(agentSessionId)}]`
      : `button.workbench-tab[data-workbench-tab-id=${JSON.stringify(tab.id)}]`
    await waitFor('original ' + scene + ' entry', async () => await renderer<boolean>(`
      const target = [...document.querySelectorAll(${JSON.stringify(selector)})].find(visible)
      if (!target) return false
      target.click()
      return true
    `) || undefined)
    await waitFor('original ' + scene + ' selection', () => originalSelection(scene))
    await waitFor('single active original ' + scene + ' reader', () => reader(scene))
  }
  const measure = async (scene: PairedScene['scene']) => {
    await open(scene)
    const result: PairedScene = { scene, inputs: [], samples: [], checkpoints: [], final: [] }
    evidence.scenes.push(result)
    result.inputs.push(await input(scene, 'w'))
    // Let the millisecond sample clock advance beyond both preheat receipts.
    await delay(1)
    const end = new AbortController()
    let actionIssue: unknown
    const sampleProgress = (dueMs: number) => {
      if (activities.includes(dueMs) && !actionIssue) {
        const start = result.samples[0]!.sampledAtMs
        void input(scene, 'p', start + dueMs + REPRESENTATIVE_ACTIVITY_MS).then(value => {
          if (!end.signal.aborted) result.inputs.push(value)
        }, error => { actionIssue = error })
      }
      const check: RunCheck = { requestedAtMs: performance.now(), returnedAtMs: null }
      void reader(scene).then(ok => {
        if (end.signal.aborted) return
        if (!ok) check.issue = 'Original reader unavailable'
        check.returnedAtMs = performance.now()
      }, () => { if (!end.signal.aborted) check.issue = 'Original reader observation failed' })
      const runs = fixture.runs.map(run => {
        const read: RunWatermark = { requestedAtMs: performance.now(), returnedAtMs: null, outputBytes: null }
        void observe(run, read, end.signal)
        return read
      })
      result.checkpoints.push({ dueMs, reader: check, runs })
    }
    try { await sampleWindow(window, result.samples, duration, documentGeneration, sampleProgress, checkpoints, PAIRED_SAMPLE_INTERVAL_MS) }
    finally { end.abort() }
    const deadline = AbortSignal.timeout(4_000)
    const final = fixture.runs.map(run => {
      const check = { requestedAtMs: performance.now(), returnedAtMs: null }
      result.final.push(check)
      return observe(run, check, deadline)
    })
    await Promise.race([Promise.all(final), new Promise<void>(resolve => {
      deadline.addEventListener('abort', () => resolve(), { once: true })
    })])
    if (actionIssue) throw actionIssue
    if (!await originalSelection(scene)) throw new Error('Original active scene changed during measurement.')
  }
  if (!restart) {
    await measure('focus')
    await measure('terminal')
    await renderer(`
      term.scrollLines(-Math.max(term.rows, 30))
      term.select(0, term.buffer.active.viewportY, 8)
    `)
  }
  // On restart, do not click, scroll or focus a different Region to manufacture restoration.
  await waitFor('restored active Agent Region', () => originalSelection('terminal'))
  await waitFor('restored visible Agent', () => reader('terminal'))
  evidence.continuity = await waitFor('original draft, history and selection', async () => {
    const reading = await renderer<{ draft: string; topLine: string; selection: string; selectionRow: number } | null>(`
      const b = term?.buffer.active, position = term?.getSelectionPosition()
      if (!position || b.viewportY >= b.baseY) return null
      const owner = term.element.closest('[data-workbench-region-id]')
      const composer = owner?.querySelector('.agent-input-stack .composer__editor [role="textbox"]')
      if (!visible(composer)) return null
      const draft = composer.textContent
      const saved = JSON.parse(await window.agentmux.ui.readWorkbenchState()).state
      if (!draft || saved.agentComposerDrafts?.[${JSON.stringify(agentSessionId)}] !== draft) return null
      return { draft,
        topLine: b.getLine(b.viewportY)?.translateToString(true).trim(),
        selection: term.getSelection(), selectionRow: position.start.y - b.viewportY }
    `)
    if (!reading?.topLine || reading.draft !== fixture.draft || reading.selection?.length !== 8 ||
      !reading.topLine.startsWith(reading.selection) || reading.selectionRow !== 0) return undefined
    return { workspaceId, groupId: tab.groupId, tabId: tab.id, regionId, agentSessionId, runId, pid, ...reading }
  })
  if (restart) {
    await renderer('term.scrollToBottom()')
    evidence.restartInput = await input('terminal', 'r')
  }
}
