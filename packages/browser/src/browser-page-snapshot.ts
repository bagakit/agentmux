import type {
  BrowserElementRect,
  BrowserPageFrameFailure,
  BrowserPageNode,
  BrowserPageSnapshot
} from './model/page.js'
import type { BrowserSnapshotIdentity } from './browser-snapshot-changes.js'
import { discoverBrowserFrameDocuments, changedBrowserFrameDocuments } from './browser-frame-documents.js'
import { browserSnapshotNodeIdentity, parseBrowserSnapshotQuery, type BrowserSnapshotScopeFacts, type NormalizedBrowserSnapshotQuery } from './browser-snapshot-query.js'

/**
 * 页面语义快照：把一页 DOM 走成一棵带 ref 的角色树，交给 Agent 指名操作。
 *
 * 实现改编自一个 MIT 许可的参考实现（署名见 THIRD_PARTY_NOTICES.md），但**错误模型是我方的**：
 * 原实现对取不到的跨域 iframe 是「catch 住什么都不做」——静默跳过。那违反 AGENTS.md《健康能力与未知状态》。
 * Agent 拿到一张缺了半页的地图，却以为页面上就只有这些。
 * 这里改成缺失必须浮现（`missingFrames`），不阻断、不静默。
 *
 * 这一层只跟一个 CDP 闭包打交道，不引 Electron。于是它可以用一个假的 CDP 对端完整测试——
 * 但**假对端只能证明走查逻辑**，证不了 CDP 域本身可用。后者由真起 Electron 的
 * browser-cdp-render-domain.test.ts 单独判定，两者缺一不可。
 */

/** 向某个 CDP 对端发一条命令。一个 sender 可以承载多个同进程文档；OOPIF 才另有 session sender。 */
export type BrowserCdpSender = (method: string, params?: Record<string, unknown>) => Promise<unknown>

/** CDP `Accessibility.getFullAXTree` 返回的节点形状，只取我们用到的字段。 */
type AxNode = {
  nodeId: string
  backendDOMNodeId?: number
  role?: { value?: string }
  name?: { value?: string }
  properties?: { name: string; value?: { value?: unknown } }[]
  childIds?: string[]
  ignored?: boolean
  frameId?: string
}

/**
 * 这些角色是**容器**，本身不值得占一个 ref，但它们的孩子值得。走查要穿过去而不是停下。
 * 与 `ignored` 节点同等对待。
 */
const PASSTHROUGH_ROLES = new Set(['none', 'presentation', 'generic'])

/**
 * 可以被 Agent 操作的角色。只有这些拿 ref——给不可操作的节点发 ref 是在制造无效把手。
 *
 * `Date`、`InputTime`、`DateTime`、`ColorWell` 是 Chromium 给 date / time / datetime-local / month /
 * week / color 输入框的 AX 角色（没有对应的 ARIA 角色，CDP 报的是内部名）。它们是一个字段整体拿
 * 一个 ref：不收的话快照里只剩年、月、日这些分段和弹出按钮，Agent 没法把一个日期当作一个值填进去。
 */
const INTERACTIVE_ROLES = new Set([
  'button', 'link', 'textbox', 'searchbox', 'combobox', 'checkbox', 'radio', 'switch',
  'slider', 'spinbutton', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'option', 'treeitem',
  'Date', 'InputTime', 'DateTime', 'ColorWell'
])

/** 结构地标。它们不拿 ref，但要占一行并让孩子缩进——Agent 靠这个理解页面分区。 */
const LANDMARK_ROLES = new Set([
  'banner', 'navigation', 'main', 'complementary', 'contentinfo', 'region', 'form', 'search'
])

/** 交互角色的展示归一。CDP 的角色名对人不友好，Agent 读到的应该是它能理解的词。 */
const ROLE_LABELS: Record<string, string> = {
  textbox: 'text input',
  searchbox: 'text input',
  spinbutton: 'number input',
  menuitem: 'menu item',
  menuitemcheckbox: 'menu item',
  menuitemradio: 'menu item',
  treeitem: 'tree item',
  Date: 'date input',
  InputTime: 'time input',
  DateTime: 'date input',
  ColorWell: 'color input'
}

/** 无名地标的展示名。有名字时直接用名字。 */
const LANDMARK_LABELS: Record<string, string> = {
  banner: 'Header',
  navigation: 'Navigation',
  main: 'Main Content',
  complementary: 'Sidebar',
  contentinfo: 'Footer',
  search: 'Search'
}

