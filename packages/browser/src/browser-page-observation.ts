import { randomBytes } from 'node:crypto'
import type { BrowserPageNode, BrowserPageSnapshot } from './model/page.js'
import type { BrowserScopedSnapshot, BrowserSnapshotObservation } from './model/browser-snapshot-query.js'
import type { BrowserPageRead } from './browser-page-interrupts.js'
import type { BrowserPageTransport } from './browser-page-transport.js'
import { captureBrowserPageObservation, type BrowserPageSnapshotInput } from './browser-page-snapshot.js'
import { parseBrowserSnapshotQuery, projectBrowserSnapshot, type NormalizedBrowserSnapshotQuery } from './browser-snapshot-query.js'
import { browserSnapshotBaseline, projectBrowserChanges, type BrowserSnapshotBaseline } from './browser-snapshot-changes.js'
import { BrowserRefLedgerUnavailableError, healRef, ledgerFromSnapshot, type BrowserRefLedger } from './browser-ref-ledger.js'
import { resolveBrowserRef } from './browser-ref-resolve.js'
import { BrowserLocalRecoveryFailure } from './browser-recovery-failure.js'

/**
 * 把一次 ref 解析的失败翻译成抛给脚本的异常。
 *
 * 三类失败对 Agent 意味着**三种不同的下一步**，所以每一句都说到那一步为止：重取快照、检查把手、
 * 页面已经换了。折成一句 "element not found" 会让 Agent 在三种情况下做同一件事，而其中两种是错的。
 */
function refFailureError(failure: Awaited<ReturnType<typeof resolveBrowserRef>> & { resolved: false }): Error {
  const { failure: reason } = failure
  if (reason.kind === 'unknown-ref') {
    return new Error(
      `No element ${reason.ref} in the current snapshot. Refs come from the snapshot that produced them — ` +
        'take a fresh snapshot() and use a ref from it.'
    )
  }
  if (reason.kind === 'stale-snapshot') {
    return new BrowserLocalRecoveryFailure(
      `The page navigated since that snapshot was taken (${reason.snapshotNavigationId} → ` +
        `${reason.currentNavigationId}), so every ref in it is void, ${reason.ref} included. Take a new snapshot().`,
      'locator-changed', 'not-dispatched'
    )
  }
  return new BrowserLocalRecoveryFailure(`Element ${reason.ref} is gone from the page (${reason.reason}). Take a new snapshot().`,
    'locator-changed', 'not-dispatched')
}

/**
 * 把一棵快照渲染成给 Agent 读的文本。
 *
 * 缩进表示结构，`@eN` 是可操作的把手。**缺失的 frame 附在末尾**——一张有洞的地图必须自己说明哪里
 * 有洞，否则 Agent 会把"没列出来"读成"页面上没有"。
 */
export function renderBrowserSnapshotText(snapshot: BrowserPageSnapshot & Pick<BrowserScopedSnapshot, 'changes'>, observation?: BrowserSnapshotObservation): string {
  const lines = [`${snapshot.title} — ${snapshot.url}`]
  if (observation) {
    lines.push(`(observation ${observation.scope.kind}, document ${observation.scope.document ?? 'all discovered documents'}: ${observation.fullObserved} observed, ${observation.scoped} scoped, ${observation.matched} matched, ${observation.returned} returned; truncated=${observation.truncated})`)
    if (observation.omittedFrames.length) lines.push(`(documents excluded by scope, not failed reads: ${observation.omittedFrames.join(', ')})`)
    if (observation.unlocated) lines.push(`(${observation.unlocated} nodes omitted because their viewport location could not be established)`)
  }
  const { changes } = snapshot
  if (changes?.kind === 'delta') {
    lines.push(`(changes delta: ${changes.added} added, ${changes.updated} updated, ${changes.removed} removed. Only refs listed here are current. Use snapshot() for all current refs.)`)
  } else if (changes) {
    lines.push(`(changes full: ${changes.reason})`)
  }
  for (const node of snapshot.nodes) {
    const indent = '  '.repeat(node.depth)
    const handle = node.ref === '' ? '' : `${node.ref} `
    const state = node.state ? Object.entries(node.state).map(([key, value]) => `${key}=${value}`).join(' ') : ''
    lines.push(`${indent}${handle}${node.role}: ${node.name}${state ? ` [${state}]` : ''}`)
  }
  for (const missing of snapshot.missingFrames) {
    lines.push(`(frame ${missing.frameId} could not be read: ${missing.reason})`)
  }
  return lines.join('\n')
}

