// Workbench 命令与落点解析层——纯函数，不碰窗口。哪个键触发哪个动作、平台切分、非终端可编辑控件的
// 门，全部收进了 `shortcut-registry.ts`（SSOT，那条「非 mac 绝不吃裸 Ctrl+字母」的底线在那里只表达
// 一次）。本文件只负责：把注册表匹配出的**绑定 id** 翻译成一个具体命令，再把命令解析成落点（哪个
// Workspace/Tab/Region）并转发到 store action。
//
// 判定为什么留在纯函数里（与注册表同一个理由）：本仓库组件测试用 `renderToStaticMarkup`，effect 不
// 跑、也发不出 DOM 事件，写进 App 的 `useEffect` 里的分支没有断言够得着。所以「这个 id 是哪个命令、
// 落到哪张 Tab/哪一格」这些承重判定全留在这里，App 的监听器只做无分支的转发与 preventDefault。

import {
  regionIds,
  workbenchRegionBounds,
  regionInDirection,
  type WorkbenchViewLayout,
  type SplitDirection,
  type WorkspaceLayout
} from '@agentmux/layout'
import type { SessionSnapshot } from '../../../shared/contracts'
import type { WorkbenchWindowDocument } from '../../../shared/workbench-windows'
import type { WorkbenchTab } from './workbench-tabs'
import { activeWorkbenchSurface } from './workbench-tabs'
import { isSessionSurface } from './workbench-surface-kinds'
import { nextAttentionSessionId } from './agent-attention'
import { activeTopicIdFromLayout, layoutForActiveTopic } from './scratch-topic-layout'
import { SHORTCUT_BINDINGS } from './shortcut-registry'
import { logicalRegionId, layoutForLogicalRegionFocus, type RegionFocusCause } from './region-focus'
import { workbenchObjectLayout, workbenchSelectionCatalog, type NavigationState } from './desktop-focus-navigation'
import { isOriginalSourceWorkspaceProjection } from './original-space-navigation'
import type { WorkbenchProjectionSelection } from './workbench-projection'

/**
 * 一次按键解析出的命令——已经定到「哪个动作、往哪个方向、第几张」，但**落点（哪个 Workspace/Tab/
 * Region）留给落点解析**：落点要读按下那一刻的实时 store 投影，纯判定层不该也够不着那份状态。
 */
export type WorkbenchShortcutCommand =
  /** 按序号切 Tab；`ordinal` 是 1 基绝对序号，`'last'` 恒指最后一张。 */
  | { kind: 'select-tab'; ordinal: number | 'last' }
  /** 相对切 Tab：往前/往后一张，到头回绕。 */
  | { kind: 'step-tab'; delta: 1 | -1 }
  /** 关闭当前焦点 Region。 */
  | { kind: 'close-region' }
  /** 关闭整张 Tab，无论是否分屏。 */
  | { kind: 'close-tab' }
  /** 在所见活动组里新开一张初始页（launcher）Tab。 */
  | { kind: 'new-tab' }
  /** 沿 `direction` 分出一格。 */
  | { kind: 'split'; direction: SplitDirection }
  /** 把焦点移到 `direction` 方向上相邻的那一格 Region。 */
  | { kind: 'focus-region'; direction: SplitDirection }
  /** 把当前焦点格与 `direction` 方向上相邻的那一格互换位置。 */
  | { kind: 'swap-region'; direction: SplitDirection }

