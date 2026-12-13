import { SemanticIcon, semanticIconComponent } from '@agentmux/client-ui/icons'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { Button } from '@agentmux/client-ui/components/Button'
import type { WorkspaceRecord } from '../../../shared/contracts'
import type { GitDiscardReview, GitFileChange } from '../../../shared/git-contracts'
import { useGitStatus } from '../hooks/useGitStatus'
import { usePrReadiness } from '../hooks/usePrReadiness'
import { api } from '../lib/api'
import { presentError } from '@agentmux/client-ui/error-presentation'
import { gitBridge } from '../lib/git-bridge'
import { describeGitRemote, type GitRemoteVerb } from '../lib/git-remote-outcome'
import { workspaceRelativeGitPath } from '../lib/git-path-coordinates'
import { gitChangeClass, gitChangeLabel, type GitChangeClass } from '../lib/git-porcelain-status'
import { beginPrLaunch, type PrLaunchPlan } from '../lib/pr-launch'
import { useAppStore } from '../store'
import { ComposerTextarea } from '@agentmux/client-ui/input'
import { PrLaunchSurface } from './PrLaunchSurface'
import { gitWorkspaceKey } from '../features/git/history/GitHistoryContext'
import { workspaceZoneContext } from '../lib/workspace-zone-context'
import { openWorkspaceZoneFile } from '../lib/workspace-zone-file-actions'



const ThemeActionCreateFileIcon = semanticIconComponent('action.create-file')
const ThemeFileDiffIcon = semanticIconComponent('file.diff')
const ThemeActionRemoveIcon = semanticIconComponent('action.remove')
const ThemeGitDiscardIcon = semanticIconComponent('git.discard-changes')
const ThemeGitStageIcon = semanticIconComponent('git.stage')
const ThemeActionCreateIcon = semanticIconComponent('action.create')
const ThemeStatusLoadingIcon = semanticIconComponent('status.loading')
const ThemeGitUnstageIcon = semanticIconComponent('git.unstage')
const ThemeActionRefreshIcon = semanticIconComponent('action.refresh')
const ThemeObjectRepositoryIcon = semanticIconComponent('object.repository')
const ThemeGitFetchIcon = semanticIconComponent('git.fetch')
const GitPullIcon = semanticIconComponent('git.pull')
const GitPushIcon = semanticIconComponent('git.push')
const ThemeGitPullRequestIcon = semanticIconComponent('git.pull-request')
const ThemeGitCommitIcon = semanticIconComponent('git.commit')


const CHANGE_MARK: Record<GitChangeClass, string> = {
  conflicted: '!', untracked: '?', added: 'A', deleted: 'D', renamed: 'R',
  copied: 'C', typeChanged: 'T', modified: 'M'
}

/**
 * Source Control: the current branch's changes, staging one file, and committing.
 *
 * The minimal end-to-end slice — see changes, stage a file, commit — rendered from `useGitStatus`,
 * which reaches Desktop main through `window.agentmux.git`. A plain folder is a first-class state
 * (`not-a-git-repository`), not an error banner.
 *
 * 写操作面共 8 个动作，分成三族，**错误处理各不相同**（#206）：
 *   - `stage` / `unstage` / `discard`：main 侧返回 `void`，失败靠 `assertGit` 抛，所以这里 try/catch。
 *   - `push` / `pull` / `fetch`：main 侧把失败**分类**成 5 个 kind 并脱敏后返回，不抛。这里必须走
 *     {@link describeGitRemote}——直接 `setError(result.message)` 会把那套分类压回一类。
 *   - `commit`：与第一族同形，但忙态是自己的（一次提交不属于任何一行）。
 * 三族折成一套 try/catch 会让远端那族的分类白做，所以下面的忙态与出错口刻意按族分开。
 */
