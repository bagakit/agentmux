import * as ContextMenu from '@radix-ui/react-context-menu'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import type { ReactNode } from 'react'
import { api } from '../lib/api'
import { copyTextToClipboard } from '../lib/clipboard-copy'
import { revealInFileManagerLabel } from '../lib/host-platform'
import { DocumentOverlayPortal } from './WindowOverlayHost'
import { ProjectActionsMenu, ProjectContextMenu, type ProjectMenuActions } from './ProjectMenu'
import { useSpaceObjectMenu } from './SpaceObjectContextMenu'
import { useAppStore } from '../store'

const ThemeActionCopyIcon = semanticIconComponent('action.copy')
const ThemeObjectBranchIcon = semanticIconComponent('object.branch')
const ThemeActionRevealFileIcon = semanticIconComponent('action.reveal-file')
const ThemeObjectTerminalIcon = semanticIconComponent('object.terminal')
const ThemeLayoutCloseLeftIcon = semanticIconComponent('layout.close-left')
const ThemeObjectShapesIcon = semanticIconComponent('object.shapes')
const ThemeObjectLinkIcon = semanticIconComponent('object.link')


/** Directory actions require a real workspace. A Project may also have
 * its own link, name and avatar when there is no registered folder. */
/** 每个动作一个稳定 id：图标按 id 索引，联合类型少一个键 tsc 就不过，将来加项编译器会记得配图标。 */
type WorkspaceRowActionId = 'copy-path' | 'copy-branch' | 'reveal' | 'open-terminal' | 'remove'

export type WorkspaceRowAction = {
  id: WorkspaceRowActionId
  label: string
  onSelect(): void
}

export type WorkspaceRowMenuEntry =
  | { kind: 'action'; action: WorkspaceRowAction }
  | { kind: 'separator' }

export type WorkspaceRowMenuModel = {
  entries: readonly WorkspaceRowMenuEntry[]
}

/**
 * 由这一行**当下具备的事实**派生出要画哪几项、什么顺序。
 *
 * 精细的启用条件就在这里，两侧都判：
 * - **复制路径**：永远有（每一行都有一个磁盘地址）。
 * - **复制分支名**：仅当这一行的 WorkspaceRecord 真带 `branch`（git worktree）。一个聚合多个 worktree
 *   的 folder 项目本身没有单一分支——那需要现查 git，是新后端能力，不在这里硬做。
 * - **文件管理器中显示 / 在终端打开**：仅本机（`isLocal`）；远端主机上这两条无从谈起。
 * - **从项目栏移除**：仅可移除的行（项目行）。Scratch 是常驻的，不给移除入口。
 *
 * 分隔线只在「移除」这组真的存在时才画——一条贴在顶上或悬在底下的线是噪音。
 */
export function createWorkspaceRowMenuModel(input: {
  path: string
  branch: string | null
  isLocal: boolean
  revealLabel: string
  removable: boolean
  copyText(text: string): void
  reveal(): void
  openTerminal(): void
  remove(): void
}): WorkspaceRowMenuModel {
  const primary: WorkspaceRowMenuEntry[] = [
    { kind: 'action', action: { id: 'copy-path', label: 'Copy Path', onSelect: () => input.copyText(input.path) } }
  ]
  if (input.branch) {
    const branch = input.branch
    primary.push({
      kind: 'action',
      action: { id: 'copy-branch', label: 'Copy Branch Name', onSelect: () => input.copyText(branch) }
    })
  }
  if (input.isLocal) {
    primary.push(
      { kind: 'action', action: { id: 'reveal', label: input.revealLabel, onSelect: input.reveal } },
      { kind: 'action', action: { id: 'open-terminal', label: 'Open in Terminal', onSelect: input.openTerminal } }
    )
  }
  if (!input.removable) return { entries: primary }
  return {
    entries: [
      ...primary,
      { kind: 'separator' },
      { kind: 'action', action: { id: 'remove', label: 'Remove from Project Rail', onSelect: input.remove } }
    ]
  }
}

const WORKSPACE_ROW_MENU_ICONS: Record<WorkspaceRowActionId, typeof ThemeActionCopyIcon> = {
  'copy-path': ThemeActionCopyIcon,
  'copy-branch': ThemeObjectBranchIcon,
  reveal: ThemeActionRevealFileIcon,
  'open-terminal': ThemeObjectTerminalIcon,
  remove: ThemeLayoutCloseLeftIcon
}