/**
 * 这个和弦是否落在「非终端的可编辑控件」里——Agent composer 的文本框、Tab 内联重命名框这类原生输入。
 *
 * 窗口级 capture 监听存在的唯一理由，是抢在聚焦的 xterm 文本代理之前拿到键（终端要独占它们）。所以
 * **终端里的输入也视为编辑作用域**（`insideTerminal` 为真时返回 true，让带 not-in-editable 门的工作台快捷键交给 TUI）；但普通表单控件里用户是
 * 在打字/改名，Cmd+D 不该顺手把这一格分屏、Cmd+W 不该关掉正在打字的那一格。DOM 侧由 App 判定
 * `insideTerminal`（`.xterm` 子树内即为真），这里只做与 DOM 无关的纯判定，测试够得着。
 *
 * **聚焦画面认领的和弦也算编辑作用域**（`surfaceOwnsChord`：事件目标所在的画面经 `claimSurfaceChords` 认领了这个和弦）。
 * 截图标注编辑器的画布不是表单控件，但 Cmd+D 复制标注、Cmd+[ / Cmd+] 调层级由它自己处理；若窗口路由先拿走，按键会分屏
 * 或切 Tab，编辑器见到 defaultPrevented 就放手。认领按和弦判定，画面没认领的工作台和弦照常生效。
 */
export function isEditableChordTarget(target: {
  tagName: string
  isContentEditable: boolean
  insideTerminal: boolean
  surfaceOwnsChord: boolean
}): boolean {
  if (target.insideTerminal || target.surfaceOwnsChord) return true
  return target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable
}

/**
 * 方向命令的两族——`focus-region.<dir>` 与 `swap-region.<dir>`——由同一条正则翻译。
 *
 * 刻意不写成八行 `if (id === …)`：这两族的方向集合必须**恒等**。它们答的是同一个问题的两半（「走到左边那格」
 * 与「把这一格搬到左边」），方向由同一个 `regionInDirection` 解析；一族多认一个方向、或某族漏一个，界面上
 * 就是「能走过去但换不过去」这种没人能从代码里看出来的不对称。写成一条正则后，方向清单只有一份，加一个方向
 * 两族同时得到，漏不掉。
 *
 * 方向名在这里是运行期的一份手抄——`SplitDirection` 只是类型，全仓没有对应的运行期数组，所以 tsc 挡不住这
 * 四个词与类型分岔。补法不是再抄一份，而是让 `commandForWorkbenchId` 的产出反过来被类型收窄（下面 `as`
 * 之前先过 `DIRECTION_COMMANDS`），并由测试断言「注册表里每一条 `workbench.(focus|swap)-region.*` 都翻译得
 * 出命令，且翻译出的方向与 id 里那个词逐字相同」。
 */
const DIRECTION_COMMAND_ID = /^workbench\.(focus-region|swap-region)\.(left|right|up|down)$/

/**
 * 把一个 workbench 绑定 id 翻译成命令。id 由注册表匹配得出（`matchShortcut` scope `window`），这里只做
 * 「id → 命令」这一步纯翻译，不认识的 id（比如 quick-switch.toggle 这类非 workbench 动作）返回 null。
 */
export function commandForWorkbenchId(id: string): WorkbenchShortcutCommand | null {
  const selectTab = id.match(/^workbench\.select-tab\.(\d)$/)
  if (selectTab) {
    const digit = selectTab[1]!
    // 1..8 是绝对序号；9 恒指最后一张（浏览器/终端惯例：第 9 个键跳末尾，而不是要求正好九张）。
    return { kind: 'select-tab', ordinal: digit === '9' ? 'last' : Number(digit) }
  }
  // 每个方向两个 id 拼法——括号和弦与方向键和弦——合流到同一条命令。这个合流点就是「一个动作两个键」
  // 的落地处：注册表侧是两条各自独立的绑定（各有自己的和弦、自己的 cheat-sheet 行、自己的碰撞检查），
  // 到这里收成一个动作。分开写而不是让注册表装两个和弦，是因为 Chord 一条绑定只装得下一个。
  if (id === 'workbench.previous-tab' || id === 'workbench.previous-tab.arrow') {
    return { kind: 'step-tab', delta: -1 }
  }
  if (id === 'workbench.next-tab' || id === 'workbench.next-tab.arrow') {
    return { kind: 'step-tab', delta: 1 }
  }
  if (id === 'workbench.new-tab') return { kind: 'new-tab' }
  if (id === 'workbench.close-region') return { kind: 'close-region' }
  if (id === 'workbench.close-tab') return { kind: 'close-tab' }
  if (id === 'workbench.split.right') return { kind: 'split', direction: 'right' }
  if (id === 'workbench.split.down') return { kind: 'split', direction: 'down' }
  const directional = id.match(DIRECTION_COMMAND_ID)
  if (directional) {
    // 两个捕获组正是命令的两个字段，所以 kind 与 direction 都从 id 本身取，不经任何映射表——映射表会是
    // 「id 说 left、表说 right」这类漂移的容身处，而这里连表都没有。
    return {
      kind: directional[1] as 'focus-region' | 'swap-region',
      direction: directional[2] as SplitDirection
    }
  }
  return null
}