/** Host facts needed for reads and lossy recovery, independent of the action dispatcher. */
export interface BrowserObservationContext {
  session: Pick<BrowserPageTransport, 'sendCommand' | 'frames' | 'frameDiscoveryFailure'>
  pageInfo(): Pick<BrowserPageSnapshot, 'url' | 'title' | 'navigationId'>
  readLedger(): Promise<BrowserRefLedger | null>
  writeLedger(ledger: BrowserRefLedger, warn?: (message: string) => void): Promise<void>
  /** The live page stays usable when cross-program recovery is unavailable. */
  ledgerWarning?(message: string): void
  signal?: AbortSignal
  /** Report a lossy match so the owner can qualify the outcome. */
  note(text: string): void
}
type Work = BrowserSnapshotObservation['work']

/** The full graph determines replay ordinals even when the caller saw just a delta. */
function replayTarget(graph: BrowserPageSnapshot, node: BrowserPageNode) {
  const { role, name } = node
  let ordinal = 0, count = 0
  for (const candidate of graph.nodes) {
    if (candidate.role !== role || candidate.name !== name) continue
    count++
    if (candidate === node) ordinal = count
  }
  return { role, name, ordinal, count }
}

/**
 * One page program owns its observation history. Only the latest publication
 * authorizes direct resolution. Internal reads never advance the comparison
 * baseline or displace the graph that issued the caller's handles.
 */
