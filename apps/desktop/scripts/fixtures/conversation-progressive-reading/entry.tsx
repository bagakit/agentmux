import React from 'react'
import { createRoot } from 'react-dom/client'
import { App } from '../../../src/renderer/src/App'
import { DesktopClientUiProvider } from '../../../src/renderer/src/components/DesktopClientUiProvider'
import { useAppStore, prepareRendererUpdate } from '../../../src/renderer/src/store'
import { inspectConversationConsumers } from '../../../src/renderer/src/lib/conversation-consumer-observation'
import { api } from '../../../src/renderer/src/lib/api'
import { createConversationReadApi } from '../../../src/renderer/src/lib/conversation-read-api'
import { createRendererSessionEvents } from '../../../src/renderer/src/lib/session-events'
import { unwrapSessionObservationResult } from '../../../src/shared/session-observation-result'
import { unwrapSessionInputWriteResult } from '../../../src/shared/session-input-result'
import type { AgentMuxDesktopApi } from '../../../src/shared/contracts'
import type { Terminal } from '@xterm/xterm'
import { addWorkbenchRegion, createWorkbenchTab } from '../../../src/renderer/src/lib/workbench-tabs'
import { projectPersistedWorkbench } from '../../../src/renderer/src/lib/workbench-persistence'
import { desktopSpatialGraph } from '../../../src/renderer/src/lib/desktop-spatial-state'
import { createWorkspaceLayout } from '@agentmux/layout'
import { draft, surfacePending, sceneRows, appendRow } from './scene.mjs'
import { integrityReadReceipt } from './integrity.mjs'
import { tierScenes, tierGapScene, tierReadingInput, tierReadingReceipt } from './tiered-reading.mjs'
import { acceptedEarlierWindow, earlierRequestWindow } from './earlier-frame.mjs'
import { observeReadingTasks, POST_READABLE_OBSERVATION_MS } from './task-observation.mjs'
import { mailboxMessageKey } from '../../../src/renderer/src/lib/session-mailbox-messages'
import { conversationMessageSourceKey } from '@agentmux/client-ui/conversation-message-location'
import { markProgrammaticReadingScroll } from '@agentmux/client-ui/reading-scroll'
import type { ConversationReadWindow, ConversationTimelineReadInput } from '@agentmux/core/conversation'
import '../../../src/renderer/src/styles/index.css'

const boundary = (window as any).readingBoundary, request = boundary.request
const errors: string[] = []
const inputHistoryReads: { reference: Parameters<typeof api.sessions.readHistory>[0];
  input: Parameters<typeof api.sessions.readHistory>[1]; page: Awaited<ReturnType<typeof api.sessions.readHistory>> }[] = []