/**
 * 序号落到哪张 Tab。1 基；`'last'` 取末尾。越界不回绕——按了不存在的序号当没按，回绕会把
 * 「跳到第 5 张」变成难以预料的落点。
 */
export function tabIdForOrdinal(
  tabOrder: readonly string[],
  ordinal: number | 'last'
): string | null {
  if (ordinal === 'last') return tabOrder.at(-1) ?? null
  return tabOrder[ordinal - 1] ?? null
}

/**
 * 从当前那张往前/往后一张，**到头回绕**。
 *
 * 为什么这里回绕、而上面 `tabIdForOrdinal` 明确不回绕：两者问的是不同的问题。绝对序号说的是
 * 「去第 5 张」，没有第 5 张时回绕会跳到一个用户根本没指的位置；相对导航说的是「往后翻一张」，
 * 而"最后一张的下一张是第一张"正是所有 Tab 界面的通行行为——不回绕会让末尾那张变成死胡同，
 * 用户得改用鼠标或数字键才回得去。共用一个函数会强迫这两条规则之一让步。
 *
 * 当前 Tab 不在 `tabOrder` 里（刚被关掉、或活动项为 null）时，落点按方向取两端：往后一张给第一张，
 * 往前一张给最后一张。**不能靠让 `indexOf` 的 -1 直接参与取模**——那样往前一张会算成 `length - 2`，
 * 落到一张毫无道理的中间 Tab 上（三张时落第二张）。这里两端都是显式取的。
 *
 * 只有一张 Tab 时回绕到自己，于是这次按键什么也不改变——比返回 null 好，因为"只有一张"和
 * "一张都没有"是两回事，后者才该什么都不做。
 */
export function tabIdForStep(
  tabOrder: readonly string[],
  activeTabId: string | null,
  delta: 1 | -1
): string | null {
  if (tabOrder.length === 0) return null
  const current = activeTabId === null ? -1 : tabOrder.indexOf(activeTabId)
  if (current < 0) return delta === 1 ? tabOrder[0]! : tabOrder[tabOrder.length - 1]!
  // 先加 length 再取模：JS 的 % 对负数给负数，0 - 1 得 -1 而不是 length - 1，直接取模会索引出 undefined。
  return tabOrder[(current + delta + tabOrder.length) % tabOrder.length] ?? null
}

/**
 * 焦点格沿 `direction` 的相邻 Region。
 *
 * 用归一化几何（`workbenchRegionBounds`）而不是遍历分屏树：树的父子关系不等于屏幕上的上下左右，
 * 一个嵌套分屏里「右边那一格」可能在树上隔着好几层。几何是用户眼里方向的唯一真相。
 *
 * 「某方向上是哪一格」的判定本身委托给 `split-direction` 的 `regionInDirection`——那是这个问题在整个
 * 渲染层的唯一落点，Agent 侧寻址（`directional-addressing.regionNeighbor` → `inspect` 报给 Agent 的
 * neighbors）走的是同一个函数。这一点是刻意收拢的：此前键盘这一侧另有一套数学（不设重叠判定、按「x 更大
 * + 中心最近」选），于是对同一份布局、同一个方向，键盘聚焦到的格子可能与 `inspect` 告诉 Agent 的邻居
 * **不是同一格**——将来「把我和右边那格互换」就会换到 Agent 认知之外的一格。收成一处后两侧恒等；那套
 * 旧「中心最近」数学为何不对、连完整平铺也挡不住斜错开格，见 `split-direction` 的 `regionInDirection` 注释。
 *
 * 单格（没分屏）或出发点不在布局里时返回 `null`。
 */
