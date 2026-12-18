import { mintObjectId } from '@agentmux/core/object-id'
import { TextInput } from '@agentmux/client-ui/input'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@agentmux/client-ui/components/Button'
import type {
  WorkspaceBranchesSnapshot,
  WorkspaceBranchRecord,
  WorkspaceRecord,
  WorkspaceSelectionResult
} from '../../../shared/contracts'
import { useWorkspaceBranches } from '../hooks/useWorkspaceBranches'
import { useZoneWorktrees } from '../hooks/useZoneWorktrees'
import { directoryStatus, unrepresentedWorktrees, worktreeAtPath, worktreeKind, worktreeZones } from '../lib/zone-worktree-observation'
import type { WorkspaceZoneContext } from '../lib/workspace-zone-context'
import type { GitWorktreeEntry } from '@agentmux/git/types'
import { useGitAheadBehind } from '../hooks/useGitAheadBehind'
import { usePathDisplay } from '../hooks/usePathDisplay'
import { summarizeRelatedPath } from '../lib/copy-path-display'
import { gitSyncBadge } from '../lib/git-sync-badge'
import { MAX_FANOUT_LANES } from '../../../shared/fanout-limits'
import { buildFanOutRequest } from '../lib/fanout-request'
import { api } from '../lib/api'
import { copyTextToClipboard } from '../lib/clipboard-copy'
import {
  createWorktreePresenceSelector
} from '../lib/branch-agent-presence'
import { defaultWorktreePath, workspaceProjectId } from '../lib/workspace-projects'
import { partitionPinned } from '../lib/topic-order'
import { branchHasWorktree, branchOpenIntent, branchWorktreePath } from '../lib/workspace-branches-state'
import {
  nextAfterWorktreeRemoval,
  worktreeRemovalEffect,
  worktreeRemovalPrompt,
  type WorktreeRemovalRequest
} from '../lib/worktree-removal-request'
import { useAppStore } from '../store'
import { agentProviderLabel } from '@agentmux/client-ui/components/AgentProviderIcon'
import { SelectorPresence, SelectorRow } from './SelectorList'
import { BranchContextMenu } from './BranchContextMenu'
import { BranchComparisonPanel } from './BranchComparisonPanel'
import { ConfirmationDialog } from './ConfirmationDialog'
import { DocumentOverlayPortal } from './WindowOverlayHost'

const ThemeStatusLoadingIcon = semanticIconComponent('status.loading')
const ThemeActionPinIcon = semanticIconComponent('action.pin')
const ThemeObjectBranchIcon = semanticIconComponent('object.branch')
const ThemeStatusSelectedIcon = semanticIconComponent('status.selected')
const ThemeObjectRepositoryIcon = semanticIconComponent('object.repository')
const ThemeActionUnlinkIcon = semanticIconComponent('action.unlink')
const ThemeGitCompareIcon = semanticIconComponent('git.compare')
const ThemeObjectWorkflowIcon = semanticIconComponent('object.workflow')
const ThemeActionRefreshIcon = semanticIconComponent('action.refresh')
const ThemeActionSearchIcon = semanticIconComponent('action.search')
const ThemeActionClearIcon = semanticIconComponent('action.clear')
const ThemeNavigationDownIcon = semanticIconComponent('navigation.down')
const ThemeActionCloseIcon = semanticIconComponent('action.close')
const ThemeActionCreateWorktreeIcon = semanticIconComponent('action.create-worktree')


function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

type BranchFilter = 'all' | 'current' | 'pinned' | 'worktree'

function WorktreeAgentPresence({ hostId, path }: { hostId: string; path: string }) {
  const select = useMemo(() => createWorktreePresenceSelector(hostId, path), [hostId, path])
  const runningAgents = useAppStore(state => select(state.sessions))
  const config = useAppStore(state => state.config)
  return <SelectorPresence agents={runningAgents.map((agent) => ({
                    key: agent.executorId,
                    providerId: agent.providerId,
                    label: config?.executors[agent.executorId]?.label ?? agentProviderLabel(agent.providerId),
                    executorId: agent.executorId,
                    appearance: config?.executors[agent.executorId]?.avatar,
                    // A stack uses the same urgency order as the roster; a live process is not always ready.
                    state: agent.state,
                    count: agent.count
                  }))} />
}