export function WorkspaceRowContextMenu({
  children,
  path,
  branch,
  isLocal,
  workspaceId,
  onRemove,
  onChangeIcon,
  onGroupProjects,
  project
}: {
  children: ReactNode
  path: string
  branch: string | null
  isLocal: boolean
  workspaceId?: string | undefined
  project?: ProjectMenuActions | undefined
  /** 缺省表示这一行不可移除（Scratch）。 */
  onRemove?: () => void
  onChangeIcon?: () => void
  onGroupProjects?: () => void
}) {
  const reportError = useAppStore((state) => state.reportError)
  const selectWorkspace = useAppStore((state) => state.selectWorkspace)
  const launchTerminal = useAppStore((state) => state.launchTerminal)

  const model = workspaceId === undefined ? undefined : createWorkspaceRowMenuModel({
    // The row supplies exactly the path it displays. Actions still use workspaceId.
    path,
    branch,
    isLocal,
    revealLabel: revealInFileManagerLabel(),
    removable: onRemove !== undefined,
    copyText: (text) => void copyTextToClipboard(text, reportError),
    reveal: () => {
      void api.files.reveal({ kind: 'workspace', workspaceId, path: '' }).catch(reportError)
    },
    openTerminal: () => {
      // 在终端打开这一行：先选中它，layout 便就绪，再走与 FileExplorer 完全一致的 launchTerminal。
      // 复用既有能力，不新起一条终端起法。
      void selectWorkspace(workspaceId)
        .then(() => {
          const layout = useAppStore.getState().layouts[workspaceId]
          if (!layout) return
          return launchTerminal(layout.activeGroupId)
        })
        .catch(() => {})
    },
    remove: () => onRemove?.()
  })

  function directoryItems(Item: typeof ContextMenu.Item, Separator: typeof ContextMenu.Separator) {
    return <>
      {onGroupProjects ? <Item className="tab-context-menu__item" onSelect={onGroupProjects}>
        <ThemeObjectLinkIcon size={14} /><span>Group across devices...</span>
      </Item> : null}
      {model?.entries.map((entry, index) => {
        if (entry.kind === 'separator') return <Separator key={index} className="tab-context-menu__separator" />
        const Icon = WORKSPACE_ROW_MENU_ICONS[entry.action.id]
        return <Item key={entry.action.id} className="tab-context-menu__item" onSelect={entry.action.onSelect}>
          <Icon size={14} /><span>{entry.action.label}</span>
        </Item>
      })}
    </>
  }
  if (project) {
    const actions = { ...project, directoryItems }
    return <ProjectContextMenu {...actions}>
      <div className="project-rail-entry" data-space-entry>
        {children}
        <ProjectActionsMenu {...actions} />
      </div>
    </ProjectContextMenu>
  }
  return <DirectoryContextMenu onChangeIcon={onChangeIcon} directoryItems={directoryItems}>
    {children}
  </DirectoryContextMenu>
}

function DirectoryContextMenu({ children, onChangeIcon, directoryItems }: {
  children: ReactNode
  onChangeIcon: (() => void) | undefined
  directoryItems: NonNullable<ProjectMenuActions['directoryItems']>
}) {
  const menu = useSpaceObjectMenu()
  return <ContextMenu.Root onOpenChange={menu.onOpenChange}>
    <ContextMenu.Trigger asChild {...menu.triggerProps}>{children}</ContextMenu.Trigger>
    <DocumentOverlayPortal component={ContextMenu.Portal}>
      <ContextMenu.Content className="tab-context-menu project-rail-context-menu" collisionPadding={8}
        onCloseAutoFocus={menu.onCloseAutoFocus}>
        {onChangeIcon ? <ContextMenu.Item className="tab-context-menu__item" onSelect={() => menu.changeIcon(onChangeIcon)}>
          <ThemeObjectShapesIcon size={14} /><span>Change icon…</span>
        </ContextMenu.Item> : null}
        {directoryItems(ContextMenu.Item, ContextMenu.Separator)}
      </ContextMenu.Content>
    </DocumentOverlayPortal>
  </ContextMenu.Root>
}