export function adjacentRegionId(
  layout: WorkbenchViewLayout,
  direction: SplitDirection
): string | null {
  if (regionIds(layout.root).length <= 1) return null
  return regionInDirection(workbenchRegionBounds(layout.root), layout.activeRegionId, direction)
}

/** 落点解析 + 转发所需的最小 store 切片。App 直接把 store 快照传进来（它是这个类型的超集）。 */
export type WorkbenchShortcutStore = Partial<Pick<NavigationState, 'config' | 'spaceZoneBindings' | 'scratchTopicSnapshots' | 'topicCategories' | 'workbenchSpaceSelection'>> & {
  retainedSpatialFocus?: { regionId: string; tabId: string; workspaceId: string; topicId?: string } | null
  mainSurface: string
  activeWorkspaceId: string | null
  layouts: Readonly<Record<string, WorkspaceLayout>>
  tabs: Readonly<Record<string, WorkbenchTab>>
  // 「下一个要你处理的 Agent」这条键要读的两样东西：整窗的 Session 投影（队列从它来），以及跳转动作。
  // 跳转必须是全局那一个 `selectSession`——它自己解析 Workspace、复用已有的那一格、挂不上时响亮报错。
  // 键盘另写一条「激活某个 Session 的 Tab」会是第二条导航路径，两条对同一个 Session 可能落在不同格。
  sessions: readonly SessionSnapshot[]
  selectSession(id: string, tabGroupId?: string): void
  activateTab(workspaceId: string, tabGroupId: string, tabId: string): void
  // Keyboard navigation supplies its visible scope; placement failures stay with the common owner.
  // 留在这个类型里而不是让 handler 直接摸真实 store，是因为本层是纯函数缝——接线测试喂进来的是 spyStore，
  // 只有类型带着它，转发才被 store.calls 观察得到；handler 里裸调 useAppStore.getState() 会绕过注入的
  // store，整个转发退化成不可观测的假绿（本仓已复发多次的形状）。
  openLauncher(target: { workspaceId: string; displayWorkspaceId?: string; zoneId?: string; tabGroupId?: string; topicId?: string; reveal: boolean }): string | undefined
  openOriginalSpaceLauncher?(workspaceId: string, tabGroupId: string): { tabId: string; regionId: string } | null
  // 保留在类型里但键盘层不再直接调它：真正的关格在组件消费 requestCloseRegion 后才发生。留着是因为接线
  // 测试要能断言「键盘路没有裸调 closeRegion」——删掉它 vitest 只转译不查类型，回退到裸调时运行期照样
  // 静默丢改动而不报错，那条守卫就抓不住了。
  closeRegion(workspaceId: string, tabId: string, regionId: string): void | Promise<void>
  // Exact close intents reach the stable App confirmation, using the same Main plan as X.
  requestCloseTab(workspaceId: string, tabGroupId: string, tabId: string, originWindow?: WorkbenchWindowDocument | null): void
  requestCloseRegion(workspaceId: string, tabId: string, regionId: string, groupId?: string, originWindow?: WorkbenchWindowDocument | null): void
  splitRegion(workspaceId: string, tabId: string, regionId: string, direction: SplitDirection): void
  // 键盘导航搬焦点时**必须**连带把 DOM caret 搬进目标格（cause 'keyboard'）——这是本层存在的头号
  // 诉求之一：只改 activeRegionId（绿环）而不搬 caret，用户按 Cmd+Alt+方向切过去接着打字，字却全进了
  // 上一格的 xterm。cause 是必填而不是靠 store 的默认值：默认是最保守的 'pointer'（不夺焦），漏传就
  // 静默退回那个缺陷本身，且 vitest 只转译不查类型看不出来——必填让「键盘那一路要夺焦」这个决定在
  // 编译期就钉死。
  focusRegion(workspaceId: string, tabId: string, regionId: string, cause: RegionFocusCause): void
  // 换位：同一张 Tab 里两格对调位置。合法性（两端点在场、不与自己换）由 swapWorkbenchRegions 自己守，
  // 键盘层只负责把「方向」解析成那个端点——且必须用与 focusRegion 同一个 adjacentRegionId，见下面 dispatch。
  swapRegions(workspaceId: string, tabId: string, regionIdA: string, regionIdB: string): void
}