export function ChangesPanel({ workspace, active = true }: { workspace: WorkspaceRecord; active?: boolean }) {
  const { status, loading, error: loadError, refresh } = useGitStatus(workspace.id, active)
  const openFileDiff = useAppStore((state) => state.openFileDiff)
  const createPullRequest = useAppStore((state) => state.createPullRequest)
  const prReadiness = usePrReadiness(workspace.id)
  const [busyPath, setBusyPath] = useState<string | null>(null)
  const [busyRemote, setBusyRemote] = useState<GitRemoteVerb | null>(null)
  const [committing, setCommitting] = useState(false)
  const draftKey = gitWorkspaceKey(workspace)
  const commitMessage = useAppStore(state => state.gitCommitDrafts[draftKey] ?? '')
  const setGitCommitDraft = useAppStore(state => state.setGitCommitDraft)
  const setCommitMessage = (message: string) => setGitCommitDraft(draftKey, message)
  const [actionError, setActionError] = useState<string | null>(null)
  // 成功回执与失败横幅刻意是两个状态：远端动作成功时那句话是回执不是错误，去的地方不同
  // （见 git-remote-outcome.ts 里 GitRemoteOutcome 分两个形状的理由）。折成一个会让调用方自己再判一次。
  const [actionNotice, setActionNotice] = useState<string | null>(null)
  // A Git observation owns its rows. Even the same path in a later status needs fresh consent.
  const [armedDiscard, setArmedDiscard] = useState<{ change: GitFileChange; review?: GitDiscardReview; error?: string } | null>(null)
  useEffect(() => { setArmedDiscard(null) }, [active, draftKey, status, loading])
  /**
   * 那一次 readiness 读出来的**完整**计划。存计划而不是存 readiness，是因为标题草稿、按钮能不能按、
   * 送出去的 token 必须全部出自**同一次**读——分别从 readiness 各算一次就是两处派生，而这里的漂移
   * 是静默的：阶梯放行的是它看到的那对 branch/base，token 带走的却可能是另一对。
   */
  const [prPlan, setPrPlan] = useState<PrLaunchPlan | null>(null)
  const [prTitle, setPrTitle] = useState('')
  const [prBody, setPrBody] = useState('')
  const [prSubmitting, setPrSubmitting] = useState(false)
  const [prUrl, setPrUrl] = useState<string | null>(null)

  const repo = status?.kind === 'git-repository' ? status : null
  const count = repo?.changes.length
  const staged = useMemo(
    () => repo ? repo.changes.filter((change) => change.staged) : [],
    [repo]
  )
  const unstaged = useMemo(
    () => repo ? repo.changes.filter((change) => !change.staged) : [],
    [repo]
  )

  /** 桥取值 + 两个消息面清零，三族动作开工前都要做的那一步。 */
  function beginAction(): ReturnType<typeof gitBridge> {
    const lookup = gitBridge()
    if (!lookup.available) {
      setActionError(lookup.reason)
      return lookup
    }
    setActionError(null)
    setActionNotice(null)
    return lookup
  }

  async function stageFile(change: GitFileChange): Promise<void> {
    if (busyPath) return
    // 桥从 gitBridge 取。此前这里是 `window.agentmux!.git`——非空断言，桥缺席时点 Stage 抛裸
    // TypeError，而同一屏上 useGitStatus 对**同一个桥**好好地报了「不可用」。同一个前提判出两种结论。
    const lookup = beginAction()
    if (!lookup.available) return
    setBusyPath(change.path)
    try {
      await lookup.bridge.stage(workspace.id, change.path)
      await refresh()
    } catch (cause) {
      setActionError(presentError(cause))
    } finally {
      setBusyPath(null)
    }
  }

  /** 把一个文件从暂存区退回。worktree 那份不动——这与 discard 是两件事，按钮也分开。 */
  async function unstageFile(change: GitFileChange): Promise<void> {
    if (busyPath) return
    const lookup = beginAction()
    if (!lookup.available) return
    setBusyPath(change.path)
    try {
      await lookup.bridge.unstage(workspace.id, change.path)
      await refresh()
    } catch (cause) {
      setActionError(presentError(cause))
    } finally {
      setBusyPath(null)
    }
  }

  async function discardFile(change: GitFileChange, review?: GitDiscardReview): Promise<void> {
    if (busyPath || !repo) return
    const lookup = beginAction()
    if (!lookup.available) return
    if (!review) {
      const request = { change }
      setArmedDiscard(request)
      try {
        const prepared = await lookup.bridge.prepareDiscard(workspace.id, { hostId: repo.hostId, repoPath: repo.repoPath, change })
        setArmedDiscard(current => current === request ? { change, review: prepared } : current)
      } catch (cause) {
        const error = `Could not check ${change.path}. ${presentError(cause)}`
        setArmedDiscard(current => current === request ? { change, error } : current)
      }
      return
    }
    setBusyPath(change.path)
    setArmedDiscard(null)
    try {
      await lookup.bridge.discard(workspace.id, review)
      await refresh()
    } catch (cause) {
      setActionError(presentError(cause))
    } finally {
      setBusyPath(null)
    }
  }

  /**
   * 一次远端动作。三个动词共用这一条路，因为它们的**结果处理完全相同**：都返回 `GitRemoteResult`，
   * 都必须经 {@link describeGitRemote} 翻成「下一步」。动词之间的差别全部落在那张嵌套表里，不在这里。
   */
  async function runRemote(verb: GitRemoteVerb): Promise<void> {
    if (busyRemote) return
    const lookup = beginAction()
    if (!lookup.available) return
    setBusyRemote(verb)
    try {
      const result = verb === 'push'
        ? await lookup.bridge.push(workspace.id)
        : verb === 'pull'
          ? await lookup.bridge.pull(workspace.id)
          : await lookup.bridge.fetch(workspace.id)
      const outcome = describeGitRemote(verb, result)
      // ok 与失败去两个不同的面。这一步是这一族存在的全部意义：远端失败被分成了 5 类，
      // 每一类的下一步不同；压成一句 git 原话等于把 main 侧那套分类丢掉。
      if (outcome.ok) setActionNotice(outcome.message)
      else setActionError(outcome.message)
      await refresh()
    } catch (cause) {
      setActionError(presentError(cause))
    } finally {
      setBusyRemote(null)
    }
  }

  async function commit(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    if (committing || !commitMessage.trim() || staged.length === 0) return
    const lookup = beginAction()
    if (!lookup.available) return
    setCommitting(true)
    try {
      await lookup.bridge.commit(workspace.id, commitMessage.trim())
      if (useAppStore.getState().gitCommitDrafts[draftKey] === commitMessage) setCommitMessage('')
      await refresh()
    } catch (cause) {
      setActionError(presentError(cause))
    } finally {
      setCommitting(false)
    }
  }

  /**
   * 点「开 PR」。整个决定在 {@link beginPrLaunch} 里，这里只是把它的三个产出各写进一个 state。
   *
   * 判定为什么不留在这个函数体里：它闭合在组件 state 上，而本仓没有 DOM，所以没有任何办法点它一下。
   * 于是「这个 handler 有没有被执行到」在这里根本不可观测——实测在这个函数第一行插一个 `return`，
   * 按钮变成什么都不做，而 21 条断言全绿（源码里那些调用点照旧在场，语法层判据数得到它们）。
   * 搬到 lib 之后那个函数可以被真调用，「读没读、算没算、草稿从哪来」就都是断言而不是推断；
   * 留在这里的这段壳里没有分支也没有早退，唯一能藏东西的地方被消掉了
   *（记忆 guard-must-check-reachability-not-presence / extracting-to-lib-only-fixes-half）。
   *
   * 阻塞也要落成 state 显示出来，不是 return 掉：阶梯的 blocker 是给人看的下一步（「先 push」
   * 「跑 gh auth login」）。一个什么都不发生的按钮与一个说明原因的按钮，对用户是两件事。
   */
  async function openPrForm(): Promise<void> {
    setActionError(null)
    setActionNotice(null)
    setPrUrl(null)
    // check() 自己把桥缺席与失败写进它的 error 面，这里不再编第二句说法。
    const opening = await beginPrLaunch({ check: prReadiness.check, workspace, now: Date.now() })
    setPrPlan(opening.plan)
    // 草稿只在**打开表单**时铺一次，不在每次渲染时算：否则用户改过的标题会被下一次渲染悄悄改回去。
    setPrTitle(opening.title)
    setPrBody(opening.body)
  }

  function closePrForm(): void {
    setPrPlan(null)
    setPrUrl(null)
    prReadiness.reset()
  }

  /**
   * 送出 PR。token 与 eligibility 都取自 {@link prPlan}——那一次读出来的同一份，不在这里重算。
   *
   * `current` 也来自计划而不是「现在的 branch/base」：意图守卫要比的是**这次点击瞄准的**那对与
   * 落地时的那对，两侧都从现在取值等于让它自己跟自己比，那道守卫就成了恒真。
   */
  async function submitPr(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    if (prSubmitting || !prPlan || prPlan.kind !== 'ready' || !prTitle.trim()) return
    setPrSubmitting(true)
    setActionError(null)
    try {
      const result = await createPullRequest({
        workspaceId: workspace.id,
        title: prTitle.trim(),
        body: prBody,
        token: prPlan.token,
        current: prPlan.current,
        eligibility: prPlan.eligibility
      })
      if (result.kind === 'created') {
        // 成功才清表单。拒绝或失败时标题和正文留着——一次网络抖动不该吃掉用户写的东西。
        setPrUrl(result.url)
        setPrPlan(null)
        setPrTitle('')
        setPrBody('')
        prReadiness.reset()
      } else {
        setActionError(result.kind === 'refused' ? result.reason : result.message)
      }
    } finally {
      setPrSubmitting(false)
    }
  }

  function changeRow(change: GitFileChange, canStage: boolean) {
    const name = change.path.split('/').pop() || change.path
    const dir = change.path.slice(0, change.path.length - name.length)
    const selected = canStage && active && armedDiscard?.change === change && !armedDiscard.error
    const armed = selected ? armedDiscard.review : undefined
    const checking = selected && !armed
    // 这一行的两个坐标系。`change.path` 是 porcelain 的坐标（仓库根相对），三个写动词就要这一个；
    // 而打开 diff 走的是编辑器那条路（openFile / 文档键 / 页签身份），要的是 workspace 相对。
    // 仓库根 == workspace 时两者逐字相同，所以此前混用不报错也不显形——它静默打开仓库里另一处
    // 的同名文件（#761）。转换只此一次，且 null 是必须处理的答案而不是异常：`status` 是整仓的，
    // 子目录 workspace 会正常列出自己子树之外的改动，那些行在这个编辑器里根本没有可打开的对象。
    const documentPath = repo ? workspaceRelativeGitPath(change.path, repo.repoRelativePrefix) : null
    // 一次取值，图标的 title 与状态列共用。此前这里是两次调用同一个本地 `changeLabel`——同一个事实
    // 算两遍，且那个本地实现只读一列，把 `AA`/`DD`/`AU`/`DU` 四种冲突说成 Added/Deleted（#746）。
    // 分类现在归 gitChangeLabel（读两列），这一行只负责放到哪儿去。
    const label = gitChangeLabel(change)
    return (
      <div className={`change-row change-row--${change.untracked ? 'untracked' : change.staged ? 'staged' : 'unstaged'}`} key={`${change.staged ? 'S' : 'W'}:${change.path}`} aria-busy={checking || busyPath === change.path || undefined}>
        <span className="change-row__icon" title={label}>
          {change.untracked ? <ThemeActionCreateFileIcon size={12} /> : <ThemeFileDiffIcon size={12} />}
        </span>
        {/*
          子树外的改动画成不可点的静态行，而不是一个点下去会报错的按钮：可操作的外观本身就是承诺。
          它仍然**列出来**——那是这个仓库里真实的改动，暂存/提交都照旧对它有效，只有「在这个
          workspace 的编辑器里打开」这一件事做不到。
        */}
        {documentPath === null ? (
          <span
            className="change-row__identity"
            title={`${change.path} is outside this workspace — stage or commit it here, but it cannot be opened in this editor`}
          >
            <strong>{name}</strong>
            {dir ? <small>{dir}</small> : null}
          </span>
        ) : (
          <button
            type="button"
            className="change-row__identity change-row__identity--button"
            title={`Open diff for ${change.path}`}
            onClick={() => void openChangeDiff(documentPath)}
          >
            <strong>{name}</strong>
            {dir ? <small>{dir}</small> : null}
          </button>
        )}
        <span className="change-row__state" title={label} aria-label={label}>{CHANGE_MARK[gitChangeClass(change)]}</span>
        {/*
          两个按钮包在一个容器里，而不是直接做 `.change-row` 网格的第 4、5 个孩子：那个网格是四列的，
          第 5 个孩子会折到第二行去。列数与「一行有几个按钮」是两件事，容器让它们不必联动。
        */}
        <span className="change-row__actions">
          {/*
            丢弃只在**未暂存**那一族给：已暂存的行先退回暂存区，再决定要不要丢。武装态换措辞，
            让「再点一次就真的删了」看得出来——武装本身若无可见差别，两步就只是多点一次而不是一道闸。
          */}
          {canStage ? (
            <button
              type="button"
              className={`icon-button change-row__discard${armed ? ' change-row__discard--armed' : ''}`}
              aria-label={armed ? `Confirm ${change.untracked ? 'delete untracked file' : 'discard'} ${change.path}`
                : checking ? `Checking ${change.path}` : `Discard ${change.path}`}
              title={armed
                ? change.untracked
                  ? 'Click again to delete this untracked file from disk — this cannot be undone'
                  : 'Click again to throw away these changes — this cannot be undone'
                : 'Discard changes'}
              disabled={busyPath !== null || checking}
              onClick={() => void discardFile(change, armed)}
              onKeyDown={event => {
                if (armed && event.key === 'Escape') { event.stopPropagation(); setArmedDiscard(null) }
              }}
            >
              {checking ? <ThemeStatusLoadingIcon animation="spin" size={12} /> : armed ? change.untracked ? 'Delete file' : 'Discard' : change.untracked ? <ThemeActionRemoveIcon size={12} /> : <ThemeGitDiscardIcon size={12} />}
            </button>
          ) : null}
          {selected ? (
            <button type="button" className="icon-button change-row__cancel" aria-label="Cancel discard"
              title="Cancel" onClick={() => setArmedDiscard(null)}><SemanticIcon name="action.cancel" size={12} /></button>
          ) : canStage ? (
            <IconButton
              type="button"
              className="change-row__stage"
              aria-label={`Stage ${change.path}`}
              title="Stage file"
              disabled={busyPath !== null}
              onClick={() => void stageFile(change)}
            >
              {busyPath === change.path ? <ThemeStatusLoadingIcon animation="spin" size={12} /> : <ThemeGitStageIcon size={12} />}
            </IconButton>
          ) : (
            <IconButton
              type="button"
              className="change-row__unstage"
              aria-label={`Unstage ${change.path}`}
              title="Unstage file"
              disabled={busyPath !== null}
              onClick={() => void unstageFile(change)}
            >
              {busyPath === change.path ? <ThemeStatusLoadingIcon animation="spin" size={12} /> : <ThemeGitUnstageIcon size={12} />}
            </IconButton>
          )}
        </span>
      </div>
    )
  }

  /** 一个远端动作按钮。三个只差动词与图标，所以由同一处产出——分别手写三遍必然漂移出第三种说法。 */
  function remoteButton(verb: GitRemoteVerb, icon: ReactNode, label: string) {
    return (
      <button
        type="button"
        className="icon-button changes-remote__action"
        aria-label={label}
        title={label}
        disabled={busyRemote !== null}
        onClick={() => void runRemote(verb)}
      >
        {busyRemote === verb ? <ThemeStatusLoadingIcon animation="spin" size={13} /> : icon}<span>{verb === 'fetch' ? 'Fetch' : verb === 'pull' ? 'Pull' : 'Push'}</span>
      </button>
    )
  }

  async function openChangeDiff(path: string): Promise<void> {
    const state = useAppStore.getState()
    const display = state.config?.workspaces.find(value => value.id === state.activeWorkspaceId)
    if (display) {
      const context = workspaceZoneContext(state, display)
      if (context.selectedZoneId && context.resource?.id === workspace.id && context.resource.hostId === workspace.hostId && context.resource.path === workspace.path) {
        await openWorkspaceZoneFile(display, path, 'diff')
        return
      }
      if (state.workbenchSpaceSelection?.zoneId) {
        setActionError('The original Changes resource is no longer the selected Zone. Its data is retained; open Changes in the intended Zone before opening this diff.')
        return
      }
    }
    await openFileDiff(path, workspace.id)
  }

  return (
    <section className="branches-panel changes-panel">
      <header className="branches-header branches-header--tools" aria-label="Change actions">
        <span className="source-control-count" aria-label="Changed file count">{count !== undefined ? `${count} ${count === 1 ? 'file' : 'files'}` : loading ? 'Checking changes…' : loadError ? 'Changes unavailable' : status?.kind === 'not-a-git-repository' ? 'No Git repository' : 'Changes unknown'}</span>
        <button type="button" title="Refresh changes" onClick={() => void refresh()} disabled={loading}>
          {loading ? <ThemeStatusLoadingIcon animation="spin" size={13} /> : <ThemeActionRefreshIcon size={13} />}
        </button>
      </header>
      {repo ? (
        <div className="changes-repository-context">
          <ThemeObjectRepositoryIcon size={11} />
          <span>{repo.branch ?? 'Detached HEAD'}</span>
          <div className="changes-remote">
            {remoteButton('fetch', <ThemeGitFetchIcon size={12} />, 'Fetch from remote')}
            {remoteButton('pull', <GitPullIcon size={12} />, 'Pull from remote')}
            {remoteButton('push', <GitPushIcon size={12} />, 'Push to remote')}
            {/*
              开 PR 挨着 push，因为它就是 push 之后那一步。它不共用 remoteButton：那三个动词的忙态与
              失败分类是同一族（见 describeGitRemote），而这一个的结果是一个表单，不是一次回执。
            */}
            <IconButton
              type="button"
              className="changes-remote__action"
              aria-label="Open a pull request"
              title="Open a pull request"
              disabled={prReadiness.loading || prSubmitting}
              onClick={() => void openPrForm()}
            >
              {prReadiness.loading
                ? <ThemeStatusLoadingIcon animation="spin" size={12} />
                : <ThemeGitPullRequestIcon size={12} />}
            </IconButton>
          </div>
        </div>
      ) : null}
      <div className="branches-scroll">
        {staged.length > 0 ? (
          <div className="branch-group"><span>Staged</span>{staged.map((change) => changeRow(change, false))}</div>
        ) : null}
        {unstaged.length > 0 ? (
          <div className="branch-group"><span>Changes</span>{unstaged.map((change) => changeRow(change, true))}</div>
        ) : null}
        {!loading && repo && repo.changes.length === 0 ? (
          <div className="branches-empty"><strong>No changes</strong><span>The working tree is clean.</span></div>
        ) : null}
        {!loading && status?.kind === 'not-a-git-repository' ? (
          <div className="branches-empty"><strong>Not a Git repository</strong><span>This workspace is not linked to a Git repository.</span></div>
        ) : null}
        {!loading && loadError && !status ? (
          <div className="branches-empty branches-empty--error"><strong>Changes unavailable</strong><span>{loadError}</span><button className="small-button" onClick={() => void refresh()}>Retry</button></div>
        ) : null}
      </div>
      {/*
        回执与失败是两个面，所以是两个元素而不是一个带 kind 的横幅：`role="status"` 不抢焦点（远端成功
        没什么要处理的），`role="alert"` 抢（失败那 5 类每一类都有下一步）。同一个元素两种 role 就得
        在渲染期再判一次成败，而那个判断已经在 describeGitRemote 里做过了。
      */}
      {actionNotice ? <div className="branches-inline-notice" role="status">{actionNotice}</div> : null}
      {actionError ? <div className="branches-inline-error" role="alert">{actionError}</div> : null}
      {armedDiscard?.error ? <div className="branches-inline-error" role="alert">{armedDiscard.error}</div> : null}
      {/*
        readiness 自己的失败面。与 actionError 分开：那是「动作失败了」，这是「连能不能开都没问出来」，
        下一步不同（重试一次读 vs 看 gh 说了什么）。
      */}
      {prReadiness.error ? <div className="branches-inline-error" role="alert">{prReadiness.error}</div> : null}
      {/*
        读完之后的那一整片（阻塞清单 / 表单 / 回执）抽成了一个**无 hook** 的组件。它不做任何决定——
        哪个分支、哪个 base、阶梯放没放行、送出去什么，全在 prPlan 里定完了。抽出去的第二个理由更要紧：
        本仓没有 DOM 测试环境，renderToStaticMarkup 只渲染初始 state，所以这些分支留在这里就只能靠源码
        文本断言守——而这一族在本仓已经反复放过真缺陷。作为纯函数它可以被逐个 plan 形状调用。
      */}
      <PrLaunchSurface
        plan={prPlan}
        createdUrl={prUrl}
        title={prTitle}
        body={prBody}
        submitting={prSubmitting}
        onTitleChange={setPrTitle}
        onBodyChange={setPrBody}
        onDismiss={closePrForm}
        onSubmit={(event) => void submitPr(event)}
        onOpenCreated={(url) => {
          // 走 `api.ui.openExternal` 而不是裸 <a href>：渲染层没有外部导航权，裸链接在这个宿主里要么
          // 什么都不发生要么把整个应用导航走。不走 store 的 openHttpLink——那个的 destination 族是给
          // 终端链接用的（开进 Tab/Region 需要 tabId+regionId 出处，这个面板没有也不该有）。
          void api.ui.openExternal(url).catch((cause) => setActionError(presentError(cause)))
        }}
      />
      {repo ? (
        <form className="commit-box" onSubmit={(event) => void commit(event)}>
          <ComposerTextarea
            className="commit-box__message"
            placeholder={staged.length > 0 ? 'Commit message' : 'Stage a file to commit'}
            value={commitMessage}
            spellCheck={false}
            rows={2}
            disabled={staged.length === 0 || committing}
            onValueChange={setCommitMessage}
          />
          <Button
            type="submit"
            variant="primary" className="commit-box__submit"
            disabled={staged.length === 0 || !commitMessage.trim() || committing}
          >
            {committing ? <ThemeStatusLoadingIcon animation="spin" size={12} /> : <ThemeGitCommitIcon size={13} />}
            {committing ? 'Committing…' : `Commit ${staged.length > 0 ? `(${staged.length})` : ''}`.trim()}
          </Button>
        </form>
      ) : null}
    </section>
  )
}
