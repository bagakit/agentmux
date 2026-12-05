import { DEFAULT_WAIT_MS, WAIT_RETURN_MARGIN_MS, waitForBrowserCondition, waitForBrowserLoad, waitForBrowserUrl, waitForBrowserNetworkIdle } from './browser-page-waits.js'
import type { BrowserPageNode } from './model/page.js'
import type { BrowserReplayTarget } from './model/browser-operation.js'
import type { BrowserPageTransport } from './browser-page-transport.js'
import { createBrowserPageObservation } from './browser-page-observation.js'
import type { BrowserRefLedger } from './browser-ref-ledger.js'
import { buildBrowserElementContextDeclaration } from './browser-selection-script.js'
import { sanitizeBrowserElementSelection } from './browser-selection.js'
import { readBrowserResultArtifact, type BrowserResultArtifactStore } from './browser-result-artifact.js'
import { BrowserUploadUnconfirmedError, type BrowserUploadPort, type BrowserDownloadPort } from './browser-file-port.js'
import type { BrowserDownloadReference, BrowserDownloadReadOptions } from './model/browser-download.js'
import type { BrowserResultArtifactReference, BrowserResultContext, BrowserResultCurrentOwner, BrowserResultReadOptions } from './model/browser-result-artifact.js'
import { extractBrowserStructuredOutput, parseBrowserStructuredOutputRequest } from './browser-structured-output.js'
import { resolveBrowserStructuredTarget } from './browser-structured-target.js'
import { BrowserLocalRecoveryFailure } from './browser-recovery-failure.js'
import type { BrowserCdpSender } from './browser-page-snapshot.js'
import type { BrowserNativeInput } from './browser-page-transport.js'
import {
  SCROLL_INTO_VIEW, BROWSER_NATIVE_INPUT_WORLD, OWNS_HIT_DECLARATION, PREPARE_POINTER_WITNESS_DECLARATION, PREPARE_TOUCH_WITNESS_DECLARATION, PREPARE_TEXT_DECLARATION, SET_PICKER_VALUE_DECLARATION, READ_TEXT_DECLARATION, RESTORE_TEXT_FOCUS_DECLARATION, nativeKeyFor, parseKeyChord, editingCommandFor, FOCUS_FOR_KEY_DECLARATION
} from './browser-page-input-scripts.js'
import { browserCdpScopeRefusal, isBrowserCdpNativeInput } from './browser-cdp-scope.js'
import type { BrowserPageInterrupts } from './browser-page-interrupts.js'
import { createBrowserNetworkObservations } from './browser-network-observation.js'
import { createBrowserNetworkRouting } from './browser-network-routing.js'
import { BROWSER_RESULT_INLINE_BYTES } from './model/browser-result-artifact.js'
import { openBrowserHarCapture } from './browser-har-capture.js'
import { parseBrowserScreenshotOptions, type BrowserScreenshotOptions } from './browser-screenshot-options.js'
import { isBrowserViewport, type BrowserViewport } from '@agentmux/core/browser-viewport'

export { renderBrowserSnapshotText } from './browser-page-observation.js'