function visibleShortcutLayout(store: WorkbenchShortcutStore, workspaceId: string, storedLayout: WorkspaceLayout) {
  if (store.config === undefined) return { layout: layoutForActiveTopic(storedLayout, store.tabs, activeTopicIdFromLayout(storedLayout, store.tabs), false), choice: null }
  const facts = { ...store, config: store.config, workbenchSpaceSelection: store.workbenchSpaceSelection ?? null,
    spaceZoneBindings: store.spaceZoneBindings ?? {}, scratchTopicSnapshots: store.scratchTopicSnapshots ?? {} }
  return { ...workbenchObjectLayout(facts, workspaceId), facts }
}

/**
 * 把一条命令解析成落点并转发到 store action，返回是否吃下了这个键。
 *
 * 把落点解析收进这一个纯函数，是为了让「该不该 preventDefault」以及「落点怎么从 store 投影出来」这两处
 * 决定都能被断言——它们若留在 App 的 `useEffect` 里，本仓库 `renderToStaticMarkup` 不跑 effect，断言
 * 够不着（f-2248f4yx5 的 Cmd+S 教训：删掉注册那行，判定测试全绿，只有接线测试会红）。落点沿用组件层
 * 同一条派生：投影出当前 Topic 的 layout → 活动组 → 活动 Tab → 活动 Region，序号和方向就与用户眼前所见
 * 对齐。
 *
 * 返回 `true` 表示已执行动作、调用方应 preventDefault；`false` 表示落点解析失败，原样放行。
 */