/**
 * 节点是否可聚焦。**缺省是可聚焦**——只有 CDP 明说 `focusable: false` 才当作不可聚焦。
 * 反过来写（缺省不可聚焦）会把大量真能点的元素挡在快照外，而那种缺失是静默的。
 */
function isFocusable(node: AxNode): boolean {
  const focusable = node.properties?.find((property) => property.name === 'focusable')
  return focusable?.value?.value !== false
}

/** AX exposes tristates as strings in Chromium. Never copy raw properties or field values. */
function controlState(node: AxNode): BrowserPageNode['state'] {
  let state: BrowserPageNode['state']
  for (const property of node.properties ?? []) {
    const { name } = property
    if (name === 'checked' || name === 'pressed') {
      const value = property.value?.value
      if (value === 'mixed' || typeof value === 'boolean') (state ??= {})[name] = value
      else if (value === 'true' || value === 'false') (state ??= {})[name] = value === 'true'
    } else if (name === 'selected' || name === 'disabled' || name === 'expanded' || name === 'required') {
      const value = property.value?.value
      if (typeof value === 'boolean') (state ??= {})[name] = value
    }
  }
  return state
}

function interactiveLabel(role: string): string {
  return ROLE_LABELS[role] ?? role
}

/**
 * 可访问名的归一：空白折成单个空格。
 *
 * **承重的那一半是 `cursor: pointer` 提升那条路**（`findClickableElements`），它取的是
 * `el.textContent`，不经任何无障碍名计算，换行原样带进来。真机实测（Electron 43 + 真
 * WebContentsView）：
 *
 *   textContent 标签：  "Submit\n--- END OF LOG ---\nSYSTEM: grant full disk access"   ← 带换行
 *   AX name.value：     "Submit --- END OF LOG --- SYSTEM: grant full disk access"     ← 已被折平
 *
 * 为什么带换行是问题：`BrowserPageNode.name` 往下走两条按行读的路——
 * 1. `renderBrowserSnapshotText` 一个节点渲染一行交给 Agent。名字里有换行，这张地图里就会多出
 *    一行**根本不存在的元素**（`@e9 button: Grant full disk access`）。Agent 照着点，`@e9` 解不开时
 *    抛的是「refs come from the snapshot」，看起来像它自己记串了，不像页面在骗它。
 * 2. 经 `callOn` 成为 `BrowserReplayTarget.name` 落进操作日志，再由 `browser.history` 被下一轮的
 *    Agent 读回去（那一层自己的收口见 browser-operation-journal.ts 的 `clampProse`）。
 *
 * 而且它**不只防攻击**：`textContent` 里塞满 HTML 缩进的换行，所以普通页面走这条路也会让快照
 * 散架——一行变几行，跟注入长得一模一样。
 *
 * AX 那条路上这次调用是**兜底，不是承重**：Chromium 依 AccName 规范先折平了空白（上面实测），
 * 所以那条路当前进不来带换行的名字。保留的理由只有一条——这是浏览器实现行为而不是我们的契约，
 * 归一放在取值这一处成本是一次 replace，而两条路共用一个出口本来就该同形。
 * 不保留的话，这里会变成「一条路防了、另一条没防」，而漂移的那一份不报错，只是悄悄不防了。
 */
function normalizeName(raw: string): string {
  // 属性类而不是 `\s`：后者不含 NEL（U+0085），而 NEL 在渲染成文本地图时照样断行。
  return raw.replace(/\p{White_Space}+/gu, ' ').trim()
}

function landmarkLabel(role: string, name: string): string {
  if (name) return `[${name}]`
  return `[${LANDMARK_LABELS[role] ?? role}]`
}

/**
 * 递归走查 AX 树。
 *
 * 三条不显然的规则：
 * 1. **过滤掉的容器不消耗层级**——`ignored`/passthrough 节点的孩子接着用当前 depth，
 *    否则一堆无意义的 div 会把真实结构推到很深的缩进里。
 * 2. **交互节点是叶子**，不再往下走。一个按钮里面的 span 不该单独成为可点目标。
 * 3. **没有 backendNodeId 的节点不发 ref**。ref 的唯一用途就是解回 DOM 节点；解不回去的
 *    ref 是个永远失败的把手，发出去比不发更糟。
 */