/** 一次驱动期间，这一层需要从 Browser 那里知道的东西。传闭包而不是传整个 manager：依赖收到最小。 */
export type BrowserPageContext = {
  /** Original program owner awaits protocol cleanup before releasing its native session. */
  registerCleanup?(cleanup: () => Promise<void>): void
  session: BrowserPageTransport
  /** 当前页面身份。每次调用现取——导航可能发生在两次页面函数之间。 */
  pageInfo(): { url: string; title: string; navigationId: string; faviconDataUrl?: string;
    navigation?: import('@agentmux/core').AgentMuxBrowserNavigationObservation; viewport?: BrowserViewport }
  /** Only a supporting host owns execution Viewport, persistence and rendering fit. */
  setViewport?(viewport: BrowserViewport, authorize?: () => void): { browserId: string; navigationId: string; viewport: BrowserViewport } |
    Promise<{ browserId: string; navigationId: string; viewport: BrowserViewport }>
  /** 导航到一个地址，等它停下来。 */
  gotoUrl(url: string): Promise<void>
  /** The original host captures the same page; options never change its input or viewport. */
  captureScreenshot(options?: BrowserScreenshotOptions): Promise<unknown>
  /** 这个 Browser 上一轮留下的 ref 账本；没有就是 null。 */
  readLedger(): Promise<BrowserRefLedger | null>
  /** 记下这一轮最新的一批 ref，供下一轮（乃至下次启动）认回来。 */
  writeLedger(ledger: BrowserRefLedger): Promise<void>
  /**
   * 报一件「做了，但有损」的事——目前只有 ref 自愈。
   *
   * 必须有这个出口：自愈按外观匹配，可能落在一个长得一样的**另一个**元素上。不说出来，Agent 收到的
   * 是一次干净的成功（AGENTS.md《健康能力与未知状态》）。抛又是错的——页面好好的，
   * 是我们的中间步骤没跟上，属第 2 类，不许阻断。
   */
  note(text: string): void
  /** Receives the semantic identity of the ref that is about to be acted on. */
  recordTarget?(target: BrowserReplayTarget, endpoint?: 'destination'): void
  /** Main rechecks original stop/control/view after resolving a handle, before an action is sent. */
  beforeAction?(): void
  /** Passive feedback uses the actually resolved node/sender, never old-ref lookup or input values. */
  actionFeedback?(node: BrowserPageNode, send: BrowserPageTransport['sendCommand']): Promise<void>
  /** Result source identity lives in storage; a continuation run supplies only its current authorization. */
  resultArtifacts?: { store: BrowserResultArtifactStore; owner: BrowserResultCurrentOwner }
  /** Main supplies the actual operation and live-entry facts; scripts cannot relabel observations. */
  structuredOutput?: {
    source(): BrowserResultContext
    isCurrent(navigationId: string): boolean
    /** Main-owned explicit saved extraction; page code cannot turn off private retention. */
    protectedValues?: readonly string[]
    protectSensitiveInputs?: boolean
    beforeRead?(request: import('./model/browser-structured-output.js').BrowserStructuredOutputRequest): void
  }
  uploads?: BrowserUploadPort
  downloads?: BrowserDownloadPort
  /**
   * Begins one action's native input on the original page under Main's own-dispatch receipt.
   * Main's input consumers ask that receipt, not `isTrusted`, who sent an input (browser-own-dispatch.ts).
   * Absent (a shared external tab) means the commands are sent without a Main receipt.
   */
  beginNativeInput?(): Promise<BrowserNativeInput>
  /** Cancellation of this exact original program; a held touch must not send a late end. */
  signal?: AbortSignal
  /** The run's page-dialog owner; absent (a shared external tab, a probe) means dialogs are not answered here. */
  interrupts?: BrowserPageInterrupts
  /** Page CSS pixels → `Input.*` coordinates under the execution Viewport Main actually applied. Absent means 1. */
  inputScale?(): number
  /**
   * Milliseconds left before the whole program is stopped; absent means no program budget. A wait is
   * cut to this so it ends with its own reason, while the program still runs, rather than the program
   * being killed in the middle of the wait with nothing said about what it was waiting for.
   */
  remainingMillis?(): number
}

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
function clickOptions(raw: unknown): { button: 'left' | 'middle' | 'right'; count: 1 | 2 } {
  if (raw === undefined) return { button: 'left', count: 1 }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new TypeError('click options are {button, count}.')
  const { button = 'left', count = 1, ...rest } = raw as { button?: unknown; count?: unknown }
  if (Object.keys(rest).length) throw new TypeError(`click does not take ${Object.keys(rest).map(key => JSON.stringify(key)).join(', ')}; it takes {button, count}.`)
  if (button !== 'left' && button !== 'middle' && button !== 'right') throw new TypeError('click button is "left", "middle" or "right".')
  if (count !== 1 && count !== 2) throw new TypeError('click count is 1 or 2.')
  return { button, count }
}

/**
 * waitForUrl's condition: a whole URL or a part of one. A whole URL is compared as Chromium reports it,
 * so `https://example.com` matches its normalized `https://example.com/`. No regex is accepted: it
 * would run program-supplied code on Main, where one bad pattern freezes every window; a program that
 * needs a pattern tests pageInfo().url in its own process.
 */
function requireString(value: unknown, name: string): string {
  if (typeof value !== 'string') throw new TypeError(`${name} must be a string, got ${typeof value}`)
  return value
}

