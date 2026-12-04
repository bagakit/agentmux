import * as ContextMenu from '@radix-ui/react-context-menu'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useLayoutEffect, useRef, type ReactNode, type Ref, type RefObject } from 'react'
import { opensContextMenuFromKeyboard } from '../lib/context-menu-key'
import type { AgentMuxArrangeMode } from '@agentmux/core/control'
import {
  WORKBENCH_TAB_SPLIT_ACTIONS,
  workbenchRegionLayoutMenuEntries,
  moveSessionViewMenu
} from '../lib/workbench-tab-actions'
import type { SplitDirection } from '@agentmux/layout'
import { formatSessionAddress, formatTabAddress } from '../lib/agent-address'
import { applyCopyPathStyle } from '../lib/copy-path-display'
import { WorkbenchLayoutMenuRows } from './WorkbenchLayoutMenuRows'
import { DocumentOverlayPortal } from './WindowOverlayHost'

const ThemeNavigationSubmenuIcon = semanticIconComponent('navigation.submenu')
const ThemeActionCopyIcon = semanticIconComponent('action.copy')
const ThemeActionCopyAddressIcon = semanticIconComponent('action.copy-address')
const ThemeActionCopyRelativePathIcon = semanticIconComponent('action.copy-relative-path')
const ThemeActionRevealFileIcon = semanticIconComponent('action.reveal-file')
const ThemeActionOpenExternalIcon = semanticIconComponent('action.open-external')
const ThemeActionEditIcon = semanticIconComponent('action.edit')
const ThemeObjectFolderLinkIcon = semanticIconComponent('object.folder-link')
const ThemeStatusSelectedIcon = semanticIconComponent('status.selected')
const ThemeLayoutColumns2Icon = semanticIconComponent('layout.columns-2')
const ThemeLayoutGridIcon = semanticIconComponent('layout.grid')
const ThemeActionCloseIcon = semanticIconComponent('action.close')
const ThemeActionClearListIcon = semanticIconComponent('action.clear-list')
const ThemeLayoutCloseRightIcon = semanticIconComponent('layout.close-right')
const ThemeLayoutCloseLeftIcon = semanticIconComponent('layout.close-left')


type WorkbenchTabActionId =
  | 'copy-tab-address'
  | 'copy-session-address'
  | 'copy-path'
  | 'copy-relative-path'
  | 'reveal'

type WorkbenchTabCopyAction = {
  id: WorkbenchTabActionId
  label: string
  icon: typeof ThemeActionCopyIcon
  onSelect(): Promise<void>
}

export type WorkbenchTabMenuEntry = { kind: 'action'; action: WorkbenchTabCopyAction }

/** Only a Tab containing one unique Agent can expose an unambiguous Agent link. */
export type WorkbenchTabCopyModel = {
  tabAddress: WorkbenchTabCopyAction
  sessionAddress?: WorkbenchTabCopyAction
  copyPath?: WorkbenchTabCopyAction
  copyRelativePath?: WorkbenchTabCopyAction
  reveal?: WorkbenchTabCopyAction
  entries: readonly WorkbenchTabMenuEntry[]
}

export type WorkbenchTabFileActions = {
  path: string
  absolutePath(): string | null
  revealLabel: string
  onReveal?(): Promise<void>
  home: string
  copyPathsAsAbsolute: boolean | undefined
}