export function dispatchWorkbenchCommand(
  command: WorkbenchShortcutCommand,
  store: WorkbenchShortcutStore,
  onSelected?: (reference: WorkbenchProjectionSelection) => void,
  originWindow?: WorkbenchWindowDocument | null
): boolean {
  // 快捷键只作用于 Workbench 面；Board 等其他主面不接管这些键。
  if (store.mainSurface !== 'workbench') return false
  const workspaceId = store.activeWorkspaceId
  const storedLayout = workspaceId ? store.layouts[workspaceId] : undefined
  if (!workspaceId || !storedLayout) return false
  // 投影出与 Workbench 渲染相同的 Topic 过滤后 layout，让序号与活动组/Tab 恰好对上用户所见。
  const visible = visibleShortcutLayout(store, workspaceId, storedLayout)
  const projected = visible.layout
  if (!projected) return false
  const layout = layoutForLogicalRegionFocus(projected, store.tabs, store.retainedSpatialFocus)
  const group = layout.groups.find((candidate) => candidate.id === layout.activeGroupId)
  if (!group) return false

  if (command.kind === 'select-tab') {
    const tabId = tabIdForOrdinal(group.tabOrder, command.ordinal)
    if (!tabId) return false
    store.activateTab(workspaceId, group.id, tabId)
    const tab = store.tabs[tabId]
    if (tab) onSelected?.({ displayWorkspaceId: workspaceId, groupId: group.id, tabId, regionId: tab.layout.activeRegionId })
    return true
  }

  if (command.kind === 'step-tab') {
    // 与 select-tab 同一层：只要活动组，不需要活动 Tab 或 Region（下面那些命令才要）。落点从**投影后**的
    // tabOrder 算，与序号切 Tab 同一份序——于是「往后一张」跳到的正是用户眼里挨着的下一张，而不是被
    // Topic 过滤掉的某张。
    const tabId = tabIdForStep(group.tabOrder, group.activeTabId, command.delta)
    if (!tabId) return false
    store.activateTab(workspaceId, group.id, tabId)
    const tab = store.tabs[tabId]
    if (tab) onSelected?.({ displayWorkspaceId: workspaceId, groupId: group.id, tabId, regionId: tab.layout.activeRegionId })
    return true
  }

  if (command.kind === 'new-tab') {
    // 与 select-tab / step-tab 同一层：只要活动组，不需要活动 Tab 或 Region——新建 Tab 正是往一个可能
    // 空的组里放第一张，要求活动 Tab 在场会让「组空时按 ⌘T」什么也不做。落点传投影后的活动组 id，与
    // 序号切 Tab 同一份派生，于是新 Tab 落在用户眼前那个组，而不是 openLauncher 兜底读到的原始
    // activeGroupId（Topic 过滤前的那个，可能是别的组）。
    //
    // 恒返回 true：到这里活动组已由上面的 `if (!group) return false` 证在场，openLauncher 要么加出一张
    // Tab、要么走它自己的 reportError 响亮报错，两条都不是静默 no-op，所以这个键确实被吃下。
    if (isOriginalSourceWorkspaceProjection(workspaceId)) {
      if (!store.openOriginalSpaceLauncher) return false
      return store.openOriginalSpaceLauncher(workspaceId, group.id) !== null
    }
    const choice = visible.choice
    const zone = choice?.zoneId && visible.facts
      ? workbenchSelectionCatalog(visible.facts).zones.find(item => item.zoneId === choice.zoneId) : undefined
    const topicId = choice?.zoneId ? zone?.kind === 'home' ? choice.topicId : null : activeTopicIdFromLayout(layout, store.tabs)
    store.openLauncher({ workspaceId: zone?.workspaceId ?? workspaceId, tabGroupId: group.id,
      ...(choice?.zoneId ? { displayWorkspaceId: workspaceId, zoneId: choice.zoneId } : {}),
      ...(topicId ? { topicId } : {}), reveal: true })
    return true
  }

  const tabId = group.activeTabId
  const tab = tabId ? store.tabs[tabId] : undefined
  if (!tabId || !tab) return false
  const activeRegionId = logicalRegionId(tab, store.retainedSpatialFocus?.regionId)
  if (!activeRegionId) return false

  if (command.kind === 'close-tab') {
    // 无论单格还是分屏都关整张 Tab——这正是与 close-region 的区别：close-region 只在单格时才回退到关 Tab，
    // 分屏时它关的是活动那一格。同样走确认流意图、不裸调 store.closeTab（见 requestCloseTab 注释）：
    // 裸调会静默弃掉未保存改动、停掉在跑的 Agent，而鼠标点 X 不会那样。
    store.requestCloseTab(workspaceId, group.id, tabId, originWindow)
    return true
  }

  if (command.kind === 'close-region') {
    // 单 Region 的 Tab（launcher/session/file 默认都是单格，分屏是显式操作，所以任意时刻大多数 Tab
    // 都是单格）没有「格」可关：closeRegion 到 removeWorkbenchRegion 见只剩一格会静默不动。这正是任务
    // 头号诉求「关不掉」的常见现场——对齐 iTerm/VS Code「最后一格时 Cmd+W 关 Tab」，回退到关整张 Tab。
    // 关 Tab 必须走确认流（见 requestCloseTab 注释），不能裸调 closeRegion 或 store.closeTab。
    if (regionIds(tab.layout.root).length <= 1) {
      store.requestCloseTab(workspaceId, group.id, tabId, originWindow)
      return true
    }
    // 多格：关的是活动那一格。同样只投意图、不裸调 closeRegion——那一格若有未保存的编辑器改动，裸调会
    // 静默弃掉，而鼠标点这一格的 X 会先弹「未保存确认」。同一个「关这一格」的概念必须只有一个决定出口，
    // 于是键盘也走意图，由承载该格的组件跑与 X 相同的 dirty→确认→closeRegion。
    store.requestCloseRegion(workspaceId, tabId, activeRegionId, group.id, originWindow)
    return true
  }
  if (command.kind === 'split') {
    store.splitRegion(workspaceId, tabId, activeRegionId, command.direction)
    return true
  }
  // focus 与 swap 共用这一次邻格解析，这是刻意的：两者都在回答「这个方向上是哪一格」，各算一次就会漂移成
  // 「按方向键走到 A、按 Shift+方向键把内容换给 B」。到边（该方向没有邻格）时两者都不吃这个键，原样放行。
  const neighbourRegionId = adjacentRegionId({ ...tab.layout, activeRegionId }, command.direction)
  if (!neighbourRegionId) return false
  if (command.kind === 'swap-region') {
    // 换位后焦点仍在同一格（内容跟着 id 走，焦点指针不动），于是连按四下方向键就是把这一格一路搬过去——
    // 若这里顺手改焦点，第二下按键的出发点就变了，同一个手势的第二次会做出完全不同的事。
    store.swapRegions(workspaceId, tabId, activeRegionId, neighbourRegionId)
    return true
  }
  // 键盘导航：搬绿环 **并** 搬 DOM caret（cause 'keyboard'）。少了 cause 这一路就退回「绿环移了、
  // 键入没移」——本层要修的正是它。
  store.focusRegion(workspaceId, tabId, neighbourRegionId, 'keyboard')
  onSelected?.({ displayWorkspaceId: workspaceId, groupId: group.id, tabId, regionId: neighbourRegionId })
  return true
}