export function createBrowserPageObservation(context: BrowserObservationContext) {
  const { session } = context
  let published: { graph: BrowserPageSnapshot; issued: Set<string>; start: number } | null = null
  let baseline: BrowserSnapshotBaseline | null = null
  let recoveryGraph: BrowserPageSnapshot | null = null
  let counter = 0, reserved = 0
  let localPrefix: string | undefined
  let exceptionalRefs: Set<string> | undefined
  let prior: BrowserRefLedger | null | undefined

  // All ledger access is ordered. Only a successful read (including confirmed
  // absence) establishes the prior program's identity for the rest of this run.
  async function readPrior() {
    if (prior !== undefined) return prior
    const ledger = await context.readLedger()
    if (ledger && !counter) {
      for (const { ref } of ledger.entries) {
        const number = Number(/^@e(\d+)$/.exec(ref)?.[1])
        if (Number.isSafeInteger(number) && number > reserved) reserved = number
      }
      // v1 keeps no high water mark after a zero-ref publication. Older
      // files may also have exhausted the remaining safe integer range.
      if (!reserved || reserved >= 2 ** 52) {
        if (reserved) exceptionalRefs = new Set(ledger.entries.map(entry => entry.ref))
        reserved = freshRange()
      }
      counter = reserved
    } else if (ledger) {
      // A local publication preceded the first confirmed read. Never rewind
      // or let a recovered record grant authority to a spent local number.
      exceptionalRefs = new Set(ledger.entries.map(entry => entry.ref).filter(ref => Number(ref.slice(2)) > counter))
    }
    prior = ledger
    return ledger
  }

  function freshRange() {
    return 2 ** 48 + randomBytes(6).readUIntBE(0, 6)
  }

  function localOnly(error: unknown) {
    if (!(error instanceof BrowserRefLedgerUnavailableError)) throw error
    context.ledgerWarning?.(error.message)
    return error.phase
  }

  async function preparePublication() {
    try { await readPrior() } catch (error) {
      localOnly(error)
      if (!counter) counter = reserved = freshRange()
    }
  }

  function nextRef(): string {
    let ref: string
    do {
      if (!Number.isSafeInteger(counter + 1)) throw new Error('No distinct snapshot ref remains in this program. Start a new program on this Browser.')
      ref = `@e${++counter}`
    } while (exceptionalRefs?.has(ref))
    return ref
  }

  // Capture manipulates temporary objects in a shared CDP world. Order it
  // together with publication and persistence, never a whole wait or action.
  // Ordinary reads and wait probes need no ref allocation from the prior run.
  let tail = Promise.resolve()
  function ordered<T>(operation: () => Promise<T>): Promise<T> {
    const result = tail.then(operation)
    tail = result.then(() => {}, () => {})
    return result
  }

  function checkNavigation(navigationId: string) {
    if (context.pageInfo().navigationId !== navigationId) {
      throw new Error('The page navigated during snapshot capture. Take a new snapshot() of the current page.')
    }
  }

  async function capture(query?: NormalizedBrowserSnapshotQuery, withinTarget?: BrowserPageSnapshotInput['withinTarget'], work?: Work, signal = context.signal) {
    const { url, title, navigationId } = context.pageInfo()
    const { capture: snapshot, identity } = await captureBrowserPageObservation({
      send: session.sendCommand, frames: session.frames, url, title, navigationId,
      ...(signal ? { signal } : {}), ...(query ? { query, nextRef } : {}), ...(withinTarget ? { withinTarget } : {})
    })
    checkNavigation(navigationId)
    const discovery = session.frameDiscoveryFailure
    if (discovery !== null) {
      snapshot.missingFrames.push({
        frameId: '(undiscovered embedded documents)',
        reason: `Frame discovery was incomplete (${discovery}). Some embedded documents may be missing; ` +
          'see identified missingFrames and retry snapshot(). Already observed documents remain available.'
      })
    }
    const { scopeFacts, ...graph } = snapshot
    if (work) {
      for (const key of ['axTrees', 'axNodes', 'layoutTrees', 'cdpCommands'] as const) work[key] += scopeFacts.work[key]
      scopeFacts.work = work
    }
    return { graph, scopeFacts, identity }
  }

  async function handleIn(graph: BrowserPageSnapshot, ref: string) {
    const node = graph.nodes.find(candidate => candidate.ref === ref)
    const send = node?.sessionId ? session.frames.get(node.sessionId) : session.sendCommand
    const resolution = await resolveBrowserRef({
      snapshot: graph, ref, send: session.sendCommand, frames: session.frames,
      currentNavigationId: context.pageInfo().navigationId
    })
    if (!resolution.resolved) throw refFailureError(resolution)
    if (!node || !send || (node.sessionId && session.frames.get(node.sessionId) !== send)) {
      throw new BrowserLocalRecoveryFailure(`The frame holding ${ref} went away. Take a new snapshot().`, 'locator-changed', 'not-dispatched')
    }
    return { objectId: resolution.objectId, send, node: structuredClone(node), navigationId: graph.navigationId,
      replayTarget: replayTarget(graph, node) }
  }

  // The monotonically allocated interval replaces an ever-growing expired-ref set.
  // Membership of an interval never grants authority. Only the issued set can.
  async function recover(ref: string, work?: Work) {
    // Local refs never enter the persistent ledger, even after access recovers.
    if (ref.startsWith('@e0')) throw new Error(`${ref} is local to its original snapshot. Use the latest snapshot().`)
    if (/^@e[1-9]\d*$/.test(ref) && !exceptionalRefs?.has(ref)) {
      const number = Number(ref.slice(2))
      if (published && number > reserved && number < published.start) {
        throw new Error(`${ref} was superseded by a later snapshot in this run. Use a ref from the latest snapshot().`)
      }
      if (number > reserved && number <= counter) {
        throw new Error(published
          ? `${ref} was not issued to this request. Use a ref from the latest snapshot().`
          : `No current snapshot for ${ref} on this page. Call snapshot() and use a ref from it.`)
      }
    }
    const ledger = await readPrior()
    if (!ledger) {
      throw new Error(!published
        ? `No current snapshot for ${ref} on this page and no earlier refs to recover. Call snapshot() and use a ref from it.`
        : `No element ${ref} in the current snapshot, and no earlier run left that ref on this ` +
          'Browser either. Take a fresh snapshot() and use a ref from it.')
    }
    // With no previous handle there is nothing a new AX tree could match.
    if (!ledger.entries.length) {
      throw new BrowserLocalRecoveryFailure(`No previous refs were retained for ${ref}. Take a new snapshot().`,
        'locator-changed', 'not-dispatched')
    }
    const graph = published?.graph ?? (recoveryGraph ??= (await capture(undefined, undefined, work)).graph)
    const heal = healRef(ledger, ref, graph)
    if (!heal.healed) throw new BrowserLocalRecoveryFailure(heal.reason, 'locator-changed', 'not-dispatched')
    context.note(heal.note)
    return await handleIn(graph, heal.node.ref)
  }

  function resolve(ref: string) {
    return published?.issued.has(ref) ? handleIn(published.graph, ref) : ordered(() => recover(ref))
  }

  /** Upload and structured reads cannot use the prior run's lossy recovery. */
  async function resolveLatest(ref: string, purpose: 'upload' | 'structured') {
    const source = published
    if (!source?.issued.has(ref)) {
      throw new Error(purpose === 'upload'
        ? 'Upload requires a ref issued by the latest snapshot in this run. Take a fresh snapshot and choose the actual file input.'
        : 'Structured withinRef requires an issued ref from this run’s latest snapshot(). Take a current snapshot before extraction.')
    }
    const target = await handleIn(source.graph, ref)
    return { ...target, isCurrent: () => source === published && context.pageInfo().navigationId === target.navigationId &&
      (!target.node.sessionId || session.frames.get(target.node.sessionId) === target.send) }
  }

  async function captureWithin(query: NormalizedBrowserSnapshotQuery, within: Awaited<ReturnType<typeof handleIn>>, work: Work, signal?: AbortSignal) {
    const { objectId, node, send, navigationId } = within
    try {
      checkNavigation(navigationId)
      return await capture(query, { objectId,
        ...(node.frameId ? { frameId: node.frameId } : {}),
        ...(node.sessionId ? { sessionId: node.sessionId } : {}) }, work, signal)
    } finally {
      await send('Runtime.releaseObject', { objectId }).catch(() => {})
      work.cdpCommands += 2 // DOM.resolveNode and release of the authorized handle.
    }
  }

  async function publishCapture(
    { graph, scopeFacts, identity }: Awaited<ReturnType<typeof capture>>,
    query: NormalizedBrowserSnapshotQuery,
    start: number,
    asText: boolean,
    read?: BrowserPageRead,
    requiredIndex?: number
  ) {
    context.signal?.throwIfAborted()
    checkNavigation(graph.navigationId)
    const projected = projectBrowserSnapshot(graph, scopeFacts, query, requiredIndex)
    const next = browserSnapshotBaseline(projected, identity, query)
    const result = query.changes === true ? projectBrowserChanges(baseline, next) : projected
    const issued = new Set(result.nodes.flatMap(node => node.ref ? [node.ref] : []))
    read?.commit()
    if (prior !== undefined) {
      const ledger = ledgerFromSnapshot(graph, issued)
      try { await context.writeLedger(ledger, context.ledgerWarning) } catch (error) {
        const phase = localOnly(error)
        // A positive decimal number whose write failed can be issued again by the
        // next program. Local-only handles use a leading zero and a per-program
        // prefix. The projection and graph share these exact returned nodes.
        if (phase !== 'after-replace' && issued.size) {
          localPrefix ??= `@e0${freshRange()}`
          issued.clear()
          for (const node of result.nodes) if (node.ref) {
            node.ref = localPrefix + node.ref.slice(2)
            issued.add(node.ref)
          }
        }
        // Only an unreadable source invalidates an earlier confirmed absence.
        if (phase === 'read' && prior === null) prior = undefined
      }
    }
    context.signal?.throwIfAborted()
    checkNavigation(graph.navigationId)
    const output = asText ? renderBrowserSnapshotText(result, result.observation) : structuredClone(result)
    published = { graph, issued, start }
    recoveryGraph = null
    baseline = next
    return output
  }

  function publish(options?: unknown, asText = false, read?: BrowserPageRead) {
    const query = parseBrowserSnapshotQuery(options)
    // A call queued behind an in-flight publication may not guess its future ref.
    const authorized = query.withinRef && published?.issued.has(query.withinRef)
    return ordered(async () => {
      read?.signal.throwIfAborted()
      const work = { axTrees: 0, axNodes: 0, layoutTrees: 0, cdpCommands: 0 }
      const ref = query.withinRef
      const current = ref && authorized && published?.issued.has(ref) ? published : null
      // Recovery needs confirmed history. Ordinary reads can still publish locally.
      if (!ref || current) await preparePublication()
      read?.signal.throwIfAborted()
      const within = ref ? await (current ? handleIn(current.graph, ref) : recover(ref, work)) : undefined
      const start = counter + 1
      const observed = within ? await captureWithin(query, within, work, read?.signal)
        : await capture(query, undefined, work, read?.signal)
      return await publishCapture(observed, query, start, asText, read)
    })
  }

  function elementProbe(name: string, exact: boolean, role?: string) {
    const work = { axTrees: 0, axNodes: 0, layoutTrees: 0, cdpCommands: 0 }
    const query = parseBrowserSnapshotQuery(undefined)
    // Queue one poll at a time. A miss consumes no issued numbers, history or
    // comparison state. Promote the private graph only after it actually matches.
    return (read: BrowserPageRead) => ordered(async () => {
      read.signal.throwIfAborted()
      const observed = await capture(undefined, undefined, work, read.signal)
      read.signal.throwIfAborted()
      const { nodes } = observed.graph
      const hit = nodes.findIndex(node => node.ref !== '' && (exact ? node.name === name : node.name.includes(name)) &&
        (role === undefined || node.role === role))
      if (hit < 0) return false
      await preparePublication()
      read.signal.throwIfAborted()
      const start = counter + 1
      for (const node of nodes) if (node.ref) node.ref = nextRef()
      return await publishCapture(observed, query, start, false, read, hit)
    })
  }

  function navigated() {
    published = null
    recoveryGraph = null
    // Keep the bounded prior observation only to explain the navigation fallback.
  }

  return { publish, elementProbe, resolve, resolveLatest, navigated }
}
