import { DEFAULT_WAIT_MS, WAIT_RETURN_MARGIN_MS, waitForBrowserCondition, waitForBrowserLoad, waitForBrowserUrl, waitForBrowserNetworkIdle } from './browser-page-waits.js'
import { createBrowserPageObservation } from './browser-page-observation.js'
import { createBrowserPageInput, clickOptions } from './browser-page-input.js'
import { pageAuthoredText, requireString, type BrowserPageActionScope, type BrowserPageContext } from './browser-page-context.js'
import { buildBrowserElementContextDeclaration } from './browser-selection-script.js'
import { sanitizeBrowserElementSelection } from './browser-selection.js'
import { readBrowserResultArtifact } from './browser-result-artifact.js'
import { BrowserUploadUnconfirmedError } from './browser-file-port.js'
import type { BrowserDownloadReference, BrowserDownloadReadOptions } from './model/browser-download.js'
import type { BrowserResultArtifactReference, BrowserResultReadOptions } from './model/browser-result-artifact.js'
import { extractBrowserStructuredOutput, parseBrowserStructuredOutputRequest } from './browser-structured-output.js'
import { resolveBrowserStructuredTarget } from './browser-structured-target.js'
import { BrowserLocalRecoveryFailure } from './browser-recovery-failure.js'
import { browserCdpScopeRefusal, isBrowserCdpNativeInput } from './browser-cdp-scope.js'
import { createBrowserNetworkObservations } from './browser-network-observation.js'
import { createBrowserNetworkRouting } from './browser-network-routing.js'
import { BROWSER_RESULT_INLINE_BYTES } from './model/browser-result-artifact.js'
import { openBrowserHarCapture } from './browser-har-capture.js'
import { parseBrowserScreenshotOptions } from './browser-screenshot-options.js'
import { isBrowserViewport } from '@agentmux/core/browser-viewport'

export { renderBrowserSnapshotText } from './browser-page-observation.js'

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
  const { nativeClick, nativeKey, nativeTouch, nativeDrag, nativeText, callOn, beginNativeInput } =
    createBrowserPageInput(context, observation.resolve)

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
        const native = await beginNativeInput()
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