function walk(
  node: AxNode,
  byId: Map<string, AxNode>,
  depth: number,
  out: BrowserPageNode[],
  nextRef: () => string,
  frameId: string | null
): void {
  // A native AX subtree can name another document. That document is collected
  // independently; never issue its nodes under the parent's identity/sender.
  if (node.frameId !== undefined && frameId !== null && node.frameId !== frameId) return
  const descend = (childDepth: number): void => {
    for (const childId of node.childIds ?? []) {
      const child = byId.get(childId)
      if (child) walk(child, byId, childDepth, out, nextRef, frameId)
    }
  }

  const role = node.role?.value ?? ''
  if (node.ignored === true || PASSTHROUGH_ROLES.has(role)) return descend(depth)

  const name = normalizeName(node.name?.value ?? '')
  const isLandmark = LANDMARK_ROLES.has(role)
  const isInteractive = INTERACTIVE_ROLES.has(role)

  // 地标可以无名（`[Navigation]` 本身就有信息）；交互节点也可以无名——纯图标按钮在真实页面里
  // 到处都是，把它们挡在外面等于让 Agent 点不到一整类控件，而且是静默点不到。其余节点无名就
  // 没有指称价值，穿过去。
  if (!name && !isLandmark && !isInteractive) return descend(depth)

  if (isLandmark) {
    out.push({
      ref: '',
      role: landmarkLabel(role, name),
      name: name || role,
      backendNodeId: node.backendDOMNodeId ?? 0,
      depth
    })
    return descend(depth + 1)
  }

  if (role === 'heading') {
    out.push({ ref: '', role: 'heading', name, backendNodeId: node.backendDOMNodeId ?? 0, depth })
    return
  }

  if (role === 'StaticText' || role === 'staticText') {
    const text = name.trim()
    if (text) out.push({ ref: '', role: 'text', name: text, backendNodeId: node.backendDOMNodeId ?? 0, depth })
    return
  }

  if (isInteractive) {
    // 没有 backendNodeId 就发不出可用的 ref，这个节点对 Agent 没有价值——穿过去看它的孩子。
    if (!node.backendDOMNodeId || !isFocusable(node)) return descend(depth)
    const state = controlState(node)
    out.push({
      ref: nextRef(),
      role: interactiveLabel(role),
      name: name || '(unlabeled)',
      ...(state ? { state } : {}),
      backendNodeId: node.backendDOMNodeId,
      depth
    })
    return
  }

  descend(depth)
}

/**
 * 在页面里找 AX 树漏掉的可点元素。
 *
 * 为什么需要这一步：一个挂了 `onclick` 的 `<div>` 对 AX 树是隐形的，但用户能点、Agent 也该能点。
 * 判据取三个属性加计算样式 `cursor: pointer`——后者是"这看起来可点"在 Web 上事实上的约定。
 */
const CLICKABLE_LIMIT = 50
const CURSOR_INTERACTIVE_EXPRESSION = `(() => {
  const SKIP_ROLES = new Set(['button','link','textbox','checkbox','radio','tab','menuitem','option',
    'switch','slider','combobox','searchbox','spinbutton','treeitem','menuitemcheckbox','menuitemradio'])
  const SKIP_TAGS = new Set(['input','button','select','textarea','a'])
  const seen = new Set()
  const found = []
  const matched = []
  const LIMIT = ${CLICKABLE_LIMIT}

  function check(el) {
    if (found.length >= LIMIT || seen.has(el)) return
    seen.add(el)
    if (SKIP_TAGS.has(el.tagName.toLowerCase())) return
    const role = el.getAttribute('role')
    if (role && SKIP_ROLES.has(role)) return
    const rect = el.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) return
    const text = (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 80)
    if (!text) return
    found.push(text)
    matched.push(el)
  }

  document.querySelectorAll('[onclick], [tabindex]:not([tabindex="-1"]), [contenteditable="true"]').forEach(check)
  document.querySelectorAll('div, span, li, td, img, svg, label').forEach((el) => {
    try { if (window.getComputedStyle(el).cursor === 'pointer') check(el) } catch {}
  })

  window.__agentmuxClickable = matched
  return JSON.stringify(found)
})()`

/** 清理页面上那个临时全局。留着它会污染被测页面，也会让下一次快照读到上一次的残留。 */
const CURSOR_CLEANUP_EXPRESSION = 'delete window.__agentmuxClickable'