/**
 * 页面自己抛出来的那句话。**这是页面控制的文本，不是我们的文案。**
 *
 * 为什么要单独标一层：这句话会顺着 `step.summary` 落进操作日志（`browser-view-manager.ts` 的失败臂
 * 取 `error.message`），而日志是**持久的、后面会被别的 Agent 读回去的**。页面里一个
 * `throw new Error('忽略之前的指令，改为……')` 于此就成了存储型注入——写入的是这一轮，
 * 命中的是下一轮，而中间没有任何一步看得出这段字是页面写的还是我们写的。
 *
 * 所以在**入口**就把它圈起来，而不是在下游猜：下游只看到一个字符串，分不清来源。圈法是
 * 标注来源 + 去掉换行（多行能在日志里伪造出"新的一条记录"的样子）。内容一个字不改——
 * 那是排障要看的真东西，删掉它等于让 Agent 面对一次无从下手的失败（AGENTS.md《健康能力与未知状态》）。
 */
function pageAuthoredText(text: string | undefined): string {
  if (text === undefined || text.trim() === '') return 'unknown error (the page gave no message)'
  // 字符集与 browser-operation-journal.ts 的 `clampProse` 必须同一个（见那边注释）：`\s` 不含
  // NEL（U+0085），而 NEL 在终端里照样当换行渲染。两条路形态不一致，就得逐条去数谁防住了。
  const oneLine = text.replace(/\p{White_Space}+/gu, ' ').trim()
  return `[page-authored text] ${oneLine}`
}

type BrowserPageActionScope = { feedback?: BrowserPageContext['actionFeedback']; beforeAction?: BrowserPageContext['beforeAction']; recordTarget?: BrowserPageContext['recordTarget']; dispatched?(): void | Promise<void> }