export function createWorkbenchTabCopyModel({
  tabId,
  agentSessionId,
  file,
  writeClipboardText
}: {
  tabId: string
  agentSessionId: string | null
  file?: WorkbenchTabFileActions
  writeClipboardText(text: string): Promise<void>
}): WorkbenchTabCopyModel {
  const copy = async (text: string, label: string): Promise<void> => {
    try {
      await writeClipboardText(text)
    } catch (error) {
      console.warn(`[tab] failed to ${label.toLowerCase()}`, error)
    }
  }
  const actions: Omit<WorkbenchTabCopyModel, 'entries'> = {
    tabAddress: {
      id: 'copy-tab-address',
      label: 'Copy Tab Link',
      icon: ThemeActionCopyAddressIcon,
      onSelect: async () => copy(formatTabAddress(tabId), 'Copy Tab Link')
    },
    ...(agentSessionId
      ? {
          sessionAddress: {
            id: 'copy-session-address' as const,
            label: 'Copy Agent Link',
            icon: ThemeActionCopyAddressIcon,
            onSelect: async () => copy(formatSessionAddress(agentSessionId), 'Copy Agent Link')
          }
        }
      : {}),
    ...(file
      ? {
          copyPath: {
            id: 'copy-path' as const,
            label: 'Copy Path',
            icon: ThemeActionCopyIcon,
            onSelect: async () => {
              const path = file.absolutePath()
              if (path !== null) await copy(applyCopyPathStyle(path, { home: file.home, copyPathsAsAbsolute: file.copyPathsAsAbsolute }), 'Copy Path')
            }
          },
          copyRelativePath: {
            id: 'copy-relative-path' as const,
            label: 'Copy Relative Path',
            icon: ThemeActionCopyRelativePathIcon,
            onSelect: async () =>
              copy(file.path, 'Copy Relative Path')
          },
          ...(file.onReveal ? { reveal: {
            // 这一项的文案跟平台走，由组件从 `lib/host-platform` 取好传进来（本模块不认平台）。
            // 它是 label 唯一一处非字面量的地方——`id` 承担稳定键的职责，所以这里不需要兜底值，
            // 也就没有「忘了传就掉回一个恰好合法的中性值」这条静默降级路。
            id: 'reveal' as const,
            label: file.revealLabel,
            icon: ThemeActionRevealFileIcon,
            onSelect: file.onReveal
          } } : {})
        }
      : {})
  }
  return { ...actions, entries: workbenchTabMenuEntries(actions) }
}

function workbenchTabMenuEntries(
  model: Omit<WorkbenchTabCopyModel, 'entries'>
): readonly WorkbenchTabMenuEntry[] {
  const ordered: (WorkbenchTabCopyAction | undefined)[] = [
    model.sessionAddress,
    model.tabAddress,
    model.copyPath,
    model.copyRelativePath,
    model.reveal
  ]
  return ordered.flatMap((action) => (action ? [{ kind: 'action' as const, action }] : []))
}

type TabMenuProps = {
  children: ReactNode
  canCloseOthers: boolean
  canCloseLeft: boolean
  canCloseRight: boolean
  canMoveToNewGroup: boolean
  tabId: string
  copyableAgentSessionId: string | null
  // 文件 Tab 才传；非文件 Tab 缺席，路径复制与「显示」整组不出现。
  fileActions?: WorkbenchTabFileActions
  writeClipboardText(text: string): Promise<void>
  // One explicit scope: the original Tab, or its same-name single Agent together with the Tab.
  onOpenWindow?(): void
  onRenameTab(): void
  renameLabel?: 'Rename tab' | 'Rename tab and agent'
  onClose(): void
  onCloseOthers(): void
  onCloseLeft(): void
  onCloseRight(): void
  onMoveToNewGroup(direction: SplitDirection): void
  regionCount: number
  onArrange(mode: AgentMuxArrangeMode): void
  // 目的地来自纯模型。承载不了 Session 的 View、或没有别的 workspace 时为空——
  // 搬过去是 no-op，故以缺席表达而非禁用的假按钮。
  sessionMove?: Parameters<typeof moveSessionViewMenu>[0]
  displayTargets: readonly { displayWorkspaceId: string; groupId: string; label: string; linked: boolean }[]
  bindingPending: boolean
  hidden?: boolean
  open: boolean
  onOpenChange(open: boolean): void
  onDisplayBindingChange(displayWorkspaceId: string, groupId: string, linked: boolean): void
}

type KeyboardOpening = { node: HTMLElement }

export function WorkbenchTabContextMenu(props: TabMenuProps) {
  const keyboardTrigger = useRef<KeyboardOpening | null>(null)
  useLayoutEffect(() => {
    if (props.hidden) keyboardTrigger.current = null
  }, [props.hidden])
  return (
    <ContextMenu.Root open={props.open} onOpenChange={props.onOpenChange}>
      <ContextMenu.Trigger asChild disabled={props.hidden === true} onKeyDown={event => {
        if (event.target !== event.currentTarget || !opensContextMenuFromKeyboard(event)) return
        event.preventDefault()
        const node = event.currentTarget
        keyboardTrigger.current = { node }
        const rect = node.getBoundingClientRect()
        node.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true,
          button: 2, clientX: rect.left, clientY: rect.bottom }))
      }}>{props.children}</ContextMenu.Trigger>
      <DocumentOverlayPortal component={ContextMenu.Portal}>
        <TabMenuContent menu={props} keyboardTrigger={keyboardTrigger} />
      </DocumentOverlayPortal>
    </ContextMenu.Root>
  )
}