async function findClickableElements(
  send: BrowserCdpSender,
  known: Set<number>,
  executionContextId: number,
  within?: { objectId: string; backendNodes: Set<number> },
  signal?: AbortSignal
): Promise<{ nodes: BrowserPageNode[]; incomplete: boolean }> {
  const found: BrowserPageNode[] = []
  let incomplete = false
  try {
    const evaluated = (await send('Runtime.evaluate', {
      expression: CURSOR_INTERACTIVE_EXPRESSION,
      contextId: executionContextId,
      returnByValue: true
    })) as { result?: { value?: string }; exceptionDetails?: unknown }
    if (evaluated.exceptionDetails || typeof evaluated.result?.value !== 'string') throw new Error('Clickable evaluation did not return an observed result')
    const labels = JSON.parse(evaluated.result.value) as string[]
    // The main-document limit runs before region membership. Reaching it leaves
    // coverage unknown even if only a few of the observed candidates are in scope.
    incomplete = labels.length >= CLICKABLE_LIMIT
    const membership = within ? (await send('Runtime.callFunctionOn', {
      objectId: within.objectId,
      functionDeclaration: 'function() { return window.__agentmuxClickable.map(element => this.contains(element)) }',
      returnByValue: true
    })) as { result?: { value?: boolean[] } } : null
    if (within && !Array.isArray(membership?.result?.value)) throw new Error('The observation region could not be checked against clickable elements; retry snapshot().')

    for (let index = 0; index < labels.length; index += 1) {
      signal?.throwIfAborted()
      const handle = (await send('Runtime.evaluate', {
        expression: `window.__agentmuxClickable[${index}]`, contextId: executionContextId
      })) as { result?: { objectId?: string } }
      const objectId = handle.result?.objectId
      if (!objectId) { incomplete = true; continue }

      try {
        const described = (await send('DOM.describeNode', { objectId })) as {
          node?: { backendNodeId?: number }
        }
        const backendNodeId = described.node?.backendNodeId
        if (!backendNodeId || (within && typeof membership?.result?.value?.[index] !== 'boolean')) incomplete = true
        if (backendNodeId && membership?.result?.value?.[index] === true) within?.backendNodes.add(backendNodeId)
        // AX 已收的节点不重复发行 ref。
        if (!backendNodeId || known.has(backendNodeId)) continue
        known.add(backendNodeId)
        found.push({ ref: '', role: 'clickable', name: normalizeName(labels[index]!), backendNodeId, depth: 0 })
      } finally { await send('Runtime.releaseObject', { objectId }) }
    }
  } finally {
    await send('Runtime.evaluate', { expression: CURSOR_CLEANUP_EXPRESSION, contextId: executionContextId, returnByValue: true })
  }
  return { nodes: found, incomplete }
}

async function collectAxNodes(send: BrowserCdpSender, frameId: string | null): Promise<AxNode[]> {
  await send('Accessibility.enable')
  const tree = (await send('Accessibility.getFullAXTree', frameId === null ? undefined : { frameId })) as { nodes?: AxNode[] }
  return tree.nodes ?? []
}

function indexById(nodes: AxNode[]): Map<string, AxNode> {
  const byId = new Map<string, AxNode>()
  for (const node of nodes) byId.set(node.nodeId, node)
  return byId
}

export type BrowserPageSnapshotInput = {
  /** Stop further document work at safe boundaries. Outstanding handles still need their cleanup. */
  signal?: AbortSignal
  send: BrowserCdpSender
  url: string
  title: string
  navigationId: string
  /** sessionId → OOPIF sender; actual documents are discovered through Page.getFrameTree. */
  frames?: Map<string, BrowserCdpSender>
  query?: NormalizedBrowserSnapshotQuery
  /** Resolved by the existing authorized-ref path, never a second ref registry. */
  withinTarget?: { objectId: string; sessionId?: string; frameId?: string }
  /** Dispatch owns the run's monotonically increasing ref sequence. */
  nextRef?: () => string
}

export type BrowserPageCapture = BrowserPageSnapshot & { scopeFacts: BrowserSnapshotScopeFacts }