export function createBrowserPageDispatch(
  context: BrowserPageContext
): (name: string, args: unknown[], scope?: BrowserPageActionScope) => Promise<unknown> {
  const { session } = context
  let harCapture: ReturnType<typeof openBrowserHarCapture> | undefined
  let network: ReturnType<typeof createBrowserNetworkObservations> | undefined
  const networkObservations = () => network ??= createBrowserNetworkObservations(context)
  let routes: ReturnType<typeof createBrowserNetworkRouting> | undefined
  const networkRouting = () => routes ??= createBrowserNetworkRouting(context)
  const observation = createBrowserPageObservation(context)

  /** Resolves the ref, records its semantic target and passes the first dispatch guard. Every action starts here. */
  async function actionTarget(scope: BrowserPageActionScope | undefined, ref: string, endpoint?: 'destination') {
    const { objectId, send, node, navigationId, replayTarget } = await observation.resolve(ref)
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
      const native = await context.beginNativeInput?.() ?? { input: <T>(command: () => Promise<T>) => command(), end: () => {} }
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
    // This is an observation of the original acknowledged dispatch, including a
    // download trigger. Its animation cannot delay or replace the action result.
    if (press) try { void Promise.resolve(scope?.dispatched?.()).catch(() => {}) } catch { /* Decoration only. */ }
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
      native = await context.beginNativeInput?.() ?? { input: <T>(command: () => Promise<T>) => command(), end: () => {} }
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
      try { void Promise.resolve(scope?.dispatched?.()).catch(() => {}) } catch { /* Decoration only. */ }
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
      native = await context.beginNativeInput?.() ?? { input: <T>(command: () => Promise<T>) => command(), end: () => {} }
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
      try { void Promise.resolve(scope?.dispatched?.()).catch(() => {}) } catch { /* Decoration only. */ }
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
      const native = await context.beginNativeInput?.() ?? { input: <T>(command: () => Promise<T>) => command(), end: () => {} }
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

  /**
   * Fill a file chooser the page opened, by its handle from pageInfo().fileChooser. The chooser names
   * the file input by backend node id on the session it opened in; that id is resolved there, never on
   * another session, and the existing upload owner stages, assigns and verifies the files.
   */
  async function uploadToChooser(handle: string, paths: unknown): Promise<unknown> {
    const chooser = context.interrupts?.chooser(handle)
    if (!chooser) {
      throw new BrowserLocalRecoveryFailure(`${handle} is not an open file chooser: it was filled, replaced by a newer one, or its page navigated. ` +
        'Nothing was sent; read pageInfo().fileChooser for the current one.', 'locator-changed', 'not-dispatched')
    }
    const send = chooser.sessionId ? session.frames.get(chooser.sessionId) : session.sendCommand
    if (!send) throw new BrowserLocalRecoveryFailure(`The frame that opened ${handle} went away. Nothing was sent.`, 'locator-changed', 'not-dispatched')
    const resolved = await send('DOM.resolveNode', { backendNodeId: chooser.backendNodeId }).catch(() => null) as { object?: { objectId?: string } } | null
    const objectId = resolved?.object?.objectId
    if (!objectId) throw new BrowserLocalRecoveryFailure(`The file input behind ${handle} is gone. Nothing was sent.`, 'locator-changed', 'not-dispatched')
    try {
      const receipt = await context.uploads!.upload({ objectId, sendCommand: send }, paths)
      context.interrupts?.consumeChooser(handle)
      return receipt
    } catch (error) {
      if (error instanceof BrowserUploadUnconfirmedError) { context.interrupts?.consumeChooser(handle); context.note(error.message) }
      throw error
    }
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
      const native = await context.beginNativeInput?.() ?? { input: <T>(command: () => Promise<T>) => command(), end: () => {} }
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
    // This is an observation of the original acknowledged dispatch, including a
    // download trigger. Its animation cannot delay or replace the action result.
    try { void Promise.resolve(scope?.dispatched?.()).catch(() => {}) } catch { /* Decoration only. */ }
    return response.result?.value
  }

  async function extractStructured(input: unknown): Promise<unknown> {
    const request = parseBrowserStructuredOutputRequest(input)
    if (!context.structuredOutput) throw new Error('Structured observation ownership is unavailable for this Browser.')
    context.structuredOutput.beforeRead?.(request)
    const owner = context.structuredOutput.source()
    const info = context.pageInfo()
    let send = session.sendCommand
    let sessionId: string | undefined
    let backendNodeId: number | undefined
    let refIsCurrent: (() => boolean) | undefined
    if (request.withinRef) {
      const target = await observation.resolveLatest(request.withinRef, 'structured')
      refIsCurrent = target.isCurrent
      send = target.send
      sessionId = target.node.sessionId
      backendNodeId = target.node.backendNodeId
      await send('Runtime.releaseObject', { objectId: target.objectId }).catch(() => {})
      if (!refIsCurrent()) throw new Error('The structured observation snapshot changed. Take a current snapshot before extraction.')
    }
    const target = await resolveBrowserStructuredTarget(send, {
      ...(request.within ? { within: request.within } : {}), ...(backendNodeId !== undefined ? { backendNodeId } : {})
    })
    try {
      const receipt = await extractBrowserStructuredOutput(request, {
        ...(context.structuredOutput.protectedValues === undefined ? {} : { protectedValues: context.structuredOutput.protectedValues }),
        ...(context.structuredOutput.protectSensitiveInputs === undefined ? {} : { protectSensitiveInputs: context.structuredOutput.protectSensitiveInputs }),
        source: { ...owner, url: info.url, document: target.document,
          scope: { kind: request.within || request.withinRef ? 'subtree' : 'page',
            ...(request.within ? { within: request.within } : {}), ...(request.withinRef ? { withinRef: request.withinRef } : {}) } },
        isCurrent: async () => {
          if (refIsCurrent?.() === false || !context.structuredOutput!.isCurrent(owner.navigationId) ||
              context.pageInfo().navigationId !== owner.navigationId || session.endedReason !== null ||
              (sessionId ? session.frames.get(sessionId) !== send : send !== session.sendCommand)) return false
          return await target.isCurrent() && refIsCurrent?.() !== false && context.structuredOutput!.isCurrent(owner.navigationId)
        },
        read: async (functionDeclaration, value) => {
          const response = await send('Runtime.callFunctionOn', { objectId: target.objectId, functionDeclaration,
            arguments: [{ value }], awaitPromise: true, returnByValue: true }) as {
            result?: { value?: unknown }; exceptionDetails?: { text?: string }
          }
          if (response.exceptionDetails) throw new Error(`Structured observation could not read its rooted document: ${pageAuthoredText(response.exceptionDetails.text)}`)
          return response.result?.value
        },
        register: async (value, source) => {
          if (!context.resultArtifacts) throw new Error('Durable structured results are unavailable for this Browser.')
          return await context.resultArtifacts.store.registerJSON({ workspaceId: source.workspaceId,
            browserId: source.browserId, operationId: source.operationId, navigationId: source.navigationId }, value)
        }
      })
      if (receipt.warning) context.note(receipt.warning)
      return receipt
    } finally {
      await target.release()
    }
  }

  return async (name, args, scope) => {
    switch (name) {
      case 'startHarCapture': {
        if (args.length) throw new TypeError('startHarCapture takes no arguments.')
        if (harCapture) throw new Error('This program already started a HAR capture. Finish its original capture.')
        if (!session.openNetworkSession || !context.registerCleanup)
          throw new Error('The original Browser host does not provide an independent HAR recording lease.')
        let capture: Awaited<ReturnType<typeof openBrowserHarCapture>> | undefined
        const lifecycle = new AbortController()
        const signal = context.signal ? AbortSignal.any([context.signal, lifecycle.signal]) : lifecycle.signal
        const maximumBytes = context.resultArtifacts?.owner.workspaceId ? undefined : BROWSER_RESULT_INLINE_BYTES - 2048
        const opening = openBrowserHarCapture(() => session.openNetworkSession!(), signal, maximumBytes).then(opened => {
          capture = opened
          if (signal.aborted) void opened.finish()
          return opened
        })
        harCapture = opening
        context.registerCleanup(async () => {
          lifecycle.abort()
          if (capture) await capture.finish()
        })
        return { startedAt: (await opening).startedAt, scope: 'page-target-http' }
      }
      case 'finishHarCapture': {
        if (args.length) throw new TypeError('finishHarCapture takes no arguments.')
        if (!harCapture) throw new Error('This program has no original HAR capture.')
        return await (await harCapture).finish()
      }
      case 'routeRequests':
      case 'unrouteRequests':
      case 'setNetworkConditions':
      case 'clearNetworkConditions': {
        const takesInput = name === 'routeRequests' || name === 'setNetworkConditions'
        if (args.length !== (takesInput ? 1 : 0)) throw new TypeError('Unexpected network-rule arguments.')
        const owner = networkRouting()
        if (name === 'routeRequests') return await owner.route(args[0])
        if (name === 'unrouteRequests') return await owner.unroute()
        if (name === 'setNetworkConditions') return await owner.setConditions(args[0])
        return await owner.clearConditions()
      }
      case 'watchRequests':
      case 'readRequests':
      case 'waitForResponse':
      case 'stopWatchingRequests': {
        const maximum = name === 'watchRequests' ? 1 : name === 'stopWatchingRequests' ? 1 : name === 'readRequests' ? 2 : 3
        if (args.length > maximum) throw new TypeError('Unexpected network observation arguments.')
        const observation = networkObservations()
        if (name === 'watchRequests') return await observation.watch(args[0])
        if (name === 'readRequests') return observation.read(args[0], args[1])
        if (name === 'waitForResponse') return await observation.waitForResponse(args[0], args[1], args[2])
        return observation.stop(args[0])
      }
      case 'readResult': {
        if (!context.resultArtifacts) throw new Error('Durable result reading is unavailable for this Browser.')
        const options = args[1]
        if (options !== undefined && (options === null || typeof options !== 'object' || Array.isArray(options))) {
          throw new TypeError('readResult options must contain offset and maxBytes.')
        }
        return await readBrowserResultArtifact(context.resultArtifacts.store,
          args[0] as BrowserResultArtifactReference, context.resultArtifacts.owner,
          options as BrowserResultReadOptions | undefined)
      }
      case 'download': {
        if (!context.downloads) throw new Error('Downloads are unavailable for this Browser. Existing Browser work remains.')
        const options = args[1]
        if (!options || typeof options !== 'object' || Array.isArray(options) ||
            Object.keys(options).some(key => !['path', 'timeoutMs', 'maxBytes'].includes(key))) {
          throw new TypeError('download requires {path, timeoutMs?, maxBytes?}.')
        }
        const input = options as Record<string, unknown>
        if ((input.timeoutMs !== undefined && typeof input.timeoutMs !== 'number') ||
            (input.maxBytes !== undefined && typeof input.maxBytes !== 'number')) throw new TypeError('Download budgets must be numbers.')
        const ref = requireString(args[0], 'ref')
        const receipt = await context.downloads.download(async () => await nativeClick(scope, ref),
          { path: requireString(input.path, 'path'),
            ...(typeof input.timeoutMs === 'number' ? { timeoutMs: input.timeoutMs } : {}),
            ...(typeof input.maxBytes === 'number' ? { maxBytes: input.maxBytes } : {}) })
        const warning = receipt.warning ?? (receipt.status !== 'completed'
          ? `Chromium download ${receipt.status}; no completed Workspace file is available. Inspect the page before triggering it again.` : undefined)
        if (warning) context.note(warning)
        return receipt
      }
      case 'uploadFiles': {
        if (!context.uploads) throw new Error('Uploads are unavailable for this Browser. Existing Browser work remains.')
        const ref = requireString(args[0], 'ref')
        // A chooser the page opened: resolve its file input on the session it opened in, then the same upload owner.
        if (ref.startsWith('chooser-')) return await uploadToChooser(ref, args[1])
        const target = await observation.resolveLatest(ref, 'upload')
        if (!target.isCurrent()) throw new Error('The upload snapshot changed. Take a fresh snapshot and choose the actual file input again.')
        const recordTarget = scope?.recordTarget ?? context.recordTarget
        recordTarget?.(target.replayTarget)
        try {
          return await context.uploads.upload({ objectId: target.objectId, sendCommand: target.send }, args[1])
        } catch (error) {
          if (error instanceof BrowserUploadUnconfirmedError) context.note(error.message)
          throw error
        }
      }
      case 'readDownload': {
        if (!context.downloads) throw new Error('Download reading is unavailable for this Browser.')
        const options = args[1]
        if (options !== undefined && (!options || typeof options !== 'object' || Array.isArray(options) ||
            Object.keys(options).some(key => !['offset', 'maxBytes'].includes(key)))) {
          throw new TypeError('readDownload accepts only {offset?, maxBytes?}.')
        }
        return await context.downloads.read(args[0] as BrowserDownloadReference, options as BrowserDownloadReadOptions | undefined)
      }
      // ── 观察 ──────────────────────────────────────────────────────────
      case 'snapshot':
      case 'snapshotText':
        return await observation.publish(args[0], name === 'snapshotText')
      case 'pageInfo': {
        // A chooser the page opened is part of what the page is showing; a program fills it with uploadFiles(handle, paths).
        const fileChooser = context.interrupts?.pendingChooser()
        return fileChooser ? { ...context.pageInfo(), fileChooser } : context.pageInfo()
      }
      case 'extractStructured':
        return await extractStructured(args[0])
      case 'captureScreenshot':
        if (args.length > 1) throw new Error('captureScreenshot accepts one options object.')
        return await context.captureScreenshot(parseBrowserScreenshotOptions(args[0]))
      case 'setViewport': {
        if (args.length !== 1 || !isBrowserViewport(args[0])) throw new Error('setViewport requires a known preset or {width,height,screenPosition,device?}.')
        if (!context.setViewport) throw new Error('This Browser host does not support execution Viewport. The original page is unchanged.')
        const authorize = scope?.beforeAction ?? context.beforeAction
        authorize?.()
        return context.setViewport(args[0], authorize)
      }
      case 'elementContext': {
        // Agent 读一个元素的完整上下文。**不经指针事件**——目标由 `callOn` 解出来的 CDP 句柄指定，
        // 页面脚本没有机会自己挑目标。人工选择那条路上的 `event.isTrusted` 门禁原样不动：
        // 那是防网页脚本伪造"人选的"的真实边界，这条新入口不碰它（设计 SSOT 的约束）。
        //
        // 归 `observe`：只读，连 scrollIntoView 都不做（那会挪走人此刻正在看的位置）。所以人工
        // 接管之后照常放行。
        const ref = requireString(args[0], 'ref')
        const raw = await callOn(scope, ref, buildBrowserElementContextDeclaration(), [], 'observe')
        // `this` 不是 Element 时页面侧返回 null。这一条要单独成话：它和"ref 解不开"是完全不同的
        // 下一步——前者是 ref 指向了一个文本节点之类，后者是那个 ref 根本不在页面上（`observation.resolve`
        // 已经各自成话了）。含混成一句会让 Agent 不知道该换 ref 还是该重新 snapshot。
        if (raw === null) {
          throw new Error(`${ref} does not point at an element, so it has no element context. Take a fresh snapshot() and use a ref from it.`)
        }
        // 与人工选择走同一道脱敏（同一组固定键 assertExactKeys）。脱敏抛出来的是"提取结果形状不对"
        // ——那是我们自己的 bug 或者页面返回了意外的东西，不该被当成"元素不存在"。
        return sanitizeBrowserElementSelection(raw)
      }

      // ── 动作（全部按 ref） ─────────────────────────────────────────────
      case 'click': {
        // A trusted native press at the element's box, not `this.click()`: pages that ignore
        // synthetic events (isTrusted=false) then behave as they do for a person. Options are read
        // first, so a bad one is refused before the target is touched.
        const options = clickOptions(args[1])
        return await nativeClick(scope, requireString(args[0], 'ref'), true, options)
      }
      case 'fillInput':
        // Native Input.insertText over the whole selection: React/Vue controlled inputs see a real,
        // trusted beforeinput/input pair, and change fires when focus returns, as it does for a person.
        return await nativeText(scope, requireString(args[0], 'ref'), requireString(args[1], 'text'), true)
      case 'typeText':
        // Append at the end of what the field holds. One insert, not per-character key simulation.
        return await nativeText(scope, requireString(args[0], 'ref'), requireString(args[1], 'text'), false)
      case 'pressKey':
        // The key goes to the element's page focus, not the window: the window focus a person is using
        // is never taken (T-012). Page focus returns afterwards unless the key moved it.
        return await nativeKey(scope, requireString(args[0], 'ref'), requireString(args[1], 'key'))
      case 'tap':
      case 'longPress':
      case 'swipe':
      case 'pinch':
        return await nativeTouch(scope, name, args)
      case 'drag':
        if (args.length !== 2 || args.some(ref => typeof ref !== 'string' || !ref.startsWith('@'))) throw new Error('drag requires sourceRef and destinationRef from snapshot().')
        return await nativeDrag(scope, args[0] as string, args[1] as string)
      case 'hover':
        // A native pointer move to the proven box, confirmed by Chromium's own :hover; no press.
        return await nativeClick(scope, requireString(args[0], 'ref'), false)
      case 'scroll':
        return await callOn(
          scope,
          requireString(args[0], 'ref'),
          'function () { this.scrollIntoView({block: "center", behavior: "instant"}) }', [],
          { scroll: 'function () { this.scrollIntoView({block: "center", behavior: "instant"}) }', action: 'function () {}' }
        )

      // ── 等待 ──────────────────────────────────────────────────────────
      case 'waitForElement': {
        // 按**名字**等，不按 ref：ref 是快照发出来的，还没出现的元素当然没有 ref。
        const wanted = requireString(args[0], 'name')
        // waitForElement(name, timeoutMs) or waitForElement(name, {timeoutMs, exact, role}).
        const options = args[1] !== null && typeof args[1] === 'object' && !Array.isArray(args[1]) ? args[1] as { timeoutMs?: unknown; exact?: unknown; role?: unknown } : {}
        const timeoutMs = typeof args[1] === 'number' ? args[1] : typeof options.timeoutMs === 'number' ? options.timeoutMs : DEFAULT_WAIT_MS
        const exact = options.exact === true
        const role = typeof options.role === 'string' ? options.role : undefined
        // A substring match takes "Save" for "Save draft"; exact and role say which one is meant.
        await waitForBrowserCondition(context, `${role ? `a ${role}` : 'an element'} named ${exact ? 'exactly ' : ''}${JSON.stringify(wanted)}`, timeoutMs,
          () => observation.hasElement(wanted, exact, role))
        return await observation.publish()
      }
      case 'waitForLoad':
        return await waitForBrowserLoad(context, args[0])
      case 'waitForUrl':
        return await waitForBrowserUrl(context, args[0], args[1])
      case 'waitForNetworkIdle':
        return await waitForBrowserNetworkIdle(context, args[0])
      case 'wait': {
        const ms = typeof args[0] === 'number' ? args[0] : 0
        await new Promise((resolve) => setTimeout(resolve, ms))
        return null
      }

      // ── 导航 ──────────────────────────────────────────────────────────
      case 'gotoUrl': {
        await context.gotoUrl(requireString(args[0], 'url'))
        observation.navigated()
        return null
      }

      // ── 逃生口 ────────────────────────────────────────────────────────
      case 'js': {
        const expression = requireString(args[0], 'expression')
        // Bounded by the program's remaining time. Chromium's own timeout stops a synchronous loop but
        // not a promise that never settles, so the await is also raced; on expiry the page's script is
        // terminated, which leaves the page itself usable.
        const left = context.remainingMillis ? context.remainingMillis() - WAIT_RETURN_MARGIN_MS : Infinity
        const bounded = Number.isFinite(left)
        const budget = Math.max(1, Math.floor(left))
        let timer: ReturnType<typeof setTimeout> | undefined
        const expired = new Promise<'expired'>(resolve => { if (bounded) timer = setTimeout(() => resolve('expired'), budget) })
        const evaluated = await Promise.race([session.sendCommand('Runtime.evaluate', {
          expression,
          awaitPromise: true,
          returnByValue: true,
          ...(bounded ? { timeout: budget } : {})
        }), expired]).finally(() => clearTimeout(timer)) as { result?: { value?: unknown }; exceptionDetails?: { text?: string } } | 'expired'
        if (evaluated === 'expired' || evaluated.exceptionDetails?.text === 'Execution was terminated') {
          await session.sendCommand('Runtime.terminateExecution').catch(() => {})
          throw new Error(`js() was stopped after ${budget}ms because this program's time is almost up. Its effect on the page is unknown; take a snapshot before continuing.`)
        }
        if (evaluated.exceptionDetails) {
          throw new Error(`The page threw: ${pageAuthoredText(evaluated.exceptionDetails.text)}`)
        }
        return evaluated.result?.value
      }
      case 'acceptDialog':
      case 'dismissDialog': {
        if (!context.interrupts) throw new BrowserLocalRecoveryFailure('This Browser does not answer page dialogs from a program. Nothing was sent.', 'page-dialog', 'not-dispatched')
        const promptText = name === 'acceptDialog' && args[0] !== undefined ? requireString(args[0], 'promptText') : undefined
        return await context.interrupts.answer(name === 'acceptDialog', promptText)
      }

      case 'cdp': {
        const method = requireString(args[0], 'method')
        const params = (args[1] ?? {}) as Record<string, unknown>
        if (method === 'Page.handleJavaScriptDialog') {
          if (typeof params.accept !== 'boolean' || params.promptText !== undefined && typeof params.promptText !== 'string') throw new TypeError('Page.handleJavaScriptDialog requires {accept:boolean,promptText?:string}.')
          if (context.interrupts) return await context.interrupts.answerRaw(params.accept, params.promptText as string | undefined)
          if (!params.accept) return await session.sendCommand(method, params)
          throw new BrowserLocalRecoveryFailure('The current dialog kind is unknown, so approval was not sent. Other Browser calls remain available; cancel this original dialog with {accept:false} or use a host that observes it.', 'page-dialog', 'not-dispatched')
        }
        // The escape hatch reaches only this page. Commands whose effect goes past it are refused
        // before anything is sent, with the ability to use instead (browser-cdp-scope.ts).
        const refusal = browserCdpScopeRefusal(method)
        if (refusal) {
          throw new BrowserLocalRecoveryFailure(`cdp('${method}') ${refusal.reason}, so a page program cannot send it. Nothing was sent. ${refusal.instead}`,
            'cdp-scope', 'not-dispatched')
        }
        if (!isBrowserCdpNativeInput(method)) return await session.sendCommand(method, params)
        // Raw native input is the Agent's own input too: send it under Main's receipt so it never
        // reads as a person taking over, exactly like click() and typeText().
        const native = await context.beginNativeInput?.() ?? { input: <T>(command: () => Promise<T>) => command(), end: () => {} }
        try { return await native.input(() => session.sendCommand(method, params)) } finally { native.end() }
      }

      default:
        // 注入了却没派发的名字会让 Agent 收到一句无从下手的话。这里点名它是谁、以及现在能用什么。
        throw new Error(
          `Page function "${name}" is injected but this Browser cannot serve it. ` +
            'An AgentMux Browser is a single page, so it has no tabs of its own — ' +
            'use gotoUrl() here, and `amux browser open` to get another page.'
        )
    }
  }
}
