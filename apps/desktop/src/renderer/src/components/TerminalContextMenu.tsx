import * as ContextMenu from '@radix-ui/react-context-menu'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { ReactNode, PointerEvent, MouseEvent as ReactMouseEvent } from 'react'
import { Fragment, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { isImeOwnedKeyboardEvent } from '@agentmux/client-ui/ime-keyboard-event'
import { opensContextMenuFromKeyboard } from '../lib/context-menu-key'
import { useRegionMenuObservation, type RegionContextSource } from './RegionContextMenu'
import { TerminalMenuTools, type TerminalMenuToolProps } from './TerminalMenuTools'
import { terminalOutputCopyLabels } from '../lib/terminal-buffer-copy'
import { terminalMenuChords } from '../lib/terminal-menu-chords'
import { isMacPlatform } from '../lib/host-platform'
import type { TerminalFileMenuAction } from '../lib/terminal-file-action'
import type { TerminalIdentityMenuAction } from '../lib/terminal-identity-menu'
import {
  terminalSelectionSuppressionHint,
  type MouseTrackingMode
} from '../lib/terminal-selection-mode'
import { DocumentOverlayPortal } from './WindowOverlayHost'

const ThemeActionCopyIcon = semanticIconComponent('action.copy')
const ThemeObjectDocumentIcon = semanticIconComponent('object.document')
const ThemeActionPasteIcon = semanticIconComponent('action.paste')
const ThemeActionSelectTextIcon = semanticIconComponent('action.select-text')
const ThemeActionSearchIcon = semanticIconComponent('action.search')
const ThemeActionCurrentIcon = semanticIconComponent('action.current')
const ThemeActionEraseIcon = semanticIconComponent('action.erase')

type Point = { clientX: number; clientY: number }
export type TerminalMenuContextSource = {
  /** Exact Session/Host/Run facts; this is not a presentation label. */
  identity: string
  instance(): object | null
  captureSelection(): string
  read(point: Point | null): Pick<TerminalMenuToolProps, 'mouseTrackingMode' | 'pathActions'>
}
type Gesture = {
  point: Point | null; selection: string | undefined
  press: { pointerId: number; dispose(): void } | null
  identity: string; instance: object | null; sample: ReturnType<TerminalMenuContextSource['read']> | null
  origin: HTMLElement | null
}

// Browser contextmenu/auxclick events may be MouseEvents without a pointerId.
// In that case only the active press on this terminal can supply the snapshot.
function ownsPress(invocation: Gesture | null, event: MouseEvent) {
  return invocation?.press && (!('pointerId' in event) || event.pointerId === invocation.press.pointerId)
}

function consumePress(invocation: Gesture, source: TerminalMenuContextSource) {
  invocation.press?.dispose()
  invocation.press = null
  invocation.selection ??= source.captureSelection()
}

function TerminalHistoryBoundaryNote({ historyBoundary, observeHistoryBoundary }: {
  historyBoundary: string | null
  observeHistoryBoundary(): () => void
}) {
  // Radix mounts this note's observer with the standalone menu content.
  useLayoutEffect(observeHistoryBoundary, [observeHistoryBoundary])
  return historyBoundary ? <div className="tab-context-menu__hint" role="note">{historyBoundary}</div> : null
}

export function TerminalContextMenu({
  children,
  identityActions,
  historyBoundary,
  observeHistoryBoundary,
  mouseTrackingMode,
  pathActions,
  contextSource,
  onClear,
  onCopy,
  onCopyScrollback,
  onCopyViewport,
  onPaste,
  onSearch,
  onSelectAll,
  onScrollToBottom
}: {
  children: ReactNode
  /** Contextual buffer information; it never becomes a persistent Terminal banner. */
  historyBoundary: string | null
  observeHistoryBoundary(): () => void
  /**
   * 这一格 Agent 的身份动作（发消息 / 复制 Session 地址），由 `terminalIdentityMenuActions` 算出。
   *
   * **必填且不给默认值**，理由与下面的 `mouseTrackingMode` 完全一样：可选在这里买到的只是 tsc 的
   * 沉默——删掉 JSX 上那行属性、或写成 `{undefined && …}`，整条能力静默消失而编译照过
   * （记忆 optional-prop-only-buys-silence）。
   *
   * 组件不判「这一格是不是 Agent」：那个判定在 lib 里（非 Agent 返回空数组），这里只渲染结果。
   * 两处各判一次就是同一个决定做了两遍，而漂移的那天不会有断言变红。
   */
  identityActions: TerminalIdentityMenuAction[]
  /** Actions for the file path under the context-menu pointer, if one was hit. */
  pathActions: TerminalFileMenuAction[]
  contextSource: TerminalMenuContextSource
  // xterm 此刻的鼠标上报模式（`terminal.modes.mouseTrackingMode`）。**这是复制三合一失效的根因入口**：
  // TUI 一开鼠标上报，xterm 就停用选区服务，平白左拖不再建选区，于是 getSelection() 恒空、右键
  // Copy 变灰、Ctrl/Cmd+C 全部落空（机制见 lib/terminal-selection-mode.ts）。菜单把这个模式喂给那个
  // 纯模块，拿回「要不要提示、提示什么」——决定权整个在 lib，这里只渲染结果。
  //
  // **必填，不给默认值**：它曾经是可选的（接线还没落地时的临时形状），而可选在这里买到的只是 tsc
  // 的沉默——全仓只有 TerminalView.tsx 一个调用点，删掉那行 JSX 属性、或写成 `{undefined && …}`，
  // 整条能力就静默消失且编译照过（记忆 optional-prop-only-buys-silence）。改成必填之后，删属性是
  // 编译错误；至于「传进来的是不是那次真读取」，类型系统答不了，由
  // test/terminal-mouse-tracking-sampling.test.ts 按 AST 判取值身份（把实参换成常量 'none' 会红）。
  //
  // 分工提醒：模式 → 提示文案的映射在 lib 里被逐模式变异测试钉死；组件这侧只负责「把这个 prop 喂给
  // terminalSelectionSuppressionHint 并渲染其结果」，由 terminal-context-menu-selection-hint 守。
  mouseTrackingMode: MouseTrackingMode
  onClear: () => void
  onCopy: (text: string) => void
  /** 复制可视区那一屏。**不经过选区**，故鼠标上报开着时照常可用（见下方菜单项注释）。 */
  onCopyViewport: () => void
  /** 复制整个回滚缓冲。同上，不经过选区。 */
  onCopyScrollback: () => void
  onPaste: () => void
  onSearch: () => void
  onSelectAll: () => void
  onScrollToBottom: () => void
}) {
  const { setContextSource, refreshContextSource, clearContextSource, contextSource: openSource } = useRegionMenuObservation()
  const element = useRef<HTMLDivElement>(null), keyboardRequest = useRef(false)
  const gesture = useRef<Gesture | null>(null)
  const [standaloneOpen, setStandaloneOpen] = useState(false)
  const currentProps = useMemo(() => ({ historyBoundary, mouseTrackingMode, pathActions,
    onClear, onCopy, onCopyScrollback, onCopyViewport, onPaste, onSearch, onSelectAll, onScrollToBottom }),
  [historyBoundary, mouseTrackingMode, pathActions, onClear, onCopy, onCopyScrollback,
    onCopyViewport, onPaste, onSearch, onSelectAll, onScrollToBottom])
  const latest = useRef({ contextSource, currentProps, identityActions })
  latest.current = { contextSource, currentProps, identityActions }
  // The original menu owns the snapshot. Focus can clear xterm before the item is selected.
  function copy(invocation: Gesture | null) {
    const { contextSource, currentProps } = latest.current
    if (invocation?.selection && invocation === gesture.current && invocation.identity === contextSource.identity
      && invocation.instance === contextSource.instance()) currentProps.onCopy(invocation.selection)
  }
  const source = useMemo<RegionContextSource>(() => ({ read() {
    const current = latest.current, invocation = gesture.current!
    if (!invocation.sample) {
      consumePress(invocation, current.contextSource)
      invocation.sample = current.contextSource.read(invocation.point)
      const active = element.current?.ownerDocument.activeElement
      invocation.origin = active && element.current?.contains(active) ? active as HTMLElement : null
    }
    return {
      tools: <TerminalMenuTools {...current.currentProps} {...invocation.sample}
        hasSelection={Boolean(invocation.selection)} onCopy={() => copy(invocation)} />,
      agentLink: current.identityActions.find(action => action.key === 'copy-session') ?? null,
      onCloseAutoFocus(event) {
        // Refusing our own return must also suppress FocusScope's unconditional default.
        event.preventDefault()
        const target = invocation.origin, document = target?.ownerDocument, active = document?.activeElement
        const closing = event.target as HTMLElement | null
        if (latest.current.contextSource.identity !== invocation.identity || latest.current.contextSource.instance() !== invocation.instance) return
        if (!target?.isConnected || target.closest('[hidden], [inert], [aria-hidden="true"]') || target.matches(':disabled, [aria-disabled="true"]')) return
        if (active !== document?.body && active !== target && !closing?.contains(active ?? null)) return
        target.focus({ preventScroll: true })
      }
    }
  } }), [])
  useLayoutEffect(() => discardGesture, [clearContextSource, source, contextSource.identity])
  useLayoutEffect(() => {
    if (openSource !== source) return
    const invocation = gesture.current, release = observeHistoryBoundary()
    return () => {
      if (invocation) invocation.selection = undefined
      if (gesture.current === invocation) gesture.current = null
      release()
    }
  }, [openSource, source, observeHistoryBoundary])
  useLayoutEffect(() => {
    if (openSource !== source) return
    const invocation = gesture.current
    if (!invocation || invocation.identity !== contextSource.identity || invocation.instance !== contextSource.instance()
      // Radix hides the invoking surface from assistive technology while this modal menu owns focus.
      || element.current?.closest('[hidden], [inert]')) {
      clearContextSource?.(source)
      return
    }
    refreshContextSource?.(source)
  }, [openSource, source, currentProps, identityActions, contextSource, clearContextSource, refreshContextSource])
  function discardGesture() {
    gesture.current?.press?.dispose()
    gesture.current = null
    clearContextSource?.(source)
  }
  function cancelPendingPointer(event: ReactMouseEvent) {
    if (ownsPress(gesture.current, event.nativeEvent)) discardGesture()
  }
  function isMenuButton(event: ReactMouseEvent) {
    return event.button === 2 || (isMac && event.button === 0 && event.ctrlKey)
  }
  function register(event: ReactMouseEvent, pointerId?: number) {
    const previous = gesture.current
    const instance = contextSource.instance(), identity = contextSource.identity
    const samePointer = pointerId === undefined && isMenuButton(event) && previous && ownsPress(previous, event.nativeEvent)
      && previous.identity === identity && previous.instance === instance
    previous?.press?.dispose()
    const invocation: Gesture = {
      point: keyboardRequest.current ? null : { clientX: event.clientX, clientY: event.clientY },
      selection: samePointer ? previous.selection : undefined, press: null, identity, instance, sample: null, origin: null
    }
    if (pointerId !== undefined) {
      // Either mouse gesture can release before contextmenu. Touch waits for an actual long press.
      if (isMenuButton(event)) invocation.selection = contextSource.captureSelection()
      const owner = event.currentTarget.ownerDocument.defaultView
      owner?.addEventListener('blur', discardGesture)
      owner?.addEventListener('pointerdown', discardGesture, true)
      invocation.press = { pointerId, dispose() {
        owner?.removeEventListener('blur', discardGesture)
        owner?.removeEventListener('pointerdown', discardGesture, true)
      } }
    } else invocation.selection ??= contextSource.captureSelection()
    gesture.current = invocation
    setContextSource?.(source)
  }
  const isMac = isMacPlatform()
  // 键位不在这里算：三个走注册表、paste 走原生 Edit→Paste 的和弦，理由与来源都在 lib 那一层。
  const chords = terminalMenuChords(isMac)
  // 选区被压制时该说的那句逃生提示（mac: ⌥Option 拖；别处: Shift 拖），否则 null（菜单照常）。
  // **不给 `?? 'none'` 兜底**：prop 必填之后那个兜底是死代码，而它一旦留着，将来若有人把接线改成
  // 传 undefined，提示会静默消失且这里看起来一切正常。整个判定在 lib，这里不重写位掩码或平台判断。
  const selectionHint = terminalSelectionSuppressionHint(mouseTrackingMode)
  const triggers = {
    onPointerDownCapture(event: PointerEvent) {
      if (isMenuButton(event) || event.pointerType !== 'mouse') register(event, event.pointerId)
    },
    onPointerCancel: cancelPendingPointer,
    onPointerLeave: cancelPendingPointer,
    onAuxClick: cancelPendingPointer,
    onClick: cancelPendingPointer,
    onPointerUp(event: PointerEvent) {
      if (event.pointerType !== 'mouse') cancelPendingPointer(event)
    },
    onPointerMove(event: PointerEvent) {
      if (event.pointerType !== 'mouse' || !event.buttons) cancelPendingPointer(event)
    },
    onContextMenuCapture: register,
    onContextMenu(event: ReactMouseEvent) {
      if (event.defaultPrevented) discardGesture()
    }
  }
  // A Region supplies one stable Root/Anchor, even while its Header registers or moves.
  if (setContextSource) return <div ref={element} className="terminal-context-source" {...triggers}
    onKeyDownCapture={event => {
      if (!event.currentTarget.contains(event.target as Node) || isImeOwnedKeyboardEvent(event.nativeEvent)
        || !opensContextMenuFromKeyboard(event)) return
      event.preventDefault()
      event.stopPropagation()
      keyboardRequest.current = true
      const bounds = event.currentTarget.firstElementChild?.getBoundingClientRect()
      try { (event.target as HTMLElement).dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true, cancelable: true, clientX: bounds?.left ?? 0, clientY: bounds?.top ?? 0
      })) } finally { keyboardRequest.current = false }
    }}>{children}</div>
  const standalone = standaloneOpen ? gesture.current : null
  const hasSelection = standalone?.identity === contextSource.identity && standalone.instance === contextSource.instance()
    && Boolean(standalone.selection)
  return (
    <ContextMenu.Root open={standaloneOpen} onOpenChange={open => {
      if (open && gesture.current) consumePress(gesture.current, contextSource)
      else discardGesture()
      setStandaloneOpen(open)
    }}>
      <ContextMenu.Trigger asChild {...triggers}>{children}</ContextMenu.Trigger>
      <DocumentOverlayPortal component={ContextMenu.Portal}>
        <ContextMenu.Content
          className="tab-context-menu terminal-context-menu"
          collisionPadding={8}
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          <ContextMenu.Item className="tab-context-menu__item" disabled={!hasSelection} onSelect={() => copy(standalone)}>
            <ThemeActionCopyIcon size={14} /><span>Copy</span><kbd>{chords.copy}</kbd>
          </ContextMenu.Item>
          {/* Copy 变灰不是没缘由的：TUI 占用了鼠标，xterm 停用了选区服务，所以平白拖动选不中东西。
              紧贴 Copy 之下说清「为什么 + 怎么办」，把用户从这个静默死胡同里领出来。ContextMenu.Label
              不可聚焦、不响应点击，纯粹是说明文字。selectionHint 为 null（未压制）时整行不挂。 */}
          {selectionHint ? (
            <ContextMenu.Label className="tab-context-menu__hint" role="note">
              {selectionHint}
            </ContextMenu.Label>
          ) : null}
          {/* 两条**不经过选区**的复制路。它们读 `terminal.buffer.active`（xterm 的公开数据 API），
              与 SelectionService 无关，所以鼠标上报开着、上面那条 Copy 变灰时，这两条照常工作——
              这才是 #638 的出路：不是把选区修回来，是给一条根本不需要选区的路。
              永不 disabled：它们的可用性不取决于有没有选区。紧跟提示之后，因为用户正是在读那句
              「为什么 Copy 是灰的」时需要看见替代动作。 */}
          <ContextMenu.Item className="tab-context-menu__item" onSelect={onCopyViewport}>
            <ThemeActionCopyIcon size={14} /><span>{terminalOutputCopyLabels.visible}</span>
          </ContextMenu.Item>
          <ContextMenu.Item className="tab-context-menu__item" onSelect={onCopyScrollback}>
            <ThemeObjectDocumentIcon size={14} /><span>{terminalOutputCopyLabels.all}</span>
          </ContextMenu.Item>
          <TerminalHistoryBoundaryNote historyBoundary={historyBoundary} observeHistoryBoundary={observeHistoryBoundary} />
          <ContextMenu.Item className="tab-context-menu__item" onSelect={onPaste}>
            <ThemeActionPasteIcon size={14} /><span>Paste</span><kbd>{chords.paste}</kbd>
          </ContextMenu.Item>
          <ContextMenu.Item className="tab-context-menu__item" onSelect={onSelectAll}>
            <ThemeActionSelectTextIcon size={14} /><span>Select all</span>
          </ContextMenu.Item>
          {/* 身份那一簇：**回答的不是同一个问题**。上面五项答「画面上有什么」（选区/可视区/回滚/粘贴/全选），
              这一簇答「这是谁」——所以隔一条分隔线，不混进复制文本那一簇，否则用户会以为它复制的是
              终端内容。
              非 Agent 的那一格 `identityActions` 是空数组，此时**连分隔线一起不挂**：一条分隔线下面
              什么都没有，读起来像有项没渲染出来。 */}
          {identityActions.length > 0 ? (
            <Fragment>
              <ContextMenu.Separator className="tab-context-menu__separator" />
              {identityActions.map((action) => (
                <ContextMenu.Item
                  className="tab-context-menu__item"
                  key={action.key}
                  onSelect={() => void action.onSelect()}
                >
                  <action.icon size={14} /><span>{action.label}</span>
                </ContextMenu.Item>
              ))}
            </Fragment>
          ) : null}
          {pathActions.length > 0 ? (
            <Fragment>
              <ContextMenu.Separator className="tab-context-menu__separator" />
              {pathActions.map((action) => (
                <ContextMenu.Item
                  key={action.key}
                  className="tab-context-menu__item"
                  title={action.title}
                  onSelect={action.onSelect}
                >
                  <action.icon size={14} /><span>{action.label}</span>
                </ContextMenu.Item>
              ))}
            </Fragment>
          ) : null}
          <ContextMenu.Separator className="tab-context-menu__separator" />
          <ContextMenu.Item className="tab-context-menu__item" onSelect={onSearch}>
            <ThemeActionSearchIcon size={14} /><span>Find</span><kbd>{chords.search}</kbd>
          </ContextMenu.Item>
          <ContextMenu.Item className="tab-context-menu__item" onSelect={onScrollToBottom}>
            <ThemeActionCurrentIcon size={14} /><span>Scroll to bottom</span>
          </ContextMenu.Item>
          <ContextMenu.Item className="tab-context-menu__item" onSelect={onClear}>
            <ThemeActionEraseIcon size={14} /><span>Clear terminal</span><kbd>{chords.clear}</kbd>
          </ContextMenu.Item>
        </ContextMenu.Content>
      </DocumentOverlayPortal>
    </ContextMenu.Root>
  )
}
