import type { BrowserPageNode } from './model/page.js'
import type { BrowserReplayTarget } from './model/browser-operation.js'
import type { BrowserNativeInput, BrowserPageTransport } from './browser-page-transport.js'
import type { BrowserObservationContext } from './browser-page-observation.js'
import type { BrowserResultArtifactStore } from './browser-result-artifact.js'
import type { BrowserUploadPort, BrowserDownloadPort } from './browser-file-port.js'
import type { BrowserResultContext, BrowserResultCurrentOwner } from './model/browser-result-artifact.js'
import type { BrowserPageInterrupts, BrowserPageRead } from './browser-page-interrupts.js'
import type { BrowserScreenshotOptions } from './browser-screenshot-options.js'
import type { BrowserViewport } from '@agentmux/core/browser-viewport'

/** 一次驱动期间，这一层需要从 Browser 那里知道的东西。传闭包而不是传整个 manager：依赖收到最小。 */
export interface BrowserPageContext extends BrowserObservationContext {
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

export interface BrowserPageActionScope {
  read?: BrowserPageRead | undefined
  feedback?: BrowserPageContext['actionFeedback']
  beforeAction?: BrowserPageContext['beforeAction']
  recordTarget?: BrowserPageContext['recordTarget']
  dispatched?(): void | Promise<void>
}

export function requireString(value: unknown, name: string): string {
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
export function pageAuthoredText(text: string | undefined): string {
  if (text === undefined || text.trim() === '') return 'unknown error (the page gave no message)'
  // 字符集与 browser-operation-journal.ts 的 `clampProse` 必须同一个（见那边注释）：`\s` 不含
  // NEL（U+0085），而 NEL 在终端里照样当换行渲染。两条路形态不一致，就得逐条去数谁防住了。
  const oneLine = text.replace(/\p{White_Space}+/gu, ' ').trim()
  return `[page-authored text] ${oneLine}`
}