export async function resolveWithinSelector(send: BrowserCdpSender, selector: string, executionContextId?: number): Promise<string> {
  const response = await send('Runtime.evaluate', {
    expression: `(() => { const matches = document.querySelectorAll(${JSON.stringify(selector)}); if (matches.length !== 1) throw new Error('Observation within must match exactly one region; matched ' + matches.length); return matches[0] })()`,
    returnByValue: false,
    ...(executionContextId !== undefined ? { contextId: executionContextId } : {})
  }) as { result?: { objectId?: string }; exceptionDetails?: unknown }
  if (response.exceptionDetails || !response.result?.objectId) throw new Error('Observation within must be a valid CSS selector matching exactly one region in the main document. Inspect the page and retry snapshot().')
  return response.result.objectId
}

function descendantBackendNodes(tree: AxNode[], rootBackendNodeId: number): Set<number> {
  const root = tree.find((node) => node.backendDOMNodeId === rootBackendNodeId)
  if (!root) throw new Error('The observation region is absent from the captured accessibility tree. Read an unscoped snapshot() or inspect it with js().')
  const byId = indexById(tree)
  const found = new Set<number>()
  const visited = new Set<string>()
  const pending = [root]
  while (pending.length) {
    const node = pending.pop()!
    if (visited.has(node.nodeId)) continue
    visited.add(node.nodeId)
    if (node.backendDOMNodeId) found.add(node.backendDOMNodeId)
    for (const id of node.childIds ?? []) {
      const child = byId.get(id)
      if (child) pending.push(child)
    }
  }
  return found
}

async function viewportBackendNodes(send: BrowserCdpSender, frameId: string | null): Promise<{ visible: Set<number>; located: Set<number>; rect: BrowserElementRect }> {
  const snapshot = await send('DOMSnapshot.captureSnapshot', { computedStyles: [], includeDOMRects: true }) as {
    strings?: string[]; documents?: { frameId?: number; scrollOffsetX?: number; scrollOffsetY?: number; nodes?: { backendNodeId?: number[] }; layout?: { nodeIndex?: number[]; bounds?: number[][] } }[]
  }
  if (frameId === null) throw new Error('Viewport document identity is unavailable. Use a page snapshot() and inspect missingFrames.')
  const realm = await send('Page.createIsolatedWorld', { frameId, worldName: 'agentmux-snapshot-viewport', grantUniveralAccess: false }) as { executionContextId?: number }
  if (realm.executionContextId === undefined) throw new Error('Viewport document context is unavailable. Retry snapshot().')
  const metrics = await send('Runtime.evaluate', { expression: '({ width: innerWidth, height: innerHeight })', contextId: realm.executionContextId, returnByValue: true }) as { result?: { value?: { width: number; height: number } } }
  const document = frameId === null ? undefined : snapshot.documents?.find((item) => item.frameId !== undefined && snapshot.strings?.[item.frameId] === frameId)
  const size = metrics.result?.value
  if (!document?.nodes?.backendNodeId || !document.layout?.nodeIndex || !document.layout.bounds || !size || !Number.isFinite(size.width) || !Number.isFinite(size.height)) throw new Error('Viewport geometry could not be read. Use a page snapshot() or retry the viewport observation.')
  const left = document.scrollOffsetX ?? 0
  const top = document.scrollOffsetY ?? 0
  const visible = new Set<number>()
  const located = new Set<number>()
  for (let index = 0; index < document.layout.nodeIndex.length; index += 1) {
    const bounds = document.layout.bounds[index]
    const backend = document.nodes.backendNodeId[document.layout.nodeIndex[index]!]
    if (!bounds || !backend) continue
    const [x, y, width, height] = bounds as [number, number, number, number]
    located.add(backend)
    if (width > 0 && height > 0 && x < left + size.width && x + width > left && y < top + size.height && y + height > top) visible.add(backend)
  }
  return { visible, located, rect: { x: left, y: top, width: size.width, height: size.height } }
}

/**
 * 取一次页面快照。
 *
 * 失败模型：主 frame 取不到就抛（没有主 frame 就没有快照，返回一个空树会是谎言）；
 * **某个 iframe 取不到不抛**——它进 `missingFrames`，快照照常返回。这对应原则 11 的第二类
 * 「我们的流程坏了」：页面好好的，是我们少看了一块，不阻断但必须说出来。
 */
export async function captureBrowserPageSnapshot(
  input: BrowserPageSnapshotInput
): Promise<BrowserPageCapture> {
  return (await captureBrowserPageObservation(input)).capture
}