window.addEventListener('error', event => errors.push(event.error?.stack ?? event.message))
window.addEventListener('unhandledrejection', event => errors.push(event.reason?.stack ?? String(event.reason)))
const setup = await request('setup'), workspace = setup.config.workspaces[0]
const terminalInstances: Terminal[] = []
if (setup.terminalNeighbor) Object.assign(window, { terminals: terminalInstances })
api.config.get = async () => setup.config
api.providers.list = async (options?: any) => request('providers', options)
api.demands.list = async () => []
api.files.readDirectory = async () => []
api.files.observe = async () => {}
api.files.unobserve = async () => {}
api.scratch.listTopics = async () => []
api.workspaces.appearance = async () => ({ icon: null })
api.workspaces.listBranches = async () => ({ kind: 'not-a-git-repository', hostId: 'local', workspacePath: workspace.path })
api.sessions.snapshot = async () => request('snapshot')
api.sessions.onEvent = createRendererSessionEvents(listener => boundary.onEvent(listener))
for (const name of ['attach', 'detach', 'replay', 'resize', 'resolve', 'refresh', 'recover', 'historyPage', 'timeline', 'historySource', 'historySources', 'historyResource', 'inputMailbox'] as const) {
  (api.sessions as any)[name] = (...args: unknown[]) => request(name, ...args)
}
api.sessions.readHistory = async (reference, input) => {
  const page = await request('readHistory', reference, input)
  inputHistoryReads.push({ reference, input, page })
  return page
}
// These proof scenes contain no send intent. Any accidental control crosses a failing boundary.
api.sessions.write = (...args) => request('terminal-protocol', ...args)
const terminalEvents: Array<{ subscriber: string; run: string; bytes: number }> = []
const terminalIngress: Array<{ run: string; bytes: number }> = []
if (setup.terminalNeighbor) {
  const production = window.agentmux!.sessions
  const onEvent = createRendererSessionEvents(listener => production.onEvent(event => {
    const value = event.event
    if (value.type === 'terminal-output') terminalIngress.push({ run: value.run.runId, bytes: value.dataBytes.byteLength })
    listener(event)
  }))
  api.sessions.onEvent = (listener, control) => onEvent(event => {
    const value = event.event
    if (value.type === 'terminal-output' && control && control.kind !== 'host-observation')
      terminalEvents.push({ subscriber: control.run.runId, run: value.run.runId, bytes: value.dataBytes.byteLength })
    listener(event)
  }, control)
  api.sessions.attach = (...args) => production.attach(...args).then(unwrapSessionObservationResult)
  api.sessions.refreshAttachment = (...args) => production.refreshAttachment(...args).then(unwrapSessionObservationResult)
  api.sessions.detach = production.detach
  api.sessions.replay = (...args) => production.replay(...args).then(unwrapSessionObservationResult)
  api.sessions.resize = production.resize
  api.sessions.write = (...args: Parameters<AgentMuxDesktopApi['sessions']['write']>) => production.write(...args).then(result => { unwrapSessionInputWriteResult(result) })
}
for (const name of ['paste', 'stop', 'submitPrompt', 'respondInteraction'] as const) {
  (api.sessions as any)[name] = (...args: unknown[]) => request('unexpected-control', name, ...args)
}
api.ui.writeClipboardText = async text => request('copy', text)
api.ui.requestStorageFlush = async () => request('flush')
api.spatial.read = async () => request('spatial-read')
api.spatial.commit = input => request('spatial-commit', input)
api.spatial.onChange = listener => boundary.onSpatial(listener)
const events: unknown[] = []
const mark = (type: string, detail?: unknown) => {
  if (setup.continuity) {
    const at = performance.now()
    events.push({ type, at, detail })
    return at
  }
  const feed = document.querySelector<HTMLElement>('.activity-feed')
  const selected = (window as any).readingSelectedBody as HTMLElement | undefined
  events.push({ type, at: performance.now(), detail, top: feed?.scrollTop, height: feed?.scrollHeight,
    selectedTop: selected?.isConnected ? selected.getBoundingClientRect().top : null,
    selection: getSelection()?.toString(), selectedConnected: selected?.isConnected })
}
for (const type of ['wheel', 'scroll', 'selectionchange']) document.addEventListener(type, event => {
  if (type === 'selectionchange' || event.target instanceof Element && event.target.closest('.activity-feed'))
    mark(type, event instanceof WheelEvent ? { deltaY: event.deltaY, trusted: event.isTrusted } : undefined)
}, { capture: true, passive: true })
if (setup.directionInput) for (const type of ['keydown', 'touchstart', 'touchmove', 'touchend']) document.addEventListener(type, event => {
  if (event.target instanceof Element && event.target.closest('.activity-feed'))
    mark(type, { trusted: event.isTrusted, ...(event instanceof KeyboardEvent ? { key: event.key } : {}) })
}, { capture: true, passive: true })
let nativeCut: string | undefined
let released: { pending: object; returned?: { id: string; revision: number } } | undefined
let held: { hostId: string; agentSessionId: string; consumerId: string; id: string; revision: number;
  pending?: object; received: boolean; release?: () => void } | undefined
