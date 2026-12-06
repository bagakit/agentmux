import type { BrowserPageNode } from './model/page.js'
import { BrowserLocalRecoveryFailure } from './browser-recovery-failure.js'
import type { BrowserCdpSender } from './browser-page-snapshot.js'
import type { BrowserNativeInput } from './browser-page-transport.js'
import {
  SCROLL_INTO_VIEW, BROWSER_NATIVE_INPUT_WORLD, OWNS_HIT_DECLARATION, PREPARE_POINTER_WITNESS_DECLARATION, PREPARE_TOUCH_WITNESS_DECLARATION, PREPARE_TEXT_DECLARATION, SET_PICKER_VALUE_DECLARATION, READ_TEXT_DECLARATION, RESTORE_TEXT_FOCUS_DECLARATION, nativeKeyFor, parseKeyChord, editingCommandFor, FOCUS_FOR_KEY_DECLARATION
} from './browser-page-input-scripts.js'
import type { createBrowserPageObservation } from './browser-page-observation.js'
import { pageAuthoredText, requireString, type BrowserPageActionScope, type BrowserPageContext } from './browser-page-context.js'

/** Center of the first content quad with area. Inline boxes that wrap lines have several quads. */
function quadCenter(quads: unknown, fraction = 0.5): { x: number; y: number } | null {
  if (!Array.isArray(quads)) return null
  for (const quad of quads) {
    if (!Array.isArray(quad) || quad.length !== 8 || !quad.every((value) => typeof value === 'number' && Number.isFinite(value))) continue
    const q = quad as number[]
    let doubled = 0
    for (let index = 0; index < 4; index += 1) {
      const next = (index + 1) % 4
      doubled += q[index * 2]! * q[next * 2 + 1]! - q[next * 2]! * q[index * 2 + 1]!
    }
    if (Math.abs(doubled) < 1e-6) continue
    return { x: ((q[0]! + q[6]!) * (1 - fraction) + (q[2]! + q[4]!) * fraction) / 2,
      y: ((q[1]! + q[7]!) * (1 - fraction) + (q[3]! + q[5]!) * fraction) / 2 }
  }
  return null
}

/** click's options: {button: 'left'|'middle'|'right', count: 1|2}. Refused before anything is resolved, so a typo never clicks. */
export function clickOptions(raw: unknown): { button: 'left' | 'middle' | 'right'; count: 1 | 2 } {
  if (raw === undefined) return { button: 'left', count: 1 }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new TypeError('click options are {button, count}.')
  const { button = 'left', count = 1, ...rest } = raw as { button?: unknown; count?: unknown }
  if (Object.keys(rest).length) throw new TypeError(`click does not take ${Object.keys(rest).map(key => JSON.stringify(key)).join(', ')}; it takes {button, count}.`)
  if (button !== 'left' && button !== 'middle' && button !== 'right') throw new TypeError('click button is "left", "middle" or "right".')
  if (count !== 1 && count !== 2) throw new TypeError('click count is 1 or 2.')
  return { button, count }
}

type InputContext = Pick<BrowserPageContext, 'session' | 'pageInfo' | 'signal' | 'remainingMillis' |
  'note' | 'recordTarget' | 'beforeAction' | 'actionFeedback' | 'beginNativeInput' | 'inputScale'>