// Radix mounts the portal child only for this menu's lifetime. Pass its
// presence ref through to the original content, including during dismissal.
function TabMenuContent({ menu, ref, keyboardTrigger }: {
  menu: TabMenuProps; ref?: Ref<HTMLDivElement>; keyboardTrigger: RefObject<KeyboardOpening | null>
}) {
  // Radix defers close autofocus. A new menu can already own the same Tab.
  const opening = useRef<KeyboardOpening | null>(null)
  useLayoutEffect(() => { opening.current = keyboardTrigger.current }, [keyboardTrigger])
  const {
    canCloseOthers,
    canCloseLeft,
    canCloseRight,
    canMoveToNewGroup,
    tabId,
    copyableAgentSessionId,
    fileActions,
    writeClipboardText,
    onRenameTab,
    onOpenWindow,
    renameLabel = 'Rename tab',
    onClose,
    onCloseOthers,
    onCloseLeft,
    onCloseRight,
    onMoveToNewGroup,
    regionCount,
    onArrange,
    sessionMove,
    displayTargets,
    bindingPending,
    onDisplayBindingChange
  } = menu
  const moveSessionView = sessionMove && moveSessionViewMenu(sessionMove)
  const copyModel = createWorkbenchTabCopyModel({
    tabId,
    agentSessionId: copyableAgentSessionId,
    ...(fileActions ? { file: fileActions } : {}),
    writeClipboardText
  })
  const layoutEntries = workbenchRegionLayoutMenuEntries({ regionCount, arrange: onArrange })
  return (
    <ContextMenu.Content
      ref={ref}
      className="tab-context-menu"
      collisionPadding={8}
      onCloseAutoFocus={event => {
        event.preventDefault()
        if (opening.current !== keyboardTrigger.current) return
        const node = keyboardTrigger.current?.node
        keyboardTrigger.current = null
        // Never pull focus back from the rename editor or a newly selected workface.
        if (node?.isConnected && node.ownerDocument.activeElement === node.ownerDocument.body) {
          node.focus({ preventScroll: true })
        }
      }}
    >
      {onOpenWindow ? <ContextMenu.Item className="tab-context-menu__item" onSelect={onOpenWindow}><ThemeActionOpenExternalIcon size={14} /><span>Open original Tab in window</span></ContextMenu.Item> : null}
      <ContextMenu.Item className="tab-context-menu__item" onSelect={onRenameTab}>
        <ThemeActionEditIcon size={14} />
        <span>{renameLabel}</span>
      </ContextMenu.Item>
      <ContextMenu.Separator className="tab-context-menu__separator" />
      {copyModel.entries.map((entry) => {
        const Icon = entry.action.icon
        return (
          <ContextMenu.Item
            key={entry.action.id}
            className="tab-context-menu__item"
            onSelect={entry.action.onSelect}
          >
            <Icon size={14} />
            <span>{entry.action.label}</span>
          </ContextMenu.Item>
        )
      })}
      <ContextMenu.Separator className="tab-context-menu__separator" />
      <ContextMenu.Sub>
        <ContextMenu.SubTrigger className="tab-context-menu__item" disabled={displayTargets.length === 0}>
          <ThemeObjectFolderLinkIcon size={14} />
          <span>Link to Workspace / Group</span>
          <span className="tab-context-menu__chevron"><ThemeNavigationSubmenuIcon size={12} /></span>
        </ContextMenu.SubTrigger>
        <DocumentOverlayPortal component={ContextMenu.Portal}>
          <ContextMenu.SubContent className="tab-context-menu" collisionPadding={8} sideOffset={4}>
            {displayTargets.map((target) => (
              <ContextMenu.CheckboxItem
                key={JSON.stringify([target.displayWorkspaceId, target.groupId])}
                className="tab-context-menu__item"
                title={`${target.displayWorkspaceId} / ${target.groupId}`}
                checked={target.linked}
                disabled={bindingPending}
                onSelect={(event) => event.preventDefault()}
                onCheckedChange={(linked) => onDisplayBindingChange(target.displayWorkspaceId, target.groupId, linked === true)}
              >
                <span style={{ width: 14 }}><ContextMenu.ItemIndicator><ThemeStatusSelectedIcon size={14} /></ContextMenu.ItemIndicator></span>
                <span>{target.label}</span>
              </ContextMenu.CheckboxItem>
            ))}
          </ContextMenu.SubContent>
        </DocumentOverlayPortal>
      </ContextMenu.Sub>
      <ContextMenu.Sub>
        <ContextMenu.SubTrigger className="tab-context-menu__item" disabled={!canMoveToNewGroup}>
          <ThemeLayoutColumns2Icon size={14} />
          <span>Move Tab to New Group</span>
          <span className="tab-context-menu__chevron"><ThemeNavigationSubmenuIcon size={12} /></span>
        </ContextMenu.SubTrigger>
        <DocumentOverlayPortal component={ContextMenu.Portal}>
          <ContextMenu.SubContent className="tab-context-menu" collisionPadding={8} sideOffset={4}>
            <WorkbenchLayoutMenuRows splitLabel="Move tab" entries={WORKBENCH_TAB_SPLIT_ACTIONS.map(action => ({
              ...action, kind: 'split' as const,
              label: `Move Tab to New Group ${action.direction[0]!.toUpperCase() + action.direction.slice(1)}`,
              onSelect: () => onMoveToNewGroup(action.direction)
            }))} Item={ContextMenu.Item} />
          </ContextMenu.SubContent>
        </DocumentOverlayPortal>
      </ContextMenu.Sub>
      {/*
        重排这张 Tab 的分格。清单来自 `workbenchRegionLayoutMenuEntries`——与 Tab 条上的 Split
        下拉、一格的右键菜单是同一份（那份注释说明了为什么必须只有一份）。此前这里自己 map 了一遍
        预设、自己调图标、自己判在不在场，于是给这一节加一档（#486 的均分／当前格优先）时这个容器
        会静默保留旧清单。

        整节以缺席表达「没得排」：预设只增不减，一张已经 5 分屏的 Tab 摆不成 2×2；而均分与
        「当前格优先」在单格 Tab 里都是 no-op。两者都为空时连子菜单触发器都不出现——不画一个
        点开只有空清单的入口。判据只有一个 `length > 0`，不存在一个容器认为有、另一个认为没有。
      */}
      {layoutEntries.length > 0 ? (
        <ContextMenu.Sub>
          <ContextMenu.SubTrigger className="tab-context-menu__item">
            <ThemeLayoutGridIcon size={14} />
            <span>Rearrange Splits</span>
            <span className="tab-context-menu__chevron"><ThemeNavigationSubmenuIcon size={12} /></span>
          </ContextMenu.SubTrigger>
          <DocumentOverlayPortal component={ContextMenu.Portal}>
            <ContextMenu.SubContent className="tab-context-menu" collisionPadding={8} sideOffset={4}>
              <WorkbenchLayoutMenuRows entries={layoutEntries} Item={ContextMenu.Item} />
            </ContextMenu.SubContent>
          </DocumentOverlayPortal>
        </ContextMenu.Sub>
      ) : null}
      {moveSessionView && moveSessionView.targets.length > 0 ? (
        <ContextMenu.Sub>
          <ContextMenu.SubTrigger className="tab-context-menu__item">
            <ThemeObjectFolderLinkIcon size={14} />
            <span>Move to Workspace</span>
            <span className="tab-context-menu__chevron"><ThemeNavigationSubmenuIcon size={12} /></span>
          </ContextMenu.SubTrigger>
          <DocumentOverlayPortal component={ContextMenu.Portal}>
            <ContextMenu.SubContent className="tab-context-menu" collisionPadding={8} sideOffset={4}>
              {moveSessionView.targets.map((target) => (
                <ContextMenu.Item
                  key={target.workspaceId}
                  className="tab-context-menu__item"
                  onSelect={() => moveSessionView.onSelect(target.workspaceId)}
                >
                  <ThemeObjectFolderLinkIcon size={14} />
                  <span>{target.name}</span>
                </ContextMenu.Item>
              ))}
            </ContextMenu.SubContent>
          </DocumentOverlayPortal>
        </ContextMenu.Sub>
      ) : null}
      <ContextMenu.Separator className="tab-context-menu__separator" />
      <ContextMenu.Item className="tab-context-menu__item" onSelect={onClose}>
        <ThemeActionCloseIcon size={14} />
        <span>Close</span>
      </ContextMenu.Item>
      <ContextMenu.Item className="tab-context-menu__item" disabled={!canCloseOthers} onSelect={onCloseOthers}>
        <ThemeActionClearListIcon size={14} />
        <span>Close Others</span>
      </ContextMenu.Item>
      <ContextMenu.Item className="tab-context-menu__item" disabled={!canCloseRight} onSelect={onCloseRight}>
        <ThemeLayoutCloseRightIcon size={14} />
        <span>Close Tabs to the Right</span>
      </ContextMenu.Item>
      <ContextMenu.Item className="tab-context-menu__item" disabled={!canCloseLeft} onSelect={onCloseLeft}>
        <ThemeLayoutCloseLeftIcon size={14} />
        <span>Close Tabs to the Left</span>
      </ContextMenu.Item>
    </ContextMenu.Content>
  )
}