const reads: unknown[] = [], reader = createConversationReadApi(boundary.conversation)
const pendingCalls = new Set<{ method: string; input: unknown; started: number }>()
type FirstReadingPresentation = { pending: boolean; visible: boolean }
let firstReadingPresentation: Promise<FirstReadingPresentation> | undefined
Object.assign(api.conversation, reader)
for (const method of ['readAgentConversation', 'readConversationChanges'] as const) {
  api.conversation[method] = (async (input: any, options: any) => {
    input = tierReadingInput(input, setup.scene)
    const started = performance.now()
    const pending = { method, input, started }; pendingCalls.add(pending)
    mark('read-start', { method, input })
    const hold = held && !held.pending ? held : undefined
    const requestWindow = hold && earlierRequestWindow(reads, hold, method, input)
    if (hold && requestWindow) hold.pending = pending
    try {
      let first: typeof firstReadingPresentation
      if (setup.directionInput && method === 'readAgentConversation' && !firstReadingPresentation &&
        input.hostId === 'local' && input.agentSessionId === ids.sessionId && !input.cursor && !input.view && !input.record && !input.anchor) {
        // A real frame must expose the waiting state before the original reply can be accepted.
        first = firstReadingPresentation = new Promise(resolve => requestAnimationFrame(() => {
          const caption = feed()?.querySelector('.activity-feed__reading-caption strong')
          resolve({ pending: Boolean(caption), visible: caption?.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) === true })
        }))
      }
      const result = await (reader[method] as any)(input, options)
      if (first) await first
      if (hold && requestWindow) {
        if (held !== hold || hold.pending !== pending || readingConsumer()?.consumerId !== hold.consumerId ||
          result.window.id !== requestWindow.id || result.window.revision < requestWindow.revision)
          throw new Error('The delayed earlier response left its original reading consumer')
        hold.received = true
        mark('held-earlier-response', { consumerId: hold.consumerId, started, cursor: input.cursor,
          window: { id: result.window.id, revision: result.window.revision } })
        await new Promise<void>(resolve => { hold.release = resolve })
      }
      const native = result.window?.checkpoint?.frontier?.cuts?.find((cut: any) => cut.kind === 'native')
      if (native) nativeCut = native.checkpoint.cursor
      mark('read-end', { method, input, window: result.window })
      if (released?.pending === pending) released.returned = { id: result.window.id, revision: result.window.revision }
      reads.push({ method, started, ended: performance.now(), input, window: result.window, records: result.items?.length,
        ...(setup.scene === 'integrity' ? { integrity: integrityReadReceipt(result) } : {}),
        ...(tierScenes.includes(setup.scene) || setup.scene === tierGapScene ? { tier: tierReadingReceipt(input, result, started) } : {}) })
      return result
    } catch (error) {
      mark('read-failed', { method, started, code: (error as { code?: string })?.code, aborted: options?.signal?.aborted })
      throw error
    } finally { pendingCalls.delete(pending) }
  }) as any
}
for (const method of ['observeConversation', 'releaseConversationView'] as const) {
  api.conversation[method] = (async (...args: unknown[]) => {
    const pending = { method, input: args[0], started: performance.now() }; pendingCalls.add(pending)
    try {
      const result = await Reflect.apply(reader[method], reader, args)
      if (setup.scene === 'integrity' && method === 'releaseConversationView') mark('view-released', { input: args[0], result })
      return result
    }
    finally { pendingCalls.delete(pending) }
  }) as any
}
let ids = setup.ids
if (setup.phase === 'seed') {
  ids = await request('seed', setup.scene)
  let tab = createWorkbenchTab('reading-tab', { regionId: 'reading-region', kind: 'agent', phase: 'attached', workspaceId: workspace.id, sessionId: ids.sessionId })
  if (ids.terminal) tab = addWorkbenchRegion(tab, 'reading-region', 'right', {
    regionId: 'terminal-region', kind: 'terminal', phase: 'attached', workspaceId: workspace.id, sessionId: ids.terminal.id
  })
  const layout = createWorkspaceLayout('reading-group', [tab.id])
  const snapshot = await api.sessions.snapshot()
  await api.spatial.commit({ expectedRevision: 0, graph: desktopSpatialGraph({ ...useAppStore.getState(), config: setup.config,
    tabs: { [tab.id]: tab }, layouts: { [workspace.id]: layout }, sessions: snapshot.sessions }, []) })
  const { name, version } = useAppStore.persist.getOptions()
  localStorage.setItem(name, JSON.stringify({ version, state: {
    restoredWorkbench: projectPersistedWorkbench({ tabs: { [tab.id]: tab }, layouts: { [workspace.id]: layout } }),
    activeWorkspaceId: workspace.id, mainSurface: 'workbench', toolsOpen: false, projectRailOpen: false,
    viewModes: { [ids.sessionId]: 'activity' }, agentComposerDrafts: { [ids.sessionId]: draft },
    ...(setup.scene === 'surfaces' ? { agentSteerQueues: { [ids.sessionId]: [{ operationId: 'surface-paused-intent', runId: ids.runId, text: surfacePending, status: 'queued', awaitingExplicitSend: true, promptCondition: null, origin: 'manual' }] } } : {})
  } }))
}
if (setup.terminalNeighbor) {
  let original: Terminal | undefined
  const input = new Set<string>()
  for (const name of ['wheel', 'keydown', 'keypress', 'beforeinput', 'compositionstart', 'compositionupdate', 'compositionend']) {
    document.addEventListener(name, event => {
      const target = event.target instanceof Element ? event.target : null
      if (event.isTrusted && target?.closest('[data-workbench-region-id="terminal-region"]')) input.add(name)
    }, { capture: true, passive: true })
  }
  Object.assign(window, { liveTerminalProof() {
    const region = document.querySelector('[data-workbench-region-id="terminal-region"]')
    const terminal = terminalInstances.find(value => value.element && region?.contains(value.element))
    if (!terminal) return null
    original ??= terminal
    const bounds = terminal.element!.getBoundingClientRect(), buffer = terminal.buffer.active
    return {
      sameTerminal: terminal === original, termCount: terminalInstances.length,
      bounds: { width: bounds.width, height: bounds.height, x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 },
      grid: { cols: terminal.cols, rows: terminal.rows },
      focused: document.activeElement === terminal.textarea,
      parent: terminal.element!.closest('[data-workbench-region-id]')?.getAttribute('data-workbench-region-id'),
      color: buffer.getLine(buffer.viewportY)?.getCell(0)?.getFgColor(),
      preedit: terminal.element!.querySelector('.composition-view.active')?.textContent?.replaceAll('\u200e', '') ?? null,
      input: [...input],
      buffer: { type: buffer.type, base: buffer.baseY, viewport: buffer.viewportY,
        x: buffer.cursorX, y: buffer.cursorY, length: buffer.length,
        top: buffer.getLine(buffer.viewportY)?.translateToString(true), tail: buffer.getLine(buffer.length - 2)?.translateToString(true) },
      events: terminalEvents.slice(), ingress: terminalIngress.slice()
    }
  } })
}
const heavyIds = new Set([...sceneRows(setup.scene), appendRow(setup.scene, `desktop-${setup.phase}`), appendRow(setup.scene, `mobile-${setup.phase}`)]
  .filter(row => row.payload?.content?.some((part: any) => part.text?.length > 2000)).map(row => row.payload.id))