export function BranchesPanel({ workspace, inventoryWorkspace = workspace, active = true, zoneContext }: { workspace: WorkspaceRecord; inventoryWorkspace?: WorkspaceRecord | null; active?: boolean; zoneContext?: Pick<WorkspaceZoneContext, 'spaceId' | 'zones'> }) {
  const activeRef = useRef(active)
  activeRef.current = active
  const displayPath = usePathDisplay()
  const activateWorkspaceSelection = useAppStore((state) => state.activateWorkspaceSelection)
  const runFanOut = useAppStore((state) => state.runFanOut)
  const config = useAppStore((state) => state.config)
  const removeWorktree = useAppStore((state) => state.removeWorktree)
  const togglePinnedItem = useAppStore((state) => state.togglePinnedItem)
  // 分支名只在一个 repo 内唯一——两个项目都能有 `main`。所以 pin 的 scope 必须**派生**自
  // workspaceProjectId（= `[hostId, repoPath]`，横跨一个 repo 的多个 worktree），绝不在这里手写一个
  // 字面量：手写的常量在单项目测试下看着没问题，真实使用里会跨项目串 pin（见 pinnedItems 的注释）。
  const pinScope = workspaceProjectId(workspace)
  const pinnedBranches = useAppStore(state => state.pinnedItems[pinScope]) ?? []
  const pinnedNames = new Set(pinnedBranches)
  const [selectedBranch, setSelectedBranch] = useState(workspace.branch ?? null)
  const [createBranch, setCreateBranch] = useState<WorkspaceBranchRecord | null>(null)
  const [worktreePath, setWorktreePath] = useState('')
  const [busyBranch, setBusyBranch] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [comparisonOpen, setComparisonOpen] = useState(false)
  const [worktreesExpanded, setWorktreesExpanded] = useState(true)
  const [branchesExpanded, setBranchesExpanded] = useState(true)
  const [search, setSearch] = useState({ query: '', filter: 'all' as BranchFilter })
  const [locatingBranch, setLocatingBranch] = useState<string | null>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const worktreeRows = useRef<HTMLDivElement>(null)
  const branchRows = useRef<HTMLDivElement>(null)
  const rowButtons = useRef(new Map<string, HTMLButtonElement>())
  const readingBeforeSearch = useRef<{
    list: number; worktrees: number; branches: number
    worktreesExpanded: boolean; branchesExpanded: boolean
  } | null>(null)
  const query = search.query.trim().toLowerCase()
  const filtering = query.length > 0 || search.filter !== 'all'
  useEffect(() => { setComparisonOpen(false) }, [workspace.id, workspace.hostId, workspace.path, workspace.repoPath])
  useLayoutEffect(() => {
    readingBeforeSearch.current = null
    setSearch({ query: '', filter: 'all' })
    setLocatingBranch(null)
    setWorktreesExpanded(true)
    setBranchesExpanded(true)
    for (const view of [list.current, worktreeRows.current, branchRows.current]) if (view) view.scrollTop = 0
  }, [workspace.id, workspace.hostId, workspace.path, workspace.repoPath])
  useLayoutEffect(() => {
    if (filtering || !readingBeforeSearch.current) return
    const reading = readingBeforeSearch.current
    if (list.current) list.current.scrollTop = reading.list
    if (worktreeRows.current) worktreeRows.current.scrollTop = reading.worktrees
    if (branchRows.current) branchRows.current.scrollTop = reading.branches
    readingBeforeSearch.current = null
  }, [filtering])
  useLayoutEffect(() => {
    if (locatingBranch === null) return
    const button = rowButtons.current.get(locatingBranch)
    button?.focus({ preventScroll: true })
    button?.scrollIntoView({ block: 'nearest' })
    setLocatingBranch(null)
  }, [locatingBranch, worktreesExpanded, branchesExpanded])
  const [fanOutOpen, setFanOutOpen] = useState(false)
  const [fanOutPrompt, setFanOutPrompt] = useState('')
  const [fanOutCount, setFanOutCount] = useState(3)
  const [fanningOut, setFanningOut] = useState(false)
  const [removal, setRemoval] = useState<WorktreeRemovalRequest | null>(null)
  const [removing, setRemoving] = useState(false)
  // 文案与「确认键真正做什么」只算一次，对话框的四个 prop 和 confirmRemoval 发出去的实参都取这一份。
  // 分开各调一次同一个函数在今天等价，但它把一个决定重新拆成五个取值点——下一个人给某一档加条件时
  // 只会改到其中一处，那正是本仓「读的 key 与写的 key 必须只判一次」栽过的形状：按钮说要丢弃、
  // 请求里却没带。
  const removalPrompt = removal === null ? null : worktreeRemovalPrompt(removal)
  const pendingCloseouts = config?.workspaces.filter(item => item.closeout?.targetWorkspaceId === workspace.id) ?? []
  const closedWorkspaceIds = useMemo(() => new Set(config?.workspaces.filter(item => item.closeout).map(item => item.id)), [config?.workspaces])
  const { snapshot, loading, error: loadError, refresh } = useWorkspaceBranches(workspace.id, active)
  const inventory = useZoneWorktrees(zoneContext?.spaceId ?? pinScope, inventoryWorkspace, active)
  function refreshWorktrees() {
    if (!activeRef.current) return
    void refresh()
    void inventory.refresh()
  }
  const native = inventory.snapshot?.kind === 'ready' ? inventory.snapshot : null
  const directoriesByPath = useMemo(() => new Map(inventory.directories.map(directory => [directory.path, directory])), [inventory.directories])
  const notHere = native && !inventory.stale && zoneContext ? unrepresentedWorktrees(native, zoneContext.zones, inventory.directories) : null
  // ahead/behind 是 **HEAD** 相对它自己 upstream 的事实，不是逐分支的——所以下面只把它画在
  // `isCurrent` 那一行。画到别的行上会是谎：那些分支各有各的 upstream，这一个计数说不了它们的事。
  const { facts: syncFacts } = useGitAheadBehind(workspace.id, active)

  useEffect(() => {
    const current = snapshot?.kind === 'git-repository'
      ? snapshot.branches.find((branch) => branch.isCurrent)
      : undefined
    setSelectedBranch(current?.name ?? workspace.branch ?? null)
  }, [snapshot, workspace.branch])

  function pathSummary(worktree: string): string {
    const shown = displayPath(worktree, workspace.hostId)
    if (snapshot?.kind !== 'git-repository' || snapshot.hostId !== workspace.hostId) return shown
    return summarizeRelatedPath(worktree, snapshot.repoPath, shown)
  }

  const matches = snapshot?.kind === 'git-repository' ? snapshot.branches.filter((branch) => {
    if (branch.workspaceId && closedWorkspaceIds.has(branch.workspaceId)) return false
    if (search.filter === 'current' && !branch.isCurrent) return false
    if (search.filter === 'pinned' && !pinnedNames.has(branch.name)) return false
    if (search.filter === 'worktree' && !branchHasWorktree(branch)) return false
    const worktree = branchWorktreePath(branch)
    return query.length === 0 || [branch.name, worktree, worktree === null ? null : pathSummary(worktree)]
      .some(value => value !== null && value.toLowerCase().includes(query))
  }) : []
  // Filtering is a projection of the original snapshot; the worktree predicate and row actions stay shared.
  const bound = native?.worktrees.filter(entry => {
    if (search.filter === 'current' && !worktreeAtPath(entry, workspace.path)) return false
    if (search.filter === 'pinned' && (!entry.branch || !pinnedNames.has(entry.branch))) return false
    return query.length === 0 || [entry.branch, entry.path, ...entry.aliases, pathSummary(entry.path), entry.detached ? 'Detached HEAD' : worktreeKind(entry)]
      .some(value => value !== null && value.toLowerCase().includes(query))
  }).sort((left, right) => Number(pinnedNames.has(right.branch ?? '')) - Number(pinnedNames.has(left.branch ?? ''))) ?? []
  const actionsByPath = useMemo(() => {
    const actions = new Map<string, WorkspaceBranchRecord>()
    if (!native || inventory.stale || snapshot?.kind !== 'git-repository' || snapshot.hostId !== native.hostId ||
        (snapshot.repoPath !== native.repoPath && !native.worktrees.some(entry => entry.kind === 'main' && worktreeAtPath(entry, snapshot.repoPath)))) return actions
    const branches = new Map(snapshot.branches.map(branch => [branch.name, branch]))
    for (const entry of native.worktrees) {
      const branch = entry.branch && branches.get(entry.branch)
      if (branch && branchWorktreePath(branch) === entry.path) actions.set(entry.path, branch)
    }
    return actions
  }, [native, inventory.stale, snapshot])
  const unbound = pinFirst(matches.filter(branch => actionsByPath.get(branchWorktreePath(branch) ?? '') !== branch))

  function updateSearch(next: typeof search): void {
    if (!filtering && (next.query.trim().length > 0 || next.filter !== 'all')) {
      readingBeforeSearch.current = {
        list: list.current?.scrollTop ?? 0,
        worktrees: worktreeRows.current?.scrollTop ?? 0,
        branches: branchRows.current?.scrollTop ?? 0,
        worktreesExpanded, branchesExpanded
      }
    }
    if (next.query.trim().length === 0 && next.filter === 'all' && readingBeforeSearch.current) {
      setWorktreesExpanded(readingBeforeSearch.current.worktreesExpanded)
      setBranchesExpanded(readingBeforeSearch.current.branchesExpanded)
    }
    setSearch(next)
  }

  function clearSearch(): void {
    updateSearch({ query: '', filter: 'all' })
    searchInput.current?.focus({ preventScroll: true })
  }

  function locateFirstMatch(): void {
    const first = bound[0] ?? unbound[0]
    if (!first) return
    if ('path' in first) setWorktreesExpanded(true)
    else setBranchesExpanded(true)
    setLocatingBranch('path' in first ? first.path : first.name)
  }

  function navigateRows(event: React.KeyboardEvent<HTMLDivElement>): void {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return
    if (!(event.target instanceof HTMLButtonElement) || !event.target.classList.contains('branch-row__open')) return
    const buttons = [...(list.current?.querySelectorAll<HTMLButtonElement>('.branch-row__open') ?? [])]
    const index = buttons.indexOf(event.target)
    const next = event.key === 'ArrowDown' ? Math.min(index + 1, buttons.length - 1)
      : event.key === 'ArrowUp' ? Math.max(index - 1, 0)
      : event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : null
    if (next === null) return
    event.preventDefault()
    buttons[next]?.focus({ preventScroll: true })
    buttons[next]?.scrollIntoView({ block: 'nearest' })
  }

  function pinFirst(branches: WorkspaceBranchRecord[]): WorkspaceBranchRecord[] {
    const order = partitionPinned(branches.map((branch) => branch.name), pinnedBranches)
    const byName = new Map(branches.map((branch) => [branch.name, branch]))
    return order.map((name) => byName.get(name)!)
  }

  function openCreateDialog(branch: WorkspaceBranchRecord): void {
    if (snapshot?.kind !== 'git-repository' || branchHasWorktree(branch)) return
    setSelectedBranch(branch.name)
    setCreateBranch(branch)
    setWorktreePath(defaultWorktreePath(snapshot.repoPath, branch.name))
    setActionError(null)
  }

  function adoptSelection(result: WorkspaceSelectionResult, navigation: ReturnType<typeof useAppStore.getState>): void {
    const current = useAppStore.getState()
    const reveal = activeRef.current && current.toolsOpen !== false && current.activeWorkspaceId === navigation.activeWorkspaceId && current.workbenchSpaceSelection === navigation.workbenchSpaceSelection &&
      current.mainSurface === navigation.mainSurface && current.workspaceTool === navigation.workspaceTool && current.workspaceGitView === navigation.workspaceGitView
    activateWorkspaceSelection(result, reveal, navigation.config)
    if (!reveal) {
      setActionError('The worktree is available. Your newer workface and selection are kept; open the worktree explicitly to continue there.')
    }
  }

  async function openBranch(branch: WorkspaceBranchRecord): Promise<void> {
    if (busyBranch || snapshot?.kind !== 'git-repository') return
    setSelectedBranch(branch.name)
    setActionError(null)
    const intent = branchOpenIntent(branch)
    if (intent.kind === 'create-worktree') {
      openCreateDialog(branch)
      return
    }
    setBusyBranch(branch.name)
    const navigation = useAppStore.getState()
    try {
      const result = await api.workspaces.openBranch(workspace.id, branch.name, {
        hostId: snapshot.hostId, workspacePath: workspace.path, repoPath: snapshot.repoPath,
        worktreePath: intent.worktreePath, targetWorkspaceId: branch.workspaceId
      })
      if (branch.workspaceId === null) refreshWorktrees()
      adoptSelection(result, navigation)
    } catch (cause) {
      setActionError(message(cause))
    } finally {
      setBusyBranch(null)
    }
  }

  async function createWorktree(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    if (!createBranch || branchHasWorktree(createBranch) || !worktreePath.trim() || busyBranch) return
    setBusyBranch(createBranch.name)
    setActionError(null)
    const navigation = useAppStore.getState()
    try {
      const result = await api.workspaces.createWorktreeForBranch({
        workspaceId: workspace.id,
        branch: createBranch.name,
        path: worktreePath.trim()
      })
      refreshWorktrees()
      adoptSelection(result, navigation)
      setCreateBranch(null)
    } catch (cause) {
      setActionError(message(cause))
    } finally {
      setBusyBranch(null)
    }
  }

  async function startFanOut(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    if (fanningOut) return
    // The surface only validates shape; branch names and paths are derived in main from the single
    // planning source, so nothing here invents them.
    const draft = buildFanOutRequest({ prompt: fanOutPrompt, count: fanOutCount, config })
    if (draft.kind === 'invalid') {
      setActionError(draft.reason)
      return
    }
    if (draft.kind === 'single') {
      setActionError('One lane is not a comparison — launch an Agent the ordinary way.')
      return
    }
    setFanningOut(true)
    setActionError(null)
    try {
      const result = await runFanOut({
        workspaceId: workspace.id,
        prompt: draft.prompt,
        count: draft.count,
        baseName: draft.baseName,
        executorIds: draft.executorIds
      })
      // Partial failures are already named on the shared error surface by the store; closing here would
      // hide a rejection the user never saw, so only a real fan-out dismisses the dialog.
      if (result.kind === 'fanout') {
        setFanOutOpen(false)
        refreshWorktrees()
      }
      else if (result.kind === 'rejected') setActionError(result.reason)
    } catch (cause) {
      setActionError(message(cause))
    } finally {
      setFanningOut(false)
    }
  }

  async function copyText(text: string): Promise<void> {
    setActionError(null)
    await copyTextToClipboard(text, (cause) => setActionError(message(cause)))
  }

  async function confirmRemoval(): Promise<void> {
    if (!removal || !removalPrompt || removing) return
    setRemoving(true)
    setActionError(null)
    try {
      // 走 store 而不是直接调 api：`removed` 带回来的是**权威的新配置**，而 store 里的
      // `activeWorkspaceId` 是指进它的一个引用。面板自己 await 完把 config 丢掉时，store 仍持有那条
      // 已经不存在的记录——`App.tsx` 照它找活动 Workspace 得到 undefined，于是在别的项目都还在的
      // 情况下渲染出空白欢迎页，而屏幕上没有一句话解释刚才发生了什么。批量收尾一直是走 store 的，
      // 单条却绕过了它，那道不对称就是这个缺陷本身。
      const outcome = await removeWorktree({
        workspaceId: removal.workspaceId,
        // 取的就是确认键上那句话算出来的同一份，不在这里再判第二次。
        discardChanges: removalPrompt.discardChanges
      })
      const effect = worktreeRemovalEffect(nextAfterWorktreeRemoval(removal, outcome))
      setRemoval(effect.removal)
      setActionError(effect.error)
      if (effect.rescan) refreshWorktrees()
    } catch (cause) {
      setRemoval(null)
      setActionError(message(cause))
    } finally {
      setRemoving(false)
    }
  }

  function branchRow(branch: WorkspaceBranchRecord, entry?: GitWorktreeEntry) {
    const selectedRow = selectedBranch === branch.name
    const pinned = pinnedNames.has(branch.name)
    // 一次判断给出标志与取值。分开算两次是这一族缺陷的来源，所以这里也不许再判第二次。
    const worktree = branchWorktreePath(branch)
    // 只有当前分支能带同步计数（见 syncFacts 处注释）。`label` 为空的两种状态（没 upstream / 已同步）
    // 不画徽标——它们没有数字可报，画一个空盒子只是噪声。
    // 代价要说清：`gitSyncBadge` 为这两种各准备了一句不同的 `title`，而这里两者都不渲染，于是那两句
    // 在本面板上**到不了 DOM**——用户读不出「还没有 upstream」和「已同步」的区别。要露出前者需要一个
    // 新的视觉记号（不是空盒子），属产品决定，已单独记录；别在这里写「区别落在 title 上」，那会给一个
    // 不可达的东西背书。
    const sync = branch.isCurrent && syncFacts !== null ? gitSyncBadge(syncFacts) : null
    const statusKind = branch.isCurrent ? 'current' : worktree !== null ? 'worktree' : 'unbound'
    const statusLabel = branch.isCurrent ? 'Current branch' : worktree !== null ? 'Worktree' : 'Branch without worktree'
    return (
      <BranchContextMenu
        key={branch.name}
        hasWorktree={worktree !== null}
        onOpen={() => void openBranch(branch)}
        onCopyBranchName={() => void copyText(branch.name)}
        onCopyWorktreePath={() => worktree !== null && void copyText(displayPath(worktree, workspace.hostId))}
        onRefresh={refreshWorktrees}
        onRemoveWorktree={() => {
          // 要删的是**这一行**那个 worktree，所以 workspaceId 取 branch.workspaceId，不取
          // `workspace.id`（那是当前打开的项目，通常正是别的分支）。两者今天在「点自己那一行」时
          // 恰好一致，正是这种偶然一致会把一个删错对象的 bug 藏起来。
          // 缺 workspaceId 说明这个 worktree 还没登记成 Workspace，那就没有可撤的记录可删——
          // 用缺席表达，不画一个按了会报错的菜单项（该项已按 hasWorktree 挡住，这里是第二道）。
          if (worktree === null || branch.workspaceId === null) return
          setActionError(null)
          const workspaceId = branch.workspaceId
          setRemoval({
            workspaceId,
            branch: branch.name,
            path: worktree,
            stage: { kind: 'confirm' }
          })
          // 「这条分支会留下什么」是问 main 才知道的（要跑 git），所以先把框开出来、再补那句话。
          //
          // 反过来做——等查完再开框——会让右键菜单在慢仓上静默卡住几百毫秒，用户以为没点中。而这一问
          // 的作用是让用户**改主意**，只要它在用户读完、按下之前到达就有效。
          //
          // 不 catch 掉就完事：main 侧那个通道承诺永不抛（查不出来会回一句「没查出来」的正常文案）。
          // 真抛了说明是别的毛病，那就让它进错误条，而不是在这里咽掉变成一句沉默。
          void api.workspaces
            .worktreeRemovalNotice(workspaceId)
            .then((notice) => {
              // 只补给还停在**同一个 workspace 的确认屏**上的那个请求。用户如果已经关掉、或者换了一行、
              // 或者已经被推进到「丢弃产出？」那一屏，这句迟到的话就不该再贴上去——贴上去会让第二屏的
              // 措辞混进第一屏的内容，而那两屏刻意不共用实词。
              setRemoval((current) =>
                current && current.workspaceId === workspaceId && current.stage.kind === 'confirm'
                  ? { ...current, note: notice.note }
                  : current
              )
            })
            .catch((cause) => setActionError(message(cause)))
        }}
      >
        <div
          className={`branch-row ${selectedRow ? 'branch-row--selected' : ''}`}
          onContextMenu={() => setSelectedBranch(branch.name)}
        >
          <button
            type="button"
            className="branch-row__open"
            ref={button => { const key = entry?.path ?? branch.name; if (button) rowButtons.current.set(key, button); else rowButtons.current.delete(key) }}
            aria-pressed={selectedRow}
            onClick={() => void openBranch(branch)}
          >
            <SelectorRow
              leading={busyBranch === branch.name ? <ThemeStatusLoadingIcon animation="spin" size={12} /> : pinned ? <ThemeActionPinIcon size={12} aria-label="Pinned branch" /> : <ThemeObjectBranchIcon size={12} />}
              title={branch.name}
              titleTooltip={worktree ? `${branch.name} · ${displayPath(worktree, workspace.hostId)}` : branch.name}
              subtitle={worktree && worktree !== workspace.path ? pathSummary(worktree) : null}
              subtitleTooltip={worktree ? displayPath(worktree, workspace.hostId) : undefined}
              presence={active && worktree !== null && snapshot?.kind === 'git-repository'
                ? <WorktreeAgentPresence hostId={snapshot.hostId} path={worktree} />
                : null}
              trailing={
                <>
                  {sync && sync.label ? (
                    <span
                      className={`branch-row__sync branch-row__sync--${sync.kind}`}
                      title={sync.title}
                      data-sync-kind={sync.kind}
                    >
                      {sync.label}
                    </span>
                  ) : null}
                  <span
                    className={`branch-row__state branch-row__state--${statusKind}`}
                    role="img"
                    aria-label={statusLabel}
                    title={statusLabel}
                  >
                    {branch.isCurrent ? <ThemeStatusSelectedIcon size={12} aria-hidden="true" /> : worktree !== null ? <ThemeObjectRepositoryIcon size={13} aria-hidden="true" /> : <ThemeActionUnlinkIcon size={12} aria-hidden="true" />}
                  </span>
                </>
              }
            />
          </button>
          {/* Pin status uses the existing leading slot; this action reveals on hover/focus. */}
          <button
            type="button"
            className={`icon-button branch-row__pin ${pinned ? 'branch-row__pin--pinned' : ''}`}
            aria-pressed={pinned}
            aria-label={pinned ? `Unpin ${branch.name}` : `Pin ${branch.name}`}
            title={pinned ? 'Unpin branch' : 'Pin branch'}
            onClick={() => togglePinnedItem(pinScope, branch.name)}
          >
            <ThemeActionPinIcon size={11} />
          </button>
        </div>
      </BranchContextMenu>
    )
  }

  function inventoryRow(entry: GitWorktreeEntry) {
    const branch = actionsByPath.get(entry.path)
    const current = worktreeAtPath(entry, workspace.path)
    const relations = native && zoneContext ? worktreeZones(entry, native.hostId, zoneContext.zones) : []
    const directory = directoriesByPath.get(entry.path)
    const status = directoryStatus(directory)
    return <div className="worktree-inventory-entry" data-worktree-path={entry.path} key={entry.path}>
      {branch ? branchRow({ ...branch, isCurrent: current }, entry) : <div className="branch-row">
        <button type="button" className="branch-row__open" title={`${entry.path}\n${entry.branch ?? (entry.detached ? 'Detached HEAD' : worktreeKind(entry))}`}
          ref={button => { if (button) rowButtons.current.set(entry.path, button); else rowButtons.current.delete(entry.path) }}
          aria-label={`Copy worktree path: ${entry.path}`} onClick={() => { void copyText(displayPath(entry.path, workspace.hostId)) }}>
          <SelectorRow leading={<ThemeObjectRepositoryIcon size={12} />} title={entry.branch ?? (entry.detached ? 'Detached HEAD' : 'Bare repository')}
            subtitle={pathSummary(entry.path)} subtitleTooltip={displayPath(entry.path, workspace.hostId)}
            trailing={current ? <ThemeStatusSelectedIcon size={12} aria-label="Current working directory" /> : null} />
        </button></div>}
      <div className="worktree-inventory-meta"><span>{worktreeKind(entry)}</span>{inventory.stale ? <span>Last observed</span> : null}{status ? <span>{status}{inventory.directoryStale ? ' · Last checked' : ''}</span> : null}</div>
      <div className="worktree-inventory-relations">{relations.length ? <><span>In this Space</span>{relations.map((zone, index) => {
        const saved = config?.workspaces.find(value => value.id === zone.workspaceId && value.hostId === zone.hostId && value.path === zone.directoryPath)
        const label = saved?.name ?? zone.directoryPath?.split(/[\\/]/).filter(Boolean).at(-1) ?? 'Saved workface'
        return <button key={zone.zoneId} type="button" title={zone.zoneId} onClick={() => {
          void useAppStore.getState().executeControl({ schemaVersion: 5, requestId: mintObjectId(), operation: 'focus',
            target: { kind: 'space', spaceId: zoneContext!.spaceId, zoneId: zone.zoneId }, inputPolicy: 'preserve' })
            .then(result => { if (result.operation !== 'focus' || result.navigation.state === 'rejected' || result.navigation.state === 'unconfirmed') setActionError('The saved workface navigation is unconfirmed. Your original workface is kept; retry this directory.') })
            .catch(error => setActionError(message(error)))
        }}>{label}{relations.length > 1 ? ` ${index + 1}` : ''}</button>
      })}</> : <span>{notHere === null ? 'Space relationship unconfirmed' : 'Not in this Space'}</span>}</div>
      {directory?.kind === 'unavailable' ? <details className="worktree-inventory-detail"><summary>Directory details</summary><p>{directory.reason}</p></details> : null}
    </div>
  }

  return (
    <section className="branches-panel branches-panel--branches">
      <header className="branches-header branches-header--tools" aria-label="Branch actions">
        <span className="source-control-count" aria-label="Local branch count" aria-live="polite">{filtering ? `${matches.length} / ` : ''}{snapshot?.kind === 'git-repository' ? snapshot.branches.length : 0} branches</span>
        <div className="source-control-actions">
            {snapshot?.kind === 'git-repository' ? (
              <button type="button" title="Compare two local branches" aria-label="Compare two local branches" aria-pressed={comparisonOpen} onClick={() => setComparisonOpen((open) => !open)}>
                <ThemeGitCompareIcon size={13} />
              </button>
            ) : null}
            {/* Absent outside a git repository: a fan-out needs branches, and a button that could only fail
                answers nothing. */}
            {snapshot?.kind === 'git-repository' ? (
              <button
                type="button"
                title="Fan one prompt across N new worktrees"
                aria-label="Fan out a prompt"
                onClick={() => { setActionError(null); setFanOutOpen(true) }}
              >
                <ThemeObjectWorkflowIcon size={13} />
              </button>
            ) : null}
            <button type="button" title="Refresh branches" onClick={refreshWorktrees} disabled={loading}>
              {loading ? <ThemeStatusLoadingIcon animation="spin" size={13} /> : <ThemeActionRefreshIcon size={13} />}
            </button>
        </div>
      </header>
      {(snapshot?.kind === 'git-repository' || native) && !comparisonOpen ? (
        <div className="branch-search">
          <div className="branch-search__field">
            <ThemeActionSearchIcon size={12} aria-hidden="true" />
            <TextInput
              ref={searchInput}
              type="search"
              aria-label="Find branch or worktree path"
              placeholder="Find branch or path"
              value={search.query}
              onChange={event => updateSearch({ ...search, query: event.target.value })}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
                if (event.key === 'Enter') { event.preventDefault(); locateFirstMatch() }
                else if (event.key === 'Escape' && (search.query.length > 0 || search.filter !== 'all')) { event.preventDefault(); clearSearch() }
              }}
            />
            {search.query.length > 0 || search.filter !== 'all' ? <button type="button" aria-label="Clear branch search and filter" title="Clear search and filter" onClick={clearSearch}><ThemeActionClearIcon size={12} /></button> : null}
          </div>
          <select aria-label="Filter branches" value={search.filter} onChange={event => updateSearch({ ...search, filter: event.target.value as BranchFilter })}>
            <option value="all">All branches</option>
            <option value="current">Current</option>
            <option value="pinned">Pinned</option>
            <option value="worktree">Worktrees</option>
          </select>
        </div>
      ) : null}
      {comparisonOpen && snapshot?.kind === 'git-repository' ? (
        <BranchComparisonPanel key={JSON.stringify([workspace.id, snapshot.hostId, snapshot.repoPath])} workspaceId={workspace.id} branches={snapshot.branches} />
      ) : null}
      <div ref={list} className="branches-scroll" hidden={comparisonOpen && snapshot?.kind === 'git-repository'} onKeyDown={navigateRows}>
        {inventory.issue || native?.warnings.length ? <details className="worktree-inventory-detail" role="status"><summary>Worktree update is incomplete. {native ? 'Last available registration is shown. ' : ''}Refresh to retry.</summary><p>{[inventory.issue, ...native?.warnings ?? []].filter(Boolean).join('\n')}</p></details> : null}
        {pendingCloseouts.length > 0 && <details className="worktree-cleanup" open>
          <summary>Cleanup pending <span>{pendingCloseouts.length}</span></summary>
          <div className="worktree-cleanup__list">{pendingCloseouts.map(item => <div className="worktree-cleanup__item" key={item.id}>
            <div className="worktree-cleanup__identity"><strong title={item.name}>{item.name}</strong>
            <Button type="button" disabled={removing} aria-label={`Retry cleanup for ${item.name}`} onClick={() => setRemoval({
              workspaceId: item.id, branch: item.branch ?? item.name, path: item.path,
              stage: item.closeout!.retention === 'uncommitted-changes'
                ? { kind: 'blocked', retention: 'uncommitted-changes', reason: item.closeout!.reason } : { kind: 'confirm' }
            })}>Retry cleanup</Button></div>
            <p>{item.closeout!.reason}</p>
          </div>)}</div>
        </details>}
        {native ? <div className={`branch-group${worktreesExpanded ? ' branch-group--expanded' : ''}`} data-branch-group="worktrees">
          <button className="branch-group__heading" type="button" aria-expanded={worktreesExpanded} onClick={() => setWorktreesExpanded(expanded => !expanded)}>
            <ThemeNavigationDownIcon size={12} /><span>Worktrees</span><span className="branch-group__count">{filtering ? `${bound.length} / ` : ''}{native.worktrees.length}</span>
          </button>
          {worktreesExpanded && <div ref={worktreeRows} className="branch-group__rows">{bound.map(inventoryRow)}</div>}
        </div> : null}
        {unbound.length > 0 ? <div className={`branch-group${branchesExpanded ? ' branch-group--expanded' : ''}`} data-branch-group="branches">
          <button className="branch-group__heading" type="button" aria-expanded={branchesExpanded} title="Branches without a worktree" onClick={() => setBranchesExpanded(expanded => !expanded)}>
            <ThemeNavigationDownIcon size={12} /><span>Branches</span><span className="branch-group__count">{unbound.length}</span>
          </button>
          {branchesExpanded && <div ref={branchRows} className="branch-group__rows">{unbound.map(branch => branchRow(branch))}</div>}
        </div> : null}
        {!loading && snapshot?.kind === 'not-a-git-repository' ? (
          <div className="branches-empty"><strong>Not a Git repository</strong><span>This workspace is not linked to a Git repository.</span></div>
        ) : null}
        {!loading && snapshot?.kind === 'git-repository' && snapshot.branches.length === 0 ? (
          <div className="branches-empty"><strong>No local branches</strong><span>Create a branch with Git, then refresh.</span></div>
        ) : null}
        {(native || snapshot?.kind === 'git-repository') && matches.length === 0 && bound.length === 0 && filtering ? (
          <div className="branches-empty"><strong>No matching branches</strong><span>Try another name, path or filter.</span><button className="small-button" onClick={clearSearch}>Clear search and filter</button></div>
        ) : null}
        {!loading && loadError ? (
          <div className="branches-empty branches-empty--error" role="status"><strong>{snapshot ? 'Branch update failed. Last observation shown.' : 'Branches unavailable'}</strong><span>{loadError}</span><button className="small-button" onClick={refreshWorktrees}>Retry</button></div>
        ) : null}
      </div>
      {actionError && !createBranch && snapshot ? <div className="branches-inline-error" role="alert">{actionError}</div> : null}
      <Dialog.Root
        recoveryCloseDisabled={busyBranch !== null}
        open={active && createBranch !== null}
        onOpenChange={(open) => {
          if (!open && busyBranch === null) {
            setCreateBranch(null)
            setActionError(null)
          }
        }}
      >
        <DocumentOverlayPortal component={Dialog.Portal}>
          <Dialog.Overlay className="confirmation-dialog__overlay dialog-scrim" />
          <Dialog.Content
            className="branch-create-dialog dialog-surface"
            onEscapeKeyDown={(event) => busyBranch !== null && event.preventDefault()}
          >
            <form onSubmit={(event) => void createWorktree(event)}>
              <header>
                <span><ThemeObjectBranchIcon size={16} /></span>
                <div>
                  <Dialog.Title>Create worktree</Dialog.Title>
                  <Dialog.Description>Bind this Branch to an isolated working directory.</Dialog.Description>
                </div>
                <Dialog.Close asChild>
                  <button type="button" className="icon-button" aria-label="Close create worktree dialog" disabled={busyBranch !== null}>
                    <ThemeActionCloseIcon size={14} />
                  </button>
                </Dialog.Close>
              </header>
              <section className="branch-create-dialog__context">
                <ThemeObjectBranchIcon size={13} />
                <span><small>Branch</small><strong>{createBranch?.name}</strong></span>
              </section>
              <label>
                <span>Worktree path</span>
                <TextInput
                  autoFocus
                  value={worktreePath}
                  onChange={(event) => setWorktreePath(event.target.value)}
                  spellCheck={false}
                />
              </label>
              {actionError ? <p role="alert">{actionError}</p> : null}
              <footer>
                <Dialog.Close asChild>
                  <Button type="button" disabled={busyBranch !== null}>Cancel</Button>
                </Dialog.Close>
                <Button variant="primary" type="submit" disabled={!worktreePath.trim() || busyBranch !== null}>
                  {busyBranch ? <ThemeStatusLoadingIcon animation="spin" size={12} /> : <ThemeActionCreateWorktreeIcon size={12} />}
                  {busyBranch ? 'Creating…' : 'Create Worktree'}
                </Button>
              </footer>
            </form>
          </Dialog.Content>
        </DocumentOverlayPortal>
      </Dialog.Root>
      {/* Fan one prompt across N fresh branches. Lives beside "create worktree" because it is the same
          act repeated — the branch names and paths are main's to derive, never chosen here. */}
      <Dialog.Root
        recoveryCloseDisabled={fanningOut}
        open={active && fanOutOpen}
        onOpenChange={(open) => {
          if (fanningOut) return
          setFanOutOpen(open)
          if (!open) setActionError(null)
        }}
      >
        <DocumentOverlayPortal component={Dialog.Portal}>
          <Dialog.Overlay className="confirmation-dialog__overlay dialog-scrim" />
          <Dialog.Content
            className="branch-create-dialog dialog-surface"
            onEscapeKeyDown={(event) => fanningOut && event.preventDefault()}
          >
            <form onSubmit={(event) => void startFanOut(event)}>
              <header>
                <span><ThemeGitCompareIcon size={16} /></span>
                <div>
                  <Dialog.Title>Fan out a prompt</Dialog.Title>
                  <Dialog.Description>
                    Run the same request on N new branches, each in its own worktree, then keep one.
                  </Dialog.Description>
                </div>
                <Dialog.Close asChild>
                  <button type="button" className="icon-button" aria-label="Close fan-out dialog" disabled={fanningOut}>
                    <ThemeActionCloseIcon size={14} />
                  </button>
                </Dialog.Close>
              </header>
              <label>
                <span>Prompt</span>
                <TextInput
                  autoFocus
                  value={fanOutPrompt}
                  onChange={(event) => setFanOutPrompt(event.target.value)}
                  placeholder="Add retry to the uploader"
                  spellCheck={false}
                />
              </label>
              <label>
                <span>Lanes</span>
                <TextInput
                  type="number"
                  min={2}
                  max={MAX_FANOUT_LANES}
                  value={fanOutCount}
                  onChange={(event) => setFanOutCount(Number(event.target.value))}
                />
              </label>
              {actionError ? <p role="alert">{actionError}</p> : null}
              <footer>
                <Dialog.Close asChild>
                  <Button type="button" disabled={fanningOut}>Cancel</Button>
                </Dialog.Close>
                <Button variant="primary" type="submit" disabled={!fanOutPrompt.trim() || fanningOut}>
                  {fanningOut ? <ThemeStatusLoadingIcon animation="spin" size={12} /> : <ThemeGitCompareIcon size={12} />}
                  {fanningOut ? 'Starting…' : `Fan out ${fanOutCount} lanes`}
                </Button>
              </footer>
            </form>
          </Dialog.Content>
        </DocumentOverlayPortal>
      </Dialog.Root>
      {/*
        单条 worktree 移除的确认。两个阶段共用这一个对话框，文案由 worktreeRemovalPrompt 按阶段算，
        因为「确认键写什么」和「请求带不带 discardChanges」必须是同一次决定——分两处算就会漂移成
        按钮说要丢弃、请求里却没带。
      */}
      <ConfirmationDialog
        open={active && removalPrompt !== null}
        title={removalPrompt?.title ?? ''}
        description={removalPrompt?.description ?? ''}
        {...(removalPrompt ? { subject: displayPath(removalPrompt.subject, workspace.hostId) } : {})}
        confirmLabel={removalPrompt?.confirmLabel ?? ''}
        busy={removing}
        onCancel={() => {
          if (!removing) setRemoval(null)
        }}
        onConfirm={() => void confirmRemoval()}
      />
    </section>
  )
}