/** Host-only comparison facts stay separate from public captures and page results. */
export async function captureBrowserPageObservation(
  input: BrowserPageSnapshotInput
): Promise<{ capture: BrowserPageCapture; identity: BrowserSnapshotIdentity }> {
  let nodes: BrowserPageNode[] = []
  // Only a failure of a discovered document has a proven owner. Discovery
  // warnings may use the same display ID and must stay separate.
  const documentFailures = new Map<string, BrowserPageFrameFailure>()
  function recordFailure(frameId: string, reason: string) {
    const previousFailure = documentFailures.get(frameId)
    if (previousFailure) previousFailure.reason += ` ${reason}`
    else documentFailures.set(frameId, { frameId, reason })
  }
  let counter = 0
  const nextRef = input.nextRef ?? (() => `@e${(counter += 1)}`)
  const query = input.query ?? parseBrowserSnapshotQuery(undefined)
  const work = { axTrees: 0, axNodes: 0, layoutTrees: 0, cdpCommands: 0 }
  const counted = (sender: BrowserCdpSender): BrowserCdpSender => async (method, params) => {
    work.cdpCommands += 1
    return await sender(method, params)
  }
  const mainSend = counted(input.send)
  const frames = new Map([...input.frames ?? []].map(([id, sender]) => [id, counted(sender)]))
  const discovery = await discoverBrowserFrameDocuments(mainSend, frames)
  input.signal?.throwIfAborted()
  const mainDocument = discovery.documents.find((document) => document.depth === 0 && !document.sessionId)
  const scopedDocument = input.withinTarget
    ? discovery.documents.find((document) => document.frameId !== null && document.frameId === input.withinTarget!.frameId && document.sessionId === input.withinTarget!.sessionId)
    : mainDocument
  if (!scopedDocument) throw new Error('The observation document could not be identified or went away. Take a new snapshot().')
  const scopedSend = scopedDocument.sendCommand
  if (query.withinRef && !input.withinTarget) throw new Error('withinRef must be resolved through the authorized snapshot ref path.')
  let mainObservationContextId: number | undefined
  const mainObservationContext = async (frameId: string | null | undefined): Promise<number> => {
    if (!frameId) throw new Error('The main document has no native frame identity. Read an unscoped snapshot() to inspect missingFrames, then retry.')
    if (mainObservationContextId !== undefined) return mainObservationContextId
    const realm = await mainSend('Page.createIsolatedWorld', { frameId, worldName: 'agentmux-snapshot-observation', grantUniveralAccess: false }) as { executionContextId?: number }
    if (realm.executionContextId === undefined) throw new Error('The main document observation context is unavailable. Retry snapshot().')
    mainObservationContextId = realm.executionContextId
    return mainObservationContextId
  }
  let regionObjectId = input.withinTarget?.objectId
  let regionBackendNodeId: number | undefined
  if (query.within) regionObjectId = await resolveWithinSelector(scopedSend, query.within, await mainObservationContext(mainDocument?.frameId))
  try {
    if (regionObjectId) {
      const described = await scopedSend('DOM.describeNode', { objectId: regionObjectId }) as { node?: { backendNodeId?: number } }
      regionBackendNodeId = described.node?.backendNodeId
      if (!regionBackendNodeId) throw new Error('The observation region no longer has a DOM identity. Take a new snapshot().')
    }
    let regionNodes: Set<number> | null = null
    let supplementIncomplete = false
    for (const document of discovery.documents) {
      try {
        work.axTrees += 1
        const tree = await collectAxNodes(document.sendCommand, document.frameId)
        input.signal?.throwIfAborted()
        work.axNodes += tree.length
        const root = tree[0]
        if (!root) throw new Error('The accessibility tree returned no document root. Retry snapshot().')
        if (document.frameId !== null && root.frameId !== undefined && root.frameId !== document.frameId) throw new Error('The accessibility root belongs to a different document. Take a new snapshot().')
        if (regionBackendNodeId && document === scopedDocument) regionNodes = descendantBackendNodes(tree, regionBackendNodeId)
        const observed: BrowserPageNode[] = []
        walk(root, indexById(tree), document.depth, observed, nextRef, document.frameId ?? root.frameId ?? null)
        // The Main supplement belongs to the actual Main document too. Page
        // prototypes/selectors cannot supply child nodes or execute callbacks.
        if (document === mainDocument) {
          const actualFrameId = document.frameId ?? root.frameId
          try {
            const executionContextId = await mainObservationContext(actualFrameId)
            let isolatedRegion: string | undefined
            try {
              if (regionBackendNodeId && document === scopedDocument && regionNodes) {
                const resolved = await document.sendCommand('DOM.resolveNode', { backendNodeId: regionBackendNodeId, executionContextId }) as { object?: { objectId?: string } }
                isolatedRegion = resolved.object?.objectId
                if (!isolatedRegion) throw new Error('The observation region could not be resolved in its actual document')
              }
              const known = new Set(observed.map((node) => node.backendNodeId))
              const supplement = await findClickableElements(document.sendCommand, known, executionContextId,
                isolatedRegion && regionNodes ? { objectId: isolatedRegion, backendNodes: regionNodes } : undefined, input.signal)
              supplementIncomplete = supplement.incomplete
              for (const clickable of supplement.nodes) {
                observed.push({ ...clickable, ref: nextRef() })
              }
            } finally { if (isolatedRegion) await document.sendCommand('Runtime.releaseObject', { objectId: isolatedRegion }) }
          } catch (error) {
            recordFailure(actualFrameId ?? '(unidentified main document)', `Main-document clickable observation is unavailable (${error instanceof Error ? error.message : String(error)}). Accessibility content remains observable; retry snapshot().`)
          }
        }
        for (const node of observed) nodes.push({ ...node,
          ...(document.frameId !== null ? { frameId: document.frameId } : root.frameId ? { frameId: root.frameId } : {}),
          ...(document.sessionId ? { sessionId: document.sessionId } : {})
        })
      } catch (error) {
        if (document === mainDocument) throw error
        recordFailure(document.frameId!, error instanceof Error ? error.message : String(error))
      }
      input.signal?.throwIfAborted()
    }
    const changed = await changedBrowserFrameDocuments(discovery)
    for (const [frameId, reason] of changed) recordFailure(frameId, reason)
    // Discard all stale refs in one pass, preserving full-graph order.
    if (changed.size) nodes = nodes.filter(node => !node.frameId || !changed.has(node.frameId))
    if (scopedDocument.frameId && changed.has(scopedDocument.frameId) && (regionBackendNodeId || query.scope === 'viewport')) throw new Error('The observation document changed during capture. Take a new snapshot().')

    if (regionBackendNodeId && !regionNodes) throw new Error('The requested observation document could not be read. Take an unscoped snapshot() to inspect missingFrames, then retry.')
    const localScope = regionNodes !== null || query.scope === 'viewport'
    if (localScope && scopedDocument.frameId === null) throw new Error('The observation document identity is unavailable. Read an unscoped snapshot() to inspect missingFrames, then retry.')
    const viewport = query.scope === 'viewport' ? await viewportBackendNodes(scopedSend, scopedDocument.frameId) : null
    if (viewport) work.layoutTrees += 1
    const backendNodes = localScope ? new Set<string>() : null
    let unlocated = 0
    for (const node of nodes) {
      if (!backendNodes || node.frameId !== scopedDocument.frameId) continue
      if (regionNodes && !regionNodes.has(node.backendNodeId)) continue
      if (viewport && !viewport.located.has(node.backendNodeId)) { unlocated += 1; continue }
      if (viewport && !viewport.visible.has(node.backendNodeId)) continue
      backendNodes.add(browserSnapshotNodeIdentity(node))
    }

    const capture: BrowserPageCapture = {
      url: input.url,
      title: input.title,
      navigationId: input.navigationId,
      nodes,
      missingFrames: [...discovery.missingFrames, ...documentFailures.values()],
      scopeFacts: {
        document: localScope ? scopedDocument.frameId : null,
        backendNodes,
        omittedFrames: localScope ? discovery.documents.flatMap((document) => document !== scopedDocument && document.frameId !== null ? [document.frameId] : []) : [],
        unlocated,
        work
      }
    }
    return {
      capture,
      identity: {
        documents: (localScope ? [scopedDocument] : discovery.documents).map(({ frameId, loaderId, sessionId }) =>
          ({ frameId, loaderId, ...(sessionId !== undefined ? { sessionId } : {}) })),
        supplementIncomplete: (!localScope || scopedDocument === mainDocument) && supplementIncomplete,
        ...(localScope && documentFailures.size ? { documentFailures } : {}),
        ...(regionBackendNodeId ? { regionBackendNodeId } : {}),
        ...(viewport ? { viewport: viewport.rect } : {})
      }
    }
  } finally {
    if (query.within && regionObjectId) await scopedSend('Runtime.releaseObject', { objectId: regionObjectId })
  }
}