const mountedBodies = new WeakSet<Element>(), mountsBySource = new Map<string, number>()
const metrics = { frames: [] as number[], added: 0, removed: 0,
  heavyMounts: [] as { at: number; source: string; ordinal: number }[], firstReadable: null as unknown }
const frameEnds: number[] = []
function observeBodies(root: Element) {
  const bodies = [...(root.matches('.conversation-progressive-body') ? [root] : []), ...root.querySelectorAll('.conversation-progressive-body')]
  for (const body of bodies) {
    if (body.getAttribute('data-conversation-body-presented') !== 'true' || mountedBodies.has(body)) continue
    const source = body.closest<HTMLElement>('[data-message-source-key]')?.dataset.messageSourceKey
    if (!source) continue
    const id = JSON.parse(source).at(-1)
    if (!heavyIds.has(id)) continue
    mountedBodies.add(body)
    const ordinal = (mountsBySource.get(source) ?? 0) + 1; mountsBySource.set(source, ordinal)
    metrics.heavyMounts.push({ at: performance.now(), source, ordinal })
  }
}
let previousFrame: number | undefined
const frame = (now: number) => {
  if (previousFrame !== undefined) {
    metrics.frames.push(now - previousFrame)
    if (setup.continuity) frameEnds.push(now)
  }
  previousFrame = now
  if (!setup.continuity && !metrics.firstReadable) {
    const viewport = document.querySelector('.activity-feed'), bounds = viewport?.getBoundingClientRect()
    const readable = [...viewport?.querySelectorAll('.log-turn__body:not(.conversation-progressive-body__placeholder)') ?? []]
      .some(body => { const r = body.getBoundingClientRect(); return bounds && r.height > 0 && r.bottom > bounds.top && r.top < bounds.bottom })
    if (readable) metrics.firstReadable = { at: now, reads: reads.length, heavyMounts: metrics.heavyMounts.length,
      heavyShells: new Set([...viewport?.querySelectorAll<HTMLElement>('[data-message-source-key]') ?? []].map(node => node.dataset.messageSourceKey!)
        .filter(source => heavyIds.has(JSON.parse(source).at(-1)))).size,
      nodes: viewport?.querySelectorAll('*').length }
  }
  if (setup.continuity && !latestWitness) {
    latestWitness = nativeReadingWitness(`${setup.scene}-answer-96`, true)
  }
  requestAnimationFrame(frame)
}
requestAnimationFrame(frame)
const snapshotTasks = observeReadingTasks()
let continuityActivityAt: number | undefined
let continuityVisibility: DocumentVisibilityState | undefined
let continuityHidden = false
function waitForReadableWindow(readableAt: number, windowId: string) {
  const deadline = readableAt + POST_READABLE_OBSERVATION_MS
  return new Promise<number>((resolve, reject) => {
    let frame = 0
    const stop = () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('visibilitychange', checkVisibility)
    }
    const checkVisibility = () => {
      if (continuityVisibility === 'visible' && !continuityHidden && document.visibilityState === 'visible') return true
      stop()
      reject(new Error('The original reading workface was hidden during phase observation'))
      return false
    }
    const sample = () => {
      if (!checkVisibility()) return
      if ((frameEnds.at(-1) ?? 0) < deadline) { frame = requestAnimationFrame(sample); return }
      stop()
      const consumer = readingConsumer()
      const presented = Boolean(consumer?.matchesExpectedRun && consumer.accepted?.id === windowId &&
        consumer.gates.enabled && consumer.gates.visible && consumer.gates.activityShown &&
        consumer.viewport.connected && !consumer.viewport.hidden && consumer.viewport.width > 0 && consumer.viewport.height > 0)
      if (presented) resolve(deadline)
      else reject(new Error('The original reading window was replaced during phase observation'))
    }
    // The original rAF sampler keeps running. This waits for its frame past the
    // deadline without further DOM inspection or repeated IPC polling.
    if (checkVisibility()) {
      document.addEventListener('visibilitychange', checkVisibility)
      frame = requestAnimationFrame(sample)
    }
  })
}
async function observeAfterEarlier(earlierAt: number, frozenFrameCount: number, windowId: string) {
  const activityAt = continuityActivityAt
  if (activityAt === undefined) throw new Error('The original Activity intent is missing')
  const deadline = await waitForReadableWindow(earlierAt, windowId)
  const tasks = snapshotTasks()
  return { activityAt, earlierAt, deadline, visible: true, presented: true, frameEnds: frameEnds.slice(frozenFrameCount),
    longTaskObservation: PerformanceObserver.supportedEntryTypes.includes('longtask'),
    observedThrough: tasks.observation.observedThrough,
    longTaskEntries: tasks.longTaskEntries.filter(task =>
      task.startTime < deadline && task.startTime + task.duration > activityAt) }
}
new MutationObserver(changes => {
  if (setup.continuity) {
    if (changes.some(change => change.target instanceof Element && change.target.closest('.activity-feed'))) mark('dom-commit')
    return
  }
  for (const change of changes) {
    metrics.added += change.addedNodes.length; metrics.removed += change.removedNodes.length
    if (change.type === 'attributes' && change.target instanceof Element) observeBodies(change.target)
    for (const node of change.addedNodes) if (node instanceof Element) observeBodies(node)
  }
  if (changes.some(change => change.target instanceof Element && change.target.closest('.activity-feed'))) mark('dom-commit')
}).observe(document.getElementById('root')!, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-conversation-body-presented'] })
const feed = () => document.querySelector<HTMLElement>('[data-workbench-region-id="reading-region"] .activity-feed')
const rows = () => Array.from(feed()?.querySelectorAll<HTMLElement>('[data-conversation-layout-key], [data-message-source-key]') ?? [])
const readingConsumer = () => inspectConversationConsumers({ hostId: 'local', agentSessionId: ids.sessionId, expectedRunId: ids.runId })
  .consumers.find(item => item.location.regionId === 'reading-region')
let latestWitness: ReturnType<typeof nativeReadingWitness> = null
function nativeReadingWitness(recordId: string, inViewport: boolean) {
  const viewport = feed()
  const body = viewport?.querySelector<HTMLElement>(`[data-native-record-id="${CSS.escape(recordId)}"] .log-turn__body`)
  if (!viewport || !body?.textContent?.trim() || body.matches('.conversation-progressive-body__placeholder') ||
    body.querySelector('.conversation-progressive-body__placeholder')) return null
  const bounds = viewport.getBoundingClientRect(), rect = body.getBoundingClientRect()
  if (!rect.height || inViewport && (rect.bottom <= bounds.top || rect.top >= bounds.bottom)) return null
  const query = { hostId: 'local', agentSessionId: ids.sessionId, expectedRunId: ids.runId,
    records: [{ hostId: 'local', agentSessionId: ids.sessionId, source: { kind: 'native' as const,
      providerId: 'codex', nativeSessionId: ids.nativeSessionId, recordId } }] }
  const result = inspectConversationConsumers(query).consumers.find(item => item.location.regionId === 'reading-region')
  const accepted = result?.accepted
  if (!result?.matchesExpectedRun || !accepted?.membership[0]?.present || !result.rendered[0]?.messageExposed) return null
  const cut = accepted.checkpoint.frontier.cuts.find(cut => cut.kind === 'native')
  if (!cut || cut.kind !== 'native') return null
  const at = performance.now()
  return { at, epochAt: performance.timeOrigin + at, recordId, windowId: accepted.id, revision: accepted.revision, cut: cut.checkpoint.cursor }
}
function directionState(approaching = false) {
  const consumer = readingConsumer(), accepted = consumer?.accepted
  if (!accepted || !consumer.matchesExpectedRun || !consumer.watch.bound || consumer.watch.binding || consumer.dirty || consumer.held) return null
  const heldApproach = approaching && held?.received && held.consumerId === consumer.consumerId &&
    held.id === accepted.id && held.revision === accepted.revision
  if (!heldApproach && (consumer.inFlight || consumer.loading ||
    ('directionalReadPending' in consumer && consumer.directionalReadPending))) return null
  const activityReads = reads as { window: ConversationReadWindow; method: string; input: ConversationTimelineReadInput }[]
  const entry = activityReads.findLast(({ window }) =>
    window.complete && window.id === accepted.id && window.revision === accepted.revision)
  if (!entry) return null
  const originals = [...feed()?.querySelectorAll<HTMLElement>('[data-native-record-id]') ?? []]
    .flatMap(node => node.dataset.nativeRecordId?.startsWith(`${setup.scene}-answer-`) ? [node.dataset.nativeRecordId] : [])
  return { id: accepted.id, revision: accepted.revision, count: accepted.recordCount, navigation: entry.window.navigation,
    originals, readIndex: reads.length, eventIndex: events.length, navigationReadCount: activityReads.filter(({ method, input }) =>
      method === 'readAgentConversation' && input.cursor && !input.preserveCurrent).length }
}
// The separate selection trial positions a short wheel. The direction trial
// only receives the hit point and can never use this positioning helper.
function prepareDirection(direction: 'older' | 'newer', focusRecord: boolean) {
  const viewport = feed()!
  const bounds = viewport.getBoundingClientRect()
  const tail = viewport.querySelector<HTMLElement>('[data-conversation-reading-tail]')!
  const extent = tail.getBoundingClientRect().top - bounds.top + viewport.scrollTop
  viewport.scrollTop = direction === 'older' ? Math.min(160, Math.max(0, extent - bounds.height))
    : Math.max(0, extent - bounds.height - 160)
  markProgrammaticReadingScroll(viewport, 'navigation')
  return directionPoint(focusRecord)
}
function directionPoint(focusRecord: boolean) {
  const viewport = feed()!
  const bounds = viewport.getBoundingClientRect()
  if (focusRecord) {
    const target = [...viewport.querySelectorAll<HTMLElement>('.log-turn[tabindex="-1"]')].find(node => {
      const rect = node.getBoundingClientRect()
      return rect.height > 0 && rect.bottom > bounds.top + 40 && rect.top < bounds.bottom - 40
    })
    target?.focus({ preventScroll: true })
    if (!target || target !== viewport.ownerDocument.activeElement) throw Error('No original reading record accepted keyboard focus')
  } else if (viewport.contains(viewport.ownerDocument.activeElement)) (viewport.ownerDocument.activeElement as HTMLElement).blur()
  const x = bounds.left + bounds.width * .44, startY = bounds.top + bounds.height * .29, endY = bounds.top + bounds.height * .71
  if (!viewport.contains(document.elementFromPoint(x, startY))) throw Error('The native gesture would miss the original reader')
  return { x, startY, endY, top: viewport.scrollTop }
}
;(window as any).readingProof = {
  ids, reads, metrics, errors, events, mark,
  snapshotMetrics() {
    return { ...structuredClone(metrics), ...(setup.continuity ? { frameEnds: [...frameEnds] } : {}), ...snapshotTasks() }
  },
  observeAfterEarlier, waitForReadableWindow,
  inFlightCalls() { return [...pendingCalls] },
  consumer: readingConsumer,
  directionState,
  ...(setup.directionInput ? { directionPoint } : { prepareDirection }),
  inputHistoryReads,
  originalInput(recordId: string) {
    const original = inputHistoryReads.findLast(({ reference, input, page }) => reference.hostId === 'local' &&
      reference.agentSessionId === ids.sessionId && input.source === 'native' && input.kind === 'user-message' &&
      page.hostId === 'local' && page.sourceHostId === 'local' && page.agentSessionId === ids.sessionId && page.source === 'native' &&
      page.nativeSource?.providerId === 'codex' && page.nativeSource.nativeSessionId === ids.nativeSessionId &&
      page.userMessages?.some(message => message.agentSessionId === ids.sessionId && message.rawId === recordId &&
        message.source.kind === 'native' && message.source.providerId === page.nativeSource!.providerId &&
        message.source.nativeSessionId === page.nativeSource!.nativeSessionId && message.source.recordId === recordId))
    const message = original?.page.userMessages?.find(message => message.agentSessionId === ids.sessionId && message.rawId === recordId &&
      message.source.kind === 'native' && message.source.providerId === original.page.nativeSource!.providerId &&
      message.source.nativeSessionId === original.page.nativeSource!.nativeSessionId && message.source.recordId === recordId)
    return original && message ? { reference: original.reference, input: original.input, sourceHostId: original.page.sourceHostId,
      nativeSource: original.page.nativeSource, revision: original.page.revision, message,
      key: mailboxMessageKey({ message }), sourceKey: conversationMessageSourceKey(ids.sessionId, message.source) } : null
  },
  nativeCut() { return nativeCut },
  latestWitness: () => latestWitness,
  firstReadingPresentation: () => firstReadingPresentation,
  nativeReadingWitness,
  earlierWitness(previous: readonly string[]) {
    const original = new Set(previous)
    for (const row of feed()?.querySelectorAll<HTMLElement>('[data-native-record-id]') ?? []) {
      const id = row.dataset.nativeRecordId
      if (!id || original.has(id) || !id.startsWith(`${setup.scene}-answer-`)) continue
      const witness = nativeReadingWitness(id, false)
      if (witness) return witness
    }
    return null
  },
  appendDisposition(priorCut: string, recordId: string, allowHeld = true) {
    const consumer = inspectConversationConsumers({ hostId: 'local', agentSessionId: ids.sessionId, expectedRunId: ids.runId,
      records: [{ hostId: 'local', agentSessionId: ids.sessionId, source: { kind: 'native', providerId: 'codex', nativeSessionId: ids.nativeSessionId, recordId } }]
    }).consumers.find(item => item.location.regionId === 'reading-region')
    if (!consumer || consumer.inFlight || consumer.loading) return null
    const changed = (frame: NonNullable<typeof consumer>['accepted']) => {
      const cut = frame?.checkpoint.frontier.cuts.find(cut => cut.kind === 'native')
      return cut?.kind === 'native' && cut.checkpoint.cursor !== priorCut && frame?.membership[0]?.present === true
    }
    return changed(consumer.accepted) || allowHeld && consumer.held && changed(consumer.pending) ? consumer : null
  },
  holdEarlier() {
    const consumer = readingConsumer(), window = acceptedEarlierWindow(reads, consumer?.accepted)
    held = { hostId: 'local', agentSessionId: ids.sessionId, consumerId: consumer!.consumerId,
      id: window.id, revision: window.revision, received: false }
    mark('hold-earlier-installed', { consumerId: consumer!.consumerId,
      accepted: { id: window.id, revision: window.revision }, publishedOlderCursor: window.navigation.older })
  },
  heldEarlier() { return held?.received === true },
  discardUnusedHold() { if (!held?.received) held = undefined },
  releaseEarlier() { if (!held?.release || !held.pending) throw new Error('No original response to release'); released = { pending: held.pending }; mark('release-earlier-response'); held.release(); held = undefined },
  releasedEarlier() {
    if (!released?.returned) return null
    const result = inspectConversationConsumers({ hostId: 'local', agentSessionId: ids.sessionId, expectedRunId: ids.runId })
    const consumer = result.consumers.find(item => item.location.regionId === 'reading-region')
    const expected = released.returned
    const matches = (frame: typeof consumer.accepted) => frame?.id === expected.id && frame.revision >= expected.revision
    return consumer && !consumer.inFlight && !consumer.loading && (matches(consumer.accepted) || consumer.held && matches(consumer.pending)) ? { expected, consumer } : null
  },
  state() { const state = useAppStore.getState(); return { ...projectPersistedWorkbench(state), drafts: state.agentComposerDrafts, viewModes: state.viewModes, activeWorkspaceId: state.activeWorkspaceId, mainSurface: state.mainSurface } },
  inspect() { const node = feed(), rect = node?.getBoundingClientRect(); return { hasFeed: !!node, scrollTop: node?.scrollTop, scrollHeight: node?.scrollHeight, clientHeight: node?.clientHeight,
    rows: rows().map(row => ({ key: row.dataset.conversationLayoutKey ?? row.dataset.messageSourceKey, top: row.getBoundingClientRect().top, text: row.textContent?.slice(0, 80) })),
    firstVisible: rows().find(row => { const r = row.getBoundingClientRect(); return rect && r.bottom > rect.top && r.top < rect.bottom })?.dataset.messageSourceKey,
    allNodes: node?.querySelectorAll('*').length, bodyElements: node?.querySelectorAll('.log-turn__body:not(.conversation-progressive-body__placeholder), .conversation-markdown, .markdown-content').length,
    selection: window.getSelection()?.toString(), activeTag: document.activeElement?.tagName } },
  async flush() { prepareRendererUpdate(); await request('flush') }
}
const root = createRoot(document.getElementById('root')!)
if (setup.continuity) {
  continuityVisibility = document.visibilityState
  document.addEventListener('visibilitychange', () => { if (document.visibilityState !== 'visible') continuityHidden = true })
  continuityActivityAt = mark('activity-reading-start', { sessionId: ids.sessionId, regionId: 'reading-region' })
}
root.render(<DesktopClientUiProvider><App /></DesktopClientUiProvider>)