/** One program shares the gesture lock, original ref resolver and host dispatch receipt. */
export function createBrowserPageInput(context: InputContext, resolve: ReturnType<typeof createBrowserPageObservation>['resolve']) {
  const { session } = context
  const beginNativeInput = (): Promise<BrowserNativeInput> | BrowserNativeInput =>
    context.beginNativeInput?.() ?? { input: command => command(), end: () => {} }

  function dispatched(scope: BrowserPageActionScope | undefined) {
    // Decoration observes an acknowledged input. It cannot change or delay its result.
    try { void Promise.resolve(scope?.dispatched?.()).catch(() => {}) } catch { /* Decoration only. */ }
  }

  /** Resolves the ref, records its semantic target and passes the first dispatch guard. Every action starts here. */
  async function actionTarget(scope: BrowserPageActionScope | undefined, ref: string, endpoint?: 'destination') {
    const { objectId, send, node, navigationId, replayTarget } = await resolve(ref)
    const actionFeedback = scope?.feedback ?? context.actionFeedback
    const beforeAction = scope?.beforeAction ?? context.beforeAction
    const guard = () => {
      beforeAction?.()
      if (context.pageInfo().navigationId !== navigationId) throw new BrowserLocalRecoveryFailure(
        'The original document changed before this action was dispatched. Take a new snapshot().', 'locator-changed', 'not-dispatched')
      if (node.sessionId && session.frames.get(node.sessionId) !== send) throw new BrowserLocalRecoveryFailure(
        'The original frame sender changed before this action was dispatched. Take a new snapshot().', 'locator-changed', 'not-dispatched')
    }
    const recordTarget = scope?.recordTarget ?? context.recordTarget
    recordTarget?.(replayTarget, endpoint)
    guard()
    return { objectId, send, node, guard, actionFeedback }
  }

  /** A failure that happened before any input reached the page; local recovery may retry it after a new snapshot. */
  function notDispatched(message: string): BrowserLocalRecoveryFailure {
    return new BrowserLocalRecoveryFailure(message, 'locator-changed', 'not-dispatched')
  }

  /**
   * Where a native press on this target lands, in top-level `Input.*` coordinates, after proving the
   * target is the topmost node at that point.
   *
   * Nothing is sent to the page here. A target without a box, one covered by another element, or one
   * in a frame whose position in the top-level page cannot be established is refused before input.
   */
  async function nativePoint(ref: string, send: BrowserCdpSender, objectId: string, node: BrowserPageNode, world: number, fraction = 0.5) {
    const quads = await read<{ quads?: unknown }>(send, 'DOM.getContentQuads', { objectId })
    const local = quadCenter(quads.value?.quads, fraction)
    if (!local) throw notDispatched(`${ref} has no visible box to click${quads.reason}. Nothing was pressed; inspect the page or take a new snapshot().`)
    const x = Math.round(local.x), y = Math.round(local.y)
    const located = await read<{ backendNodeId?: number; frameId?: string }>(send, 'DOM.getNodeForLocation',
      { x, y, includeUserAgentShadowDOM: false, ignorePointerEventsNone: false })
    const hit = located.value
    if (!hit?.backendNodeId) throw notDispatched(`The element at the center of ${ref} could not be checked${located.reason}, so whether it is covered is unknown. ` +
      'Nothing was pressed; retry after a new snapshot().')
    const covered = notDispatched(`${ref} is not the topmost element at its center: another element covers it, or its position could not be confirmed. ` +
      'Nothing was pressed; close what covers it or take a new snapshot().')
    if (hit.frameId && node.frameId && hit.frameId !== node.frameId) throw covered
    const resolved = await send('DOM.resolveNode', { backendNodeId: hit.backendNodeId, executionContextId: world })
      .catch(() => null) as { object?: { objectId?: string } } | null
    const hitObject = resolved?.object?.objectId
    if (!hitObject) throw covered
    try {
      const owned = await inWorld(send, objectId, OWNS_HIT_DECLARATION, [{ objectId: hitObject }])
      if (owned !== true) throw covered
    } finally { await send('Runtime.releaseObject', { objectId: hitObject }).catch(() => {}) }
    if (!node.sessionId) return { x, y }
    // Quads are relative to this CDP target's viewport, including its same-process descendants.
    // Translate its root once, rather than treating a descendant document as a top-level target.
    const unconverted = (reason: string) => notDispatched(`The position of the frame holding ${ref} in the top-level page could not be established${reason}, ` +
      'so a native press could land on the wrong element. Nothing was pressed; use an element of the top-level document or inspect the frame.')
    const tree = await read<{ frameTree?: { frame?: { id?: string } } }>(send, 'Page.getFrameTree', {})
    const rootFrameId = tree.value?.frameTree?.frame?.id
    if (!rootFrameId) throw unconverted(tree.reason)
    const owner = await read<{ backendNodeId?: number }>(session.sendCommand, 'DOM.getFrameOwner', { frameId: rootFrameId })
    const ownerId = owner.value?.backendNodeId
    const box = ownerId === undefined ? owner
      : await read<{ model?: { content?: number[] } }>(session.sendCommand, 'DOM.getBoxModel', { backendNodeId: ownerId })
    const origin = (box.value as { model?: { content?: number[] } } | undefined)?.model?.content
    if (!origin || origin.length < 2 || !Number.isFinite(origin[0]) || !Number.isFinite(origin[1])) throw unconverted(box.reason)
    const top = { x: Math.round(x + origin[0]!), y: Math.round(y + origin[1]!) }
    const topHit = await read<{ backendNodeId?: number }>(session.sendCommand, 'DOM.getNodeForLocation',
      { ...top, includeUserAgentShadowDOM: false, ignorePointerEventsNone: false })
    if (topHit.value?.backendNodeId !== ownerId) throw unconverted(topHit.reason)
    return top
  }

  /**
   * One read-only geometry command. A refusal or protocol error is returned as its reason, so a
   * not-dispatched failure names what actually stopped it (for example a shared tab that does not
   * allow the method) instead of a generic "could not be confirmed".
   */
  async function read<T>(sender: BrowserCdpSender, method: string, params: Record<string, unknown>): Promise<{ value?: T; reason: string }> {
    try { return { value: await sender(method, params) as T, reason: '' } }
    catch (error) {
      // Protocol or bridge text, one line and bounded, so it cannot fake a new log record.
      const text = (error instanceof Error ? error.message : String(error)).replace(/\p{White_Space}+/gu, ' ').trim().slice(0, 300)
      return { reason: ` (${method}: ${text || 'no message'})` }
    }
  }

  /** Run a declaration on a handle that lives in the native-input isolated world. Page text never becomes a fact here. */
  async function inWorld(send: BrowserCdpSender, objectId: string, functionDeclaration: string, args: unknown[] = []): Promise<unknown> {
    const response = await send('Runtime.callFunctionOn', { objectId, functionDeclaration, arguments: args, returnByValue: true })
      .catch(() => null) as { result?: { value?: unknown }; exceptionDetails?: unknown } | null
    return response && !response.exceptionDetails ? response.result?.value : undefined
  }

  /** Confirm this original native move by its trusted event target, independently of page CSS. */
  async function witnessedPointerMove(send: BrowserCdpSender, objectId: string, move: () => Promise<unknown>): Promise<boolean> {
    const prepared = await send('Runtime.callFunctionOn', { objectId, functionDeclaration: PREPARE_POINTER_WITNESS_DECLARATION,
      returnByValue: false }) as { result?: { objectId?: string }; exceptionDetails?: unknown }
    const witness = prepared.result?.objectId
    if (!witness || prepared.exceptionDetails) throw notDispatched('The original pointer target could not be observed. No press was sent; inspect the page before acting again.')
    try {
      await move()
      return await inWorld(send, witness, 'function () { return this.read() }') === true
    } finally {
      await inWorld(send, witness, 'function () { this.dispose() }').catch(() => {})
      await send('Runtime.releaseObject', { objectId: witness }).catch(() => {})
    }
  }

  /**
   * A trusted native left click at the target's box: mouseMoved, mousePressed, mouseReleased with
   * clickCount 1, sent on the top-level page. No trajectory, no delays.
   *
   * Order is the same as every other action: guard, scroll, guard, target feedback, guard. Then the
   * geometry is proven, Main's own-dispatch bracket opens, the move is sent, and the press is sent
   * only when the pointer is confirmed on the target. The page answers clicks itself, so there is no
   * exceptionDetails to read; the receipt is the acknowledged release.
   */
  async function nativeClick(scope: BrowserPageActionScope | undefined, ref: string, press = true,
    click: { button: 'left' | 'middle' | 'right'; count: 1 | 2 } = { button: 'left', count: 1 }): Promise<undefined> {
    const { objectId, send, node, guard, actionFeedback } = await actionTarget(scope, ref)
    const prepared = await send('Runtime.callFunctionOn', { objectId, functionDeclaration: SCROLL_INTO_VIEW,
      awaitPromise: true, returnByValue: true }) as { exceptionDetails?: { text?: string } }
    if (prepared.exceptionDetails) throw new Error(`The page threw while preparing ${ref}: ${pageAuthoredText(prepared.exceptionDetails.text)}`)
    guard()
    if (actionFeedback) {
      await actionFeedback(node, send)
      // Display work can yield to real takeover, navigation or stop. Recheck before the original action.
      guard()
    }
    if (!node.frameId) throw notDispatched(`The document holding ${ref} has no frame identity, so its click point cannot be checked. Nothing was pressed; take a new snapshot().`)
    const world = await send('Page.createIsolatedWorld', { frameId: node.frameId, worldName: BROWSER_NATIVE_INPUT_WORLD })
      .catch(() => null) as { executionContextId?: number } | null
    if (!Number.isInteger(world?.executionContextId)) throw notDispatched(`The document holding ${ref} could not be inspected for its click point. Nothing was pressed; retry after a new snapshot().`)
    const isolated = await send('DOM.resolveNode', { backendNodeId: node.backendNodeId, executionContextId: world!.executionContextId })
      .catch(() => null) as { object?: { objectId?: string } } | null
    const target = isolated?.object?.objectId
    if (!target) throw notDispatched(`${ref} could not be inspected for its click point. Nothing was pressed; take a new snapshot().`)
    try {
      const point = await nativePoint(ref, send, target, node, world!.executionContextId!)
      const scale = context.inputScale?.() ?? 1
      const x = point.x * scale, y = point.y * scale
      guard()
      const native = await beginNativeInput()
      const mouse = (params: Record<string, unknown>) => native.input(() => session.sendCommand('Input.dispatchMouseEvent', params))
      try {
        // Beginning can yield (it first retires a person's pending element picker).
        guard()
        if (!await witnessedPointerMove(send, target, () => mouse({ type: 'mouseMoved', x, y, button: 'none', buttons: 0 }))) {
          if (!press) throw new BrowserLocalRecoveryFailure(`The pointer move was acknowledged but its original target could not be confirmed for ${ref}. Inspect the page before relying on it.`, 'locator-changed', 'unknown')
          throw notDispatched(`The pointer did not land on ${ref}, so it was not pressed. Inspect the page or take a new snapshot().`)
        }
        // Hover is the confirmed move itself; it leaves the pointer there, as a person's hover does.
        if (!press) return undefined
        // A double click is two presses at the same point with rising clickCount, as Chromium counts a
        // person's; the second carries 2, which is what fires dblclick.
        const buttons = click.button === 'left' ? 1 : click.button === 'right' ? 2 : 4
        for (let count = 1; count <= click.count; count++) {
          guard()
          await mouse({ type: 'mousePressed', x, y, button: click.button, buttons, clickCount: count })
          try {
            await mouse({ type: 'mouseReleased', x, y, button: click.button, buttons: 0, clickCount: count })
          } catch (error) {
            throw new Error(`${ref} was pressed but its release was not confirmed (${error instanceof Error ? error.message : String(error)}). ` +
              'The click may or may not have happened; inspect the page before acting again.')
          }
        }
      } finally { native.end() }
    } finally { await send('Runtime.releaseObject', { objectId: target }).catch(() => {}) }
    if (press) dispatched(scope)
    return undefined
  }

  // One page program may issue concurrent calls. The intercepted native payload belongs to
  // exactly one drag; a second drag must not consume it or disable its interception.
  let dragging = false

  /** Native contacts, not device emulation. Every contact starts on a currently proved ref. */
  async function nativeTouch(scope: BrowserPageActionScope | undefined, kind: 'tap' | 'longPress' | 'swipe' | 'pinch', args: unknown[]): Promise<undefined> {
    const ref = requireString(args[0], 'ref')
    const destinationRef = kind === 'swipe' ? requireString(args[1], 'destinationRef') : undefined
    const raw = kind === 'pinch' || kind === 'longPress' ? args[1] : undefined
    if (args.length > (kind === 'tap' ? 1 : 2) || raw !== undefined && (raw === null || typeof raw !== 'object' || Array.isArray(raw))) throw new TypeError(`${kind} takes current refs and its declared gesture options.`)
    const options = (raw ?? {}) as Record<string, unknown>
    const field = kind === 'pinch' ? 'scale' : 'durationMs'
    if (Object.keys(options).some(key => key !== field)) throw new TypeError(`${kind} options only accept ${field}.`)
    const amount = options[field] ?? (kind === 'pinch' ? 2 : 600)
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) throw new TypeError(`${field} must be a positive finite number.`)
    const duration = kind === 'longPress' ? amount : 0
    if (duration && context.remainingMillis && duration >= context.remainingMillis()) throw notDispatched('The requested hold exceeds this program’s remaining execution time. Start a program with enough time; no contact was sent.')
    if (dragging) throw notDispatched('A native gesture is already in progress in this page program. Await it before starting another gesture.')
    dragging = true
    let navigationId: string | undefined
    let witnessHandle: { send: BrowserCdpSender; objectId: string } | undefined
    const handles: { send: BrowserCdpSender; objectId: string }[] = []
    let native: BrowserNativeInput | undefined, sent = false, phase = 'contact preparation'
    let guard = () => { context.signal?.throwIfAborted() }
    try {
      navigationId = context.pageInfo().navigationId
      const source = await actionTarget(scope, ref)
      const destination = destinationRef ? await actionTarget(scope, destinationRef, 'destination') : undefined
      guard = () => { context.signal?.throwIfAborted(); source.guard(); destination?.guard() }
      for (const target of [source, ...(destination ? [destination] : [])]) {
        await target.send('Runtime.callFunctionOn', { objectId: target.objectId, functionDeclaration: SCROLL_INTO_VIEW, awaitPromise: true, returnByValue: true })
        guard(); await target.actionFeedback?.(target.node, target.send); guard()
      }
      async function prepare(target: typeof source) {
        if (!target.node.frameId) throw notDispatched('The original touch document has no frame identity. Take a new snapshot().')
        const world = await target.send('Page.createIsolatedWorld', { frameId: target.node.frameId, worldName: BROWSER_NATIVE_INPUT_WORLD }) as { executionContextId: number }
        const resolved = await target.send('DOM.resolveNode', { backendNodeId: target.node.backendNodeId, executionContextId: world.executionContextId }) as { object?: { objectId?: string } }
        if (!resolved.object?.objectId) throw notDispatched('The original touch target is no longer inspectable. Take a new snapshot().')
        const value = { ...target, objectId: resolved.object.objectId, world: world.executionContextId }
        handles.push(value)
        return value
      }
      const from = await prepare(source), to = destination ? await prepare(destination) : undefined
      const point = (target: typeof from, at: string, fraction = 0.5) => nativePoint(at, target.send, target.objectId, target.node, target.world, fraction)
      const scale = context.inputScale?.() ?? 1
      const contact = (id: number, p: { x: number; y: number }) => ({ id, x: p.x * scale, y: p.y * scale, radiusX: 1, radiusY: 1, force: 1 })
      let start: ReturnType<typeof contact>[], finish: ReturnType<typeof contact>[] | undefined, pinchFinal = 0.5
      if (kind === 'pinch') {
        // Both initial and final contact points are inside the target's own content quad,
        // even for a transformed element. Hit-test each; a covered point sends no touch.
        const initial = 0.25 / Math.max(1, amount), final = initial * amount
        pinchFinal = final
        start = [contact(1, await point(from, ref, 0.5 - initial)), contact(2, await point(from, ref, 0.5 + initial))]
        finish = [contact(1, await point(from, ref, 0.5 - final)), contact(2, await point(from, ref, 0.5 + final))]
      } else {
        start = [contact(1, await point(from, ref))]
        if (to) finish = [contact(1, await point(to, destinationRef!))]
      }
      if (start.length === 2 && start[0]!.x === start[1]!.x && start[0]!.y === start[1]!.y) throw notDispatched('The target has no two distinct native contact points. Inspect a larger target.')
      const prepared = await from.send('Runtime.callFunctionOn', { objectId: from.objectId, functionDeclaration: PREPARE_TOUCH_WITNESS_DECLARATION,
        arguments: [{ value: start.length }], returnByValue: false }) as { result?: { objectId?: string }; exceptionDetails?: unknown }
      const witness = prepared.result?.objectId
      if (!witness || prepared.exceptionDetails) throw notDispatched('The original touch target could not be observed. No contact was sent.')
      witnessHandle = { send: from.send, objectId: witness }
      handles.push(witnessHandle)
      native = await beginNativeInput()
      const touch = async (type: string, touchPoints: ReturnType<typeof contact>[]) => {
        guard()
        if ((context.inputScale?.() ?? 1) !== scale) throw new Error('The original native input scale changed during the gesture.')
        phase = `native ${type} acknowledgement`; sent = true
        await native!.input(() => session.sendCommand('Input.dispatchTouchEvent', { type, touchPoints }))
        // A final acknowledged end may itself navigate. There is no further input to fence.
        if (type !== 'touchEnd') guard()
      }
      await touch('touchStart', start)
      phase = 'original contact target observation'
      if (await inWorld(from.send, witness, 'function () { return this.read() }') !== true) throw new Error('The trusted touch did not reach its original target.')
      phase = 'original contact hold'
      if (duration) await new Promise<void>((resolve, reject) => {
        // Node treats an overflowing timeout as 1ms. Split the wait, never the requested hold.
        const MAX_NODE_TIMER_MS = 2 ** 31 - 1, deadline = performance.now() + duration
        let timer: ReturnType<typeof setTimeout> | undefined
        const cleanup = () => { context.signal?.removeEventListener('abort', abort) }
        const abort = () => { clearTimeout(timer); cleanup(); reject(context.signal?.reason ?? new Error('The original touch hold was cancelled.')) }
        const next = () => {
          const left = deadline - performance.now()
          if (left <= 0) { cleanup(); resolve(); return }
          timer = setTimeout(next, Math.min(left, MAX_NODE_TIMER_MS))
        }
        context.signal?.addEventListener('abort', abort, { once: true })
        if (context.signal?.aborted) abort()
        else next()
      })
      if (finish) {
        phase = 'original destination validation'
        const actual = to ? [contact(1, await point(to, destinationRef!))]
          : [contact(1, await point(from, ref, 0.5 - pinchFinal)), contact(2, await point(from, ref, 0.5 + pinchFinal))]
        guard()
        if (actual.some((p, index) => p.x !== finish![index]!.x || p.y !== finish![index]!.y)) throw new Error('The original gesture destination moved after its contact started.')
        await touch('touchMove', finish)
      }
      await touch('touchEnd', [])
      dispatched(scope)
      return undefined

    } catch (cause) {
      if (!sent) throw cause
      // Cleanup is allowed only while the original action still owns this exact document.
      // After navigation, Stop or Take control no late end/cancel is sent to the new owner.
      try {
        guard()
        if (context.pageInfo().navigationId === navigationId) await native?.input(() => session.sendCommand('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] }))
      } catch { /* An unknown contact is retained for observation or a new explicit gesture. */ }
      const detail = (cause instanceof Error ? cause.message : String(cause)).replace(/\p{White_Space}+/gu, ' ').trim().slice(0, 300)
      const failure = new BrowserLocalRecoveryFailure(`The native ${kind} may have affected the original page; ${phase} failed (${detail}). Completion is unknown. Inspect the original page. After control is explicitly returned, cdp("Input.dispatchTouchEvent", {type: "touchCancel", touchPoints: []}) can end remaining contacts before a new gesture.` +
        ' No interrupted gesture is automatically replayed.', 'locator-changed', 'unknown')
      failure.cause = cause
      throw failure
    } finally {
      if (witnessHandle) await inWorld(witnessHandle.send, witnessHandle.objectId, 'function () { this.dispose() }').catch(() => {})
      native?.end()
      for (const target of handles) await target.send('Runtime.releaseObject', { objectId: target.objectId }).catch(() => {})
      dragging = false
    }
  }
  async function nativeDrag(scope: BrowserPageActionScope | undefined, sourceRef: string, destinationRef: string): Promise<undefined> {
    if (dragging) throw notDispatched('A native drag is already in progress in this page program. Await it before starting another drag.')
    dragging = true
    let pressed = false, intercepted = false
    let phase = 'press acknowledgement'
    let data: unknown, cancelPoint: { x: number; y: number } | undefined
    let unobserve = () => {}
    const released: { send: BrowserCdpSender; objectId: string }[] = []
    let native: BrowserNativeInput | undefined
    try {
      const source = await actionTarget(scope, sourceRef)
      const destination = await actionTarget(scope, destinationRef, 'destination')
      const guard = () => { source.guard(); destination.guard() }
      // Scroll both before locating either point. If they cannot both be hit at once, do
      // not press; scrolling after a press would silently change the gesture's endpoint.
      for (const target of [source, destination]) {
        await target.send('Runtime.callFunctionOn', { objectId: target.objectId, functionDeclaration: SCROLL_INTO_VIEW, awaitPromise: true, returnByValue: true })
        guard()
        await target.actionFeedback?.(target.node, target.send)
        guard()
      }
      async function prepare(ref: string, target: typeof source) {
        if (!target.node.frameId) throw notDispatched(`The document holding ${ref} has no frame identity. Take a new snapshot().`)
        const world = await target.send('Page.createIsolatedWorld', { frameId: target.node.frameId, worldName: BROWSER_NATIVE_INPUT_WORLD }) as { executionContextId: number }
        const resolved = await target.send('DOM.resolveNode', { backendNodeId: target.node.backendNodeId, executionContextId: world.executionContextId }) as { object?: { objectId?: string } }
        const objectId = resolved.object?.objectId
        if (!objectId) throw notDispatched(`${ref} is no longer inspectable. Take a new snapshot().`)
        released.push({ send: target.send, objectId })
        const point = await nativePoint(ref, target.send, objectId, target.node, world.executionContextId)
        return { ...target, objectId, world: world.executionContextId, point }
      }
      const from = await prepare(sourceRef, source), to = await prepare(destinationRef, destination)
      guard()
      const scale = context.inputScale?.() ?? 1
      const start = { x: from.point.x * scale, y: from.point.y * scale }, end = { x: to.point.x * scale, y: to.point.y * scale }
      const distance = Math.hypot(end.x - start.x, end.y - start.y)
      if (!distance) throw notDispatched('The drag endpoints have the same native point. Inspect the source and destination before dragging.')
      native = await beginNativeInput()
      const input = (method: string, params: Record<string, unknown>) => native!.input(() => session.sendCommand(method, params))
      const mouse = (params: Record<string, unknown>) => input('Input.dispatchMouseEvent', params)
      unobserve = session.observe((method, params, sessionId) => {
        if (method === 'Input.dragIntercepted' && !sessionId) data = (params as { data?: unknown }).data
      })
      intercepted = true
      await session.sendCommand('Input.setInterceptDrags', { enabled: true })
      guard()
      if (!await witnessedPointerMove(from.send, from.objectId, () => mouse({ type: 'mouseMoved', ...start, button: 'none', buttons: 0 }))) throw notDispatched('The pointer did not land on the original drag source. Take a new snapshot().')
      guard()
      // A rejected press can still have reached Chromium. From this boundary onward a
      // failure is unknown, never a safe local retry or a release on a replacement page.
      pressed = true; cancelPoint = start
      await mouse({ type: 'mousePressed', ...start, button: 'left', buttons: 1, clickCount: 1 })
      guard()
      phase = 'native drag movement'
      const fraction = Math.min(10 / distance, 0.5)
      await mouse({ type: 'mouseMoved', x: start.x + (end.x - start.x) * fraction, y: start.y + (end.y - start.y) * fraction, button: 'left', buttons: 1 })
      guard()
      cancelPoint = end
      await mouse({ type: 'mouseMoved', ...end, button: 'left', buttons: 1 })
      const checkDestination = async () => {
        phase = 'original drop-target validation'
        guard()
        const currentPoint = await nativePoint(destinationRef, to.send, to.objectId, to.node, to.world)
        if (currentPoint.x !== to.point.x || currentPoint.y !== to.point.y) throw new Error('The original drop target moved during the drag.')
        guard()
      }
      await checkDestination()
      if (data) {
        // The payload is Chromium's original dragIntercepted event, including MIME types
        // and allowed operations. No page DOM event or invented DataTransfer is used.
        for (const type of ['dragEnter', 'dragOver', 'drop']) {
          await checkDestination()
          phase = `native ${type} acknowledgement`
          await input('Input.dispatchDragEvent', { type, ...end, data })
        }
      } else {
        // HTML5 drop already ends Chromium's drag. Only pointer/mouse dragging
        // needs a release; another mouseup after drop could act on a new document.
        await checkDestination()
        phase = 'native pointer release acknowledgement'
        await mouse({ type: 'mouseReleased', ...end, button: 'left', buttons: 0, clickCount: 1 })
      }
      dispatched(scope)
      return undefined
    } catch (cause) {
      if (pressed) {
        // Cancel Chromium's original HTML drag, if any. Do not send a mouse release to a
        // changed document/target or after human takeover just to make cleanup look good.
        await native?.input(() => session.sendCommand('Input.dispatchDragEvent', { type: 'dragCancel', ...cancelPoint,
          data: data ?? { items: [], dragOperationsMask: 0 } })).catch(() => {
          context.note('Native drag cancellation could not be confirmed. The original Browser remains available; inspect its pointer state before acting again.')
        })
        const failure = new BrowserLocalRecoveryFailure(`The native drag may have affected the original page. Its ${phase} failed; completion is unknown. Inspect the original page before acting again.`, 'locator-changed', 'unknown')
        failure.cause = cause
        throw failure
      }
      throw cause
    } finally {
      unobserve()
      if (intercepted) {
        try { await session.sendCommand('Input.setInterceptDrags', { enabled: false }) }
        catch { context.note('The drag ended, but native drag interception cleanup could not be confirmed. The original Browser remains available. Inspect its input; cdp("Input.setInterceptDrags", {enabled: false}) in this Browser retries only that cleanup.') }
      }
      native?.end()
      for (const target of released) await target.send('Runtime.releaseObject', { objectId: target.objectId }).catch(() => {})
      dragging = false
    }
  }

  /**
   * One trusted native key press on the target: rawKeyDown, char (only for a key that types text),
   * keyUp, with key, code and windowsVirtualKeyCode, while the target holds page focus. This is the
   * sequence a hardware keyboard produces, so Chromium runs the key's default action (Enter submits a
   * form the way HTML implicit submission allows, Tab moves focus, Space activates a button). Focus
   * goes back to where it was afterwards (T-012), unless the key itself moved it (Tab, Enter on a
   * form), in which case the page's new focus is kept.
   */
  async function nativeKey(scope: BrowserPageActionScope | undefined, ref: string, rawKey: string): Promise<undefined> {
    // Parsed before anything is resolved, so an unknown modifier is refused without touching the page.
    const chord = parseKeyChord(rawKey)
    const modifierBits = chord.modifiers.reduce((bits, modifier) => bits | modifier.bit, 0)
    // Shift with a letter is that letter's capital, as for a person; other shifted characters are
    // layout-dependent, so a program passes the character itself ("!", not "Shift+1").
    const key = nativeKeyFor(modifierBits & 8 && /^[a-z]$/.test(chord.key) ? chord.key.toUpperCase() : chord.key)
    // With Control, Alt or Meta held the key is a shortcut, not text; Shift alone still types its character.
    const types = modifierBits === 0 || modifierBits === 8
    const editingCommand = editingCommandFor(modifierBits, key.code)
    const { objectId, send, node, guard, actionFeedback } = await actionTarget(scope, ref)
    guard()
    if (actionFeedback) {
      await actionFeedback(node, send)
      guard()
    }
    if (!node.frameId) throw notDispatched(`The document holding ${ref} has no frame identity, so it cannot take a key safely. Nothing was pressed; take a new snapshot().`)
    const world = await send('Page.createIsolatedWorld', { frameId: node.frameId, worldName: BROWSER_NATIVE_INPUT_WORLD })
      .catch(() => null) as { executionContextId?: number } | null
    if (!Number.isInteger(world?.executionContextId)) throw notDispatched(`The document holding ${ref} could not be inspected for a key press. Nothing was pressed; retry after a new snapshot().`)
    const isolated = await send('DOM.resolveNode', { backendNodeId: node.backendNodeId, executionContextId: world!.executionContextId })
      .catch(() => null) as { object?: { objectId?: string } } | null
    const target = isolated?.object?.objectId ?? objectId
    let focused = false
    try {
      const ready = await inWorld(send, target, FOCUS_FOR_KEY_DECLARATION) as { ok?: boolean; reason?: string } | undefined
      if (ready?.ok !== true) throw notDispatched(`${ref} ${ready?.reason ?? 'could not take focus'}. Nothing was pressed; choose the element that should receive the key.`)
      focused = true
      guard()
      const native = await beginNativeInput()
      const keyEvent = (params: Record<string, unknown>) => native.input(() => send('Input.dispatchKeyEvent', {
        key: key.key, code: key.code, windowsVirtualKeyCode: key.keyCode, nativeVirtualKeyCode: key.keyCode, modifiers: modifierBits, ...params }))
      const modifierEvent = (modifier: (typeof chord.modifiers)[number], type: 'rawKeyDown' | 'keyUp', bits: number) => native.input(() => send('Input.dispatchKeyEvent', {
        type, key: modifier.key, code: modifier.code, windowsVirtualKeyCode: modifier.keyCode, nativeVirtualKeyCode: modifier.keyCode, modifiers: bits }))
      const pressed: typeof chord.modifiers = []
      try {
        guard()
        // Modifiers go down in order, each carrying the bits held so far, as a person's would.
        for (const modifier of chord.modifiers) {
          pressed.push(modifier)
          await modifierEvent(modifier, 'rawKeyDown', pressed.reduce((bits, held) => bits | held.bit, 0))
        }
        await keyEvent({ type: 'rawKeyDown', ...(editingCommand ? { commands: [editingCommand] } : {}) })
        try {
          if (key.text !== undefined && types) await keyEvent({ type: 'char', text: key.text, unmodifiedText: key.text })
          await keyEvent({ type: 'keyUp' })
        } catch (error) {
          throw new Error(`${ref} received ${rawKey === ' ' ? 'Space' : rawKey} down but its release was not confirmed (${error instanceof Error ? error.message : String(error)}). ` +
            'The key may or may not have acted; inspect the page before pressing again.')
        }
      } finally {
        // Every modifier that went down comes back up, even after a failure, so none stays held for a person.
        for (let index = pressed.length - 1; index >= 0; index--) {
          const remaining = pressed.slice(0, index).reduce((bits, held) => bits | held.bit, 0)
          await modifierEvent(pressed[index]!, 'keyUp', remaining).catch(() => {})
        }
        native.end()
      }
    } finally {
      if (focused) await inWorld(send, target, RESTORE_TEXT_FOCUS_DECLARATION)
      if (target !== objectId) await send('Runtime.releaseObject', { objectId: target }).catch(() => {})
    }
    return undefined
  }

  /** Set a picker's value. typeText on a picker has nothing to append to, so it is refused before anything changes. */
  async function pickerValue(ref: string, send: typeof session.sendCommand, target: string, value: string, replace: boolean, guard: () => void): Promise<undefined> {
    if (!replace) throw notDispatched(`${ref} is a picker (date, time, color, range or select), so text cannot be appended. Nothing changed; use fillInput with the whole value.`)
    guard()
    const set = await inWorld(send, target, SET_PICKER_VALUE_DECLARATION, [{ value }]) as
      { ok?: boolean; reason?: string; taken?: string; after?: string; wanted?: string } | undefined
    // No answer may come after the setter ran, so whether the field changed is unknown.
    if (set === undefined) {
      throw new BrowserLocalRecoveryFailure(`${ref} did not answer after its value was sent, so whether it changed is unknown. Read the field before setting it again.`,
        'locator-changed', 'unknown')
    }
    // Every refusal is decided before the setter runs, so the field keeps its value.
    if (set.ok !== true) throw notDispatched(`${ref} ${set.reason ?? 'could not take a value'}. Nothing changed.`)
    if (set.taken !== set.wanted) {
      context.note(`${ref} holds ${JSON.stringify(set.taken)} rather than ${JSON.stringify(value)}; the field normalized it. Read it before relying on it.`)
    } else if (set.after !== set.taken) {
      context.note(`${ref} now holds ${JSON.stringify(set.after)}; the page changed the value after it was set. Read it before relying on it.`)
    }
    return undefined
  }

  /**
   * Trusted native text input into the target: `Input.insertText` after placing the caret, then the
   * value is read back.
   *
   * Same order as click: guard, scroll, guard, target feedback, guard. The field is focused and its
   * caret placed in an isolated world; then Main's own-dispatch receipt opens and the text is inserted.
   * Page handlers may reformat what was typed (masks, upper-casing), so a read-back that differs is not
   * a failure by itself: it is reported with the value the page now holds. A read-back that still
   * equals the text from before is unknown: the insert was acknowledged, and an editor with its own
   * text model may have taken it. A picker (date, select and the like) takes a value instead.
   */
  async function nativeText(scope: BrowserPageActionScope | undefined, ref: string, text: string, replace: boolean): Promise<undefined> {
    const { objectId, send, node, guard, actionFeedback } = await actionTarget(scope, ref)
    const prepared = await send('Runtime.callFunctionOn', { objectId, functionDeclaration: SCROLL_INTO_VIEW,
      awaitPromise: true, returnByValue: true }) as { exceptionDetails?: { text?: string } }
    if (prepared.exceptionDetails) throw new Error(`The page threw while preparing ${ref}: ${pageAuthoredText(prepared.exceptionDetails.text)}`)
    guard()
    if (actionFeedback) {
      await actionFeedback(node, send)
      guard()
    }
    if (!node.frameId) throw notDispatched(`The document holding ${ref} has no frame identity, so it cannot take text safely. Nothing was typed; take a new snapshot().`)
    const world = await send('Page.createIsolatedWorld', { frameId: node.frameId, worldName: BROWSER_NATIVE_INPUT_WORLD })
      .catch(() => null) as { executionContextId?: number } | null
    if (!Number.isInteger(world?.executionContextId)) throw notDispatched(`The document holding ${ref} could not be inspected for text input. Nothing was typed; retry after a new snapshot().`)
    const isolated = await send('DOM.resolveNode', { backendNodeId: node.backendNodeId, executionContextId: world!.executionContextId })
      .catch(() => null) as { object?: { objectId?: string } } | null
    const target = isolated?.object?.objectId
    if (!target) throw notDispatched(`${ref} could not be inspected for text input. Nothing was typed; take a new snapshot().`)
    let focused = false
    try {
      const ready = await inWorld(send, target, PREPARE_TEXT_DECLARATION, [{ value: replace }]) as
        { ok?: boolean; reason?: string; before?: unknown; caret?: string } | undefined
      if ((ready as { picker?: boolean } | undefined)?.picker) return await pickerValue(ref, send, target, text, replace, guard)
      if (ready?.ok !== true || typeof ready.before !== 'string') {
        throw notDispatched(`${ref} ${ready?.reason ?? 'could not be prepared for text input'}. Nothing was typed; choose the actual text field or take a new snapshot().`)
      }
      focused = true
      guard()
      const native = await beginNativeInput()
      try {
        guard()
        if (!replace && ready.caret === 'end-key') {
          // Email and number inputs expose no selection range; a native End key moves their caret.
          for (const type of ['rawKeyDown', 'keyUp']) {
            await native.input(() => session.sendCommand('Input.dispatchKeyEvent', { type, key: 'End', code: 'End', windowsVirtualKeyCode: 35,
              ...(type === 'rawKeyDown' ? { commands: ['moveToEndOfDocument'] } : {}) }))
          }
        }
        // An empty fill clears the selected text; an empty append changes nothing and sends nothing.
        if (text !== '') await native.input(() => send('Input.insertText', { text }))
        else if (replace && ready.before !== '') {
          for (const type of ['rawKeyDown', 'keyUp']) {
            await native.input(() => session.sendCommand('Input.dispatchKeyEvent', { type, key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46,
              ...(type === 'rawKeyDown' ? { commands: ['deleteForward'] } : {}) }))
          }
        }
      } finally { native.end() }
      const after = await inWorld(send, target, READ_TEXT_DECLARATION)
      const expected = replace ? text : ready.before + text
      if (typeof after !== 'string') {
        throw new Error(`Text was sent to ${ref}, but its value could not be read back. Inspect the field before typing again.`)
      }
      if (after !== expected) {
        if (after === ready.before && expected !== ready.before) {
          // The trusted insert was acknowledged, so the page received it; an editor that keeps its own
          // text model may have taken it without showing it here. Typing again could enter it twice.
          throw new BrowserLocalRecoveryFailure(`${ref} still shows its earlier value after the text was sent. The page may have taken the text anyway; read the field before typing again.`,
            'locator-changed', 'unknown')
        }
        context.note(`${ref} now holds a different value than was typed; the page changed it (for example a mask or a formatter). ` +
          `Read the field before relying on it.`)
      }
    } finally {
      if (focused) await inWorld(send, target, RESTORE_TEXT_FOCUS_DECLARATION)
      await send('Runtime.releaseObject', { objectId: target }).catch(() => {})
    }
    return undefined
  }

  /** 在一个句柄上跑一小段函数。click 和文字输入以外的动作暂时还走这条路。 */
  async function callOn(scope: BrowserPageActionScope | undefined, ref: string, declaration: string, extra: unknown[] = [], feedback?: { scroll: string; action: string } | 'observe'): Promise<unknown> {
    const { objectId, send, node, guard, actionFeedback } = await actionTarget(scope, ref)
    if (actionFeedback && feedback !== 'observe') {
      if (feedback) {
        const prepared = await send('Runtime.callFunctionOn', { objectId, functionDeclaration: feedback.scroll,
          awaitPromise: true, returnByValue: true }) as { exceptionDetails?: { text?: string } }
        if (prepared.exceptionDetails) throw new Error(`The page threw while preparing ${ref}: ${pageAuthoredText(prepared.exceptionDetails.text)}`)
        guard()
        declaration = feedback.action
      }
      await actionFeedback(node, send)
      // Display work can yield to real takeover, navigation or stop. Recheck before the original action.
      guard()
    }
    const response = (await send('Runtime.callFunctionOn', {
      objectId,
      functionDeclaration: declaration,
      arguments: extra.map((value) => ({ value })),
      awaitPromise: true,
      returnByValue: true
    })) as { result?: { value?: unknown }; exceptionDetails?: { text?: string } }
    // CDP 在"函数抛了"这件事上**不 reject**，它把异常放进 exceptionDetails 照常返回。
    // 不看这个字段，页面里抛的错会被读成成功，而 Agent 拿到的是 undefined。
    if (response.exceptionDetails) {
      throw new Error(`The page threw while acting on ${ref}: ${pageAuthoredText(response.exceptionDetails.text)}`)
    }
    dispatched(scope)
    return response.result?.value
  }

  async function nativeCommand(scope: BrowserPageActionScope | undefined, method: string, params: Record<string, unknown>) {
    const navigationId = context.pageInfo().navigationId
    const native = await beginNativeInput()
    try {
      // Acquiring the host receipt may yield to stop, takeover or a new document.
      const authorize = scope?.beforeAction ?? context.beforeAction
      authorize?.()
      if (context.pageInfo().navigationId !== navigationId) throw notDispatched('The original document changed before native input. Inspect the current page.')
      return await native.input(() => session.sendCommand(method, params))
    } finally { native.end() }
  }

  return { nativeClick, nativeTouch, nativeDrag, nativeKey, nativeText, callOn, nativeCommand }
}