/**
 * 当前正看着的那个 Session——焦点 Region 承载的那一个，没有则 null。
 *
 * 这是「下一个要你处理的 Agent」那条键的游标。为什么取**焦点 Region** 而不是活动 Tab 的标题面：分屏时
 * 一张 Tab 同时显示两个 Session，标题面恒是左边那个，于是在右边那格上按键会从左边那个往后数——连按两下
 * 才离开这张 Tab。焦点格正是「你正看着谁」的唯一真相，与绿环、与 caret 所在的那一格同一个答案。
 *
 * 落点沿用 `dispatchWorkbenchCommand` 同一条派生（Topic 投影 → 活动组 → 活动 Tab → 活动 Region），
 * 不另算一份：各算一次就会出现「键盘认为游标在 A、界面绿环在 B」。
 *
 * Board 面（`mainSurface !== 'workbench'`）返回 null，因为那时一格 Session Region 都没挂载——
 * 这与 `visibleSessionIdsForState` 对同一件事的判定是同一条。null 让那条键落到队首，正是从 Board
 * 上按它应有的行为。
 */
export function focusedSessionId(store: WorkbenchShortcutStore): string | null {
  if (store.mainSurface !== 'workbench') return null
  const workspaceId = store.activeWorkspaceId
  const storedLayout = workspaceId ? store.layouts[workspaceId] : undefined
  if (!workspaceId || !storedLayout) return null
  const projected = visibleShortcutLayout(store, workspaceId, storedLayout).layout
  if (!projected) return null
  const layout = layoutForLogicalRegionFocus(projected, store.tabs, store.retainedSpatialFocus)
  const group = layout.groups.find((candidate) => candidate.id === layout.activeGroupId)
  const tab = group?.activeTabId ? store.tabs[group.activeTabId] : undefined
  if (!tab) return null
  const regionId = logicalRegionId(tab, store.retainedSpatialFocus?.regionId)
  if (!regionId) return null
  const surface = tab.regions[regionId]!
  return isSessionSurface(surface) ? surface.sessionId : null
}

/**
 * 「跳到下一个要你处理的 Agent」的落点解析 + 转发，返回是否吃下这个键。
 *
 * 队列与游标各有一个唯一来源：队列是 `nextAttentionSessionId`（与花名册、活动列表同一张急迫表），
 * 游标是 `focusedSessionId`（与绿环同一格）。这里只把两者接起来，然后走全局那一个 `selectSession`。
 *
 * **刻意不要求 `mainSurface === 'workbench'`**，与其余 workbench 命令相反：那些命令作用于 Workbench
 * 自身的结构（切 Tab、分屏、关格），在 Board 上无处落脚；这一条是全局导航，在 Board 上按它的意思正是
 * 「带我去那个卡住的 Agent」——`selectSession` 自己会把主面切回 Workbench。加那个前置条件会让这个键
 * 在 Board 上静默失效。
 *
 * 队列为空时返回 false，不吃这个键：没有人在等你时按下它，应当原样放行（让 Cmd+J 回到浏览器/系统
 * 默认行为），而不是假装做了什么。
 */
export function dispatchNextAttention(store: WorkbenchShortcutStore): boolean {
  const target = nextAttentionSessionId(store.sessions, focusedSessionId(store))
  if (!target) return false
  store.selectSession(target)
  return true
}

/**
 * 窗口作用域每个绑定 id 对应的处理器。App 把这份 map 原样喂给 `routeWindowShortcut`，自己不列举任何
 * id、不做任何分支——「路由一半」= 这份 map 缺 id，由测试挡住（它必须覆盖注册表里每一条 window scope
 * 绑定）。
 *
 * 每个处理器返回是否真的吃下了这个键：workbench 动作可能拒绝（序号越界、方向上没有相邻格），拒绝时返回
 * false，调用方就不 preventDefault、放行给别处。quick-switch 是纯切换，恒返回 true。
 */
export function windowShortcutHandlers(
  store: WorkbenchShortcutStore,
  actions: { workbenchCommands?: boolean; toggleQuickSwitch: () => void; openShortcuts: () => void; onWorkfaceNavigation?: (reference: WorkbenchProjectionSelection) => void; originWindow?: WorkbenchWindowDocument | null }
): Record<string, () => boolean> {
  const handlers: Record<string, () => boolean> = {
    'quick-switch.toggle': () => {
      actions.toggleQuickSwitch()
      return true
    },
    'help.shortcuts': () => {
      actions.openShortcuts()
      return true
    },
    'attention.next': () => dispatchNextAttention(store)
  }
  // 把每条能翻译成 workbench 命令的 window 绑定接成一个 handler：翻译成命令 → 解析落点 → 转发。id 集合
  // 从注册表推导（不手抄），新增一条 workbench.* 绑定就自动接上，不会出现「注册了却没人处理」的漏。
  if (actions.workbenchCommands === false) return handlers
  for (const id of workbenchWindowBindingIds()) {
    handlers[id] = () => {
      const command = commandForWorkbenchId(id)
      return command ? dispatchWorkbenchCommand(command, store, actions.onWorkfaceNavigation, actions.originWindow) : false
    }
  }
  return handlers
}

/**
 * 注册表里所有能翻译成 workbench 命令的 window 绑定 id——SSOT 是 `SHORTCUT_BINDINGS`，这里只做
 * 「scope==='window' 且 commandForWorkbenchId 认得」的过滤，不另存一份清单。
 */
export function workbenchWindowBindingIds(): string[] {
  return SHORTCUT_BINDINGS
    .filter((binding) => binding.scope === 'window' && commandForWorkbenchId(binding.id) !== null)
    .map((binding) => binding.id)
}
