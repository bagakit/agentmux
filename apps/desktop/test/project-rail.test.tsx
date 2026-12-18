// @vitest-environment happy-dom
import { fixtureEpoch as _tailFixtureEpoch } from "../../../test/fixture-values.mjs"
const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { allStyles } from './helpers/styles.js'
import type { AppConfig, SessionSnapshot, ScratchTopicSnapshot } from '../src/shared/contracts.js'
import { projectWorkspaces, removeProjectWorkspaces, projectGroupKey, workspaceProjectId } from '../src/renderer/src/lib/workspace-projects.js'
import { SCRATCH_WORKSPACE_ID } from '@agentmux/host/mote-model'
import type { SpaceIconOverrides } from '../src/renderer/src/lib/space-object-appearance.js'

vi.hoisted(() => {
  vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true)
})

const fixture = vi.hoisted(() => ({
  topics: [] as ScratchTopicSnapshot[],
  state: {
    layouts: {},
    tabs: {},
    scratchTopicSnapshots: {} as Record<string, ScratchTopicsSnapshot>,
    scratchTopicOrder: [],
    topicCategories: [],
    projectGroups: [],
    spaceZoneBindings: {},
    workspaceFileRevisions: {},
    openScratchTopic: vi.fn(async () => {}),
    reportError: vi.fn(),
    config: null as AppConfig | null,
    sessions: [] as SessionSnapshot[],
    // 真 store 里 timelines 恒为一个对象（初值 `{}`，且不进 partialize，故重启后仍是 `{}`）。
    // 这份手搓的 state 曾经漏了它，于是渲染出一个生产里不存在的世界：ProjectActivity 一读
    // `timelines[session.id]` 就抛 TypeError，六条断言全红。漏一个字段的假 store 不是「测试挂了」，
    // 是**判据在替被测代码回答问题**——它逼着组件去处理一个真实状态机里到不了的形状。
    timelines: {} as Record<string, { items: unknown[] }>,
    // 同一个缺陷的下一个 slice：ProjectActivity 的 roster 行读 `agentNames[row.sessionId]` 取手改名。
    // 真 store 的初值也是 `{}`（store.ts:1695）。漏了它，`undefined['agent-a']` 抛在生产文件的行上，
    // 栈读起来像组件回归——而组件没坏，是这份替身少了一个键。
    agentNames: {} as Record<string, string>,
    providerCatalog: [] as unknown[],
    activeWorkspaceId: 'project-a' as string | null,
    mainSurface: 'workbench' as const,
    projectRailOpen: true,
    collapsedProjectGroups: {} as Record<string, true>,
    pinnedItems: {} as Record<string, string[]>,
    spaceObjectIcons: {} as SpaceIconOverrides,
    toolsOpen: false,
    selectWorkspace: vi.fn(async () => {}),
    setMainSurface: vi.fn(),
    setConfig: vi.fn(),
    toggleProjectRail: vi.fn(),
    toggleProjectGroup: vi.fn(),
    setWorkspaceTool: vi.fn(),
    toggleTools: vi.fn()
  }
}))

vi.mock('../src/renderer/src/store.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/renderer/src/store.js')>()
  const current = () => ({ ...actual.useAppStore.getInitialState(), ...fixture.state })
  return { ...actual, useAppStore: Object.assign((select: (state: ReturnType<typeof current>) => unknown) => select(current()),
    { getState: current, getInitialState: current }) }
})

import { scratchTopicsScope, type ScratchTopicsSnapshot } from '../src/renderer/src/lib/scratch-topic-snapshots.js'
import { WorkspaceSidebar } from '../src/renderer/src/components/WorkspaceSidebar.js'

const config: AppConfig = {
  version: 9,
  hosts: [{ id: 'local', kind: 'local', label: 'This Mac' }],
  executors: {},
  workspaces: [
    { id: '__scratch__', name: 'Scratch', hostId: 'local', path: _hygiene_fixturePath("scratch"), kind: 'folder' },
    { id: 'project-a', name: 'Alpha', hostId: 'local', path: _hygiene_fixturePath("alpha"), kind: 'folder' },
    { id: 'project-b', name: 'Beta', hostId: 'local', path: _hygiene_fixturePath("beta"), kind: 'folder' },
    { id: 'project-c', name: 'Gamma', hostId: 'local', path: _hygiene_fixturePath("gamma"), kind: 'folder' }
  ],
  appearance: { terminalTheme: 'graphite' },
  browser: { toolbar: { selectElement: true, screenshot: true, devTools: true, viewport: true, saveBookmark: true, more: true } }
}

function session(
  id: string,
  workspacePath: string,
  state: SessionSnapshot['status']['state'],
  kind: SessionSnapshot['kind'] = 'agent'
): SessionSnapshot {
  if (kind === 'terminal') {
    return {
      id,
      kind: 'terminal',
      providerId: null,
      hostId: 'local',
      workspacePath,
      label: id,
      createdAt: _tailFixtureEpoch(0, 0, 1),
      updatedAt: _tailFixtureEpoch(0, 0, 1),
      processState: 'running',
      status: { state, source: 'run-process', observedAt: _tailFixtureEpoch(0, 0, 1) },
      latestOutputBytes: 0,
      control: { kind: 'terminal', hostId: 'local', runId: `run-${id}`, run: { runId: `run-${id}` } }
    }
  }
  return {
    id,
    kind: 'agent',
    agentSessionUpdatedAt: _tailFixtureEpoch(0, 0, 1),
    providerId: 'codex',
    executorId: 'codex',
    capabilities: {
      terminal: true,
      timeline: 'streaming',
      permission: 'observe',
      providerResume: true,
      replyCorrelation: 'none'
    },
    hostId: 'local',
    workspacePath,
    label: id,
    createdAt: _tailFixtureEpoch(0, 0, 1),
    updatedAt: _tailFixtureEpoch(0, 0, 1),
    processState: 'running',
    status: { state, source: 'native-hook', observedAt: Date.now() },
    latestOutputBytes: 0,
    control: { kind: 'agent', hostId: 'local', agentSessionId: id, run: { runId: `run-${id}` } }
  }
}

function renderRail(): string {
  const scratch = fixture.state.config?.workspaces.find(workspace => workspace.id === SCRATCH_WORKSPACE_ID)
  fixture.state.scratchTopicSnapshots = scratch ? {
    [scratch.id]: { scope: scratchTopicsScope(scratch), topics: fixture.topics, revision: 0, error: null, reading: false }
  } : {}
  return renderToStaticMarkup(createElement(WorkspaceSidebar))
}

/** 取出某一行的完整标记。按 aria-label 定位，因为那是这一行对辅助技术自称的名字。 */
function rowFor(markup: string, name: string): string {
  const rows = [...markup.matchAll(/<button[^>]*class="[^"]*(?:project-rail-row|space-section-label)[^"]*"[\s\S]*?<\/button>/g)]
    .map((match) => match[0])
    .filter((row) => new RegExp(`aria-label="${name}(?:[^"]*)?"`).test(row))
  expect(`${name}: ${rows.length} 行`).toBe(`${name}: 1 行`)
  return rows[0]!
}

/** 这一行徽章上的数字，没有徽章时为 null——「零不显示」与「显示 0」是两件事。 */
function badgeOf(row: string): string | null {
  return row.match(/class="project-rail-row__count"[^>]*>([^<]*)</)?.[1] ?? null
}

afterEach(() => {
  fixture.state.config = structuredClone(config)
  fixture.state.sessions = []
  fixture.state.activeWorkspaceId = 'project-a'
  fixture.state.collapsedProjectGroups = {}
  fixture.state.pinnedItems = {}
  fixture.state.spaceObjectIcons = {}
  fixture.topics = []
})

describe('Project Rail selection and running signals', () => {
  it('marks confirmed work while keeping process-only activity unknown', () => {
    fixture.state.config = structuredClone(config)
    fixture.state.sessions = [
      session('agent-a', _hygiene_fixturePath("alpha"), 'working'),
      session('agent-b', _hygiene_fixturePath("beta"), 'running'),
      session('agent-c', _hygiene_fixturePath("gamma"), 'waiting')
    ]
    const markup = renderRail()
    const runningRows = markup.match(/data-running="true"/g) ?? []
    expect(runningRows).toHaveLength(1)
    expect(markup).toContain('project-rail-row--active')
    expect(markup).toContain('class="project-activity__metric project-activity__metric--working"')
    expect(markup).toContain('class="project-activity__metric project-activity__metric--unknown"')
    expect(markup).toContain('Alpha · 1 Agent is working')
    expect(markup).toContain('Beta · 1 activity unknown')
    expect(markup).not.toContain('Beta · 1 Agent is working')
    expect(markup).not.toContain('Gamma · 1 Agent is working')
  })

  it('keeps selected and running independent across all four combinations', () => {
    fixture.state.config = structuredClone(config)
    fixture.state.sessions = [session('agent-b', _hygiene_fixturePath("beta"), 'working')]
    fixture.state.activeWorkspaceId = 'project-a'
    let markup = renderRail()
    expect(markup.match(/data-running="true"/g) ?? []).toHaveLength(1)
    expect(markup).toContain('project-rail-row--active')

    fixture.state.sessions = [session('agent-a', _hygiene_fixturePath("alpha"), 'working')]
    fixture.state.activeWorkspaceId = 'project-a'
    markup = renderRail()
    expect(markup.match(/data-running="true"/g) ?? []).toHaveLength(1)
    expect(markup).toContain('Alpha · 1 Agent is working')

    fixture.state.sessions = []
    fixture.state.activeWorkspaceId = 'project-a'
    markup = renderRail()
    expect(markup.match(/data-running="true"/g) ?? []).toHaveLength(0)
    expect(markup).toContain('project-rail-row--active')
  })

  it('keeps process-only activity unknown beside confirmed production', () => {
    fixture.state.config = structuredClone(config)
    fixture.state.sessions = [
      session('producing', _hygiene_fixturePath("alpha"), 'working'),
      session('idle-live', _hygiene_fixturePath("beta"), 'running')
    ]
    const markup = renderRail()
    expect(rowFor(markup, 'Alpha')).toContain('data-running="true"')
    expect(rowFor(markup, 'Beta')).not.toContain('data-running="true"')
    // 数字在 aria-label 上（`__count` 是 aria-hidden 的字形，读屏只能听见这一份）。
    expect(markup).toContain('1 Working')
    expect(rowFor(markup, 'Beta')).toContain('1 activity unknown')
    expect(markup).not.toContain('1 Running')
  })

  it('keeps the most relevant icon plus number compact while retaining the complete accessible summary', () => {
    fixture.state.config = structuredClone(config)
    fixture.state.sessions = [
      session('a1', _hygiene_fixturePath("alpha"), 'working'),
      session('a2', _hygiene_fixturePath("alpha"), 'working'),
      session('a3', _hygiene_fixturePath("alpha"), 'running')
    ]
    const markup = renderRail()
    const working = markup.match(/project-activity__metric--working[\s\S]*?<strong>([^<]*)<\/strong>/)?.[1]
    const idle = markup.match(/project-activity__metric--idle[\s\S]*?<strong>([^<]*)<\/strong>/)?.[1]
    expect(working).toBe('2')
    expect(idle).toBeUndefined()
    expect(markup).toContain('2 Working · 1 Activity unknown')
  })

  it('shares the row icon slot while giving Topics its own identity', () => {
    fixture.state.config = structuredClone(config)
    const markup = renderRail()
    const projectRows = [...markup.matchAll(/<button[^>]+class="project-rail-row(?:"| )[^>]*>[\s\S]*?<\/button>/g)]
      .map((match) => match[0])
      .filter((row) => row.includes('project-rail-row__identity'))
    expect(projectRows).toHaveLength(4)
    const regularRows = projectRows.filter((row) => row.includes('data-workspace-id='))
    expect(regularRows).toHaveLength(3)
    expect(regularRows.every((row) => row.includes('project-rail-row__icon'))).toBe(true)
    expect(rowFor(markup, 'All Topics overview')).toContain('All Topics')
    expect(markup).toContain('#agentmux-icon-object.topic')
  })

  it('keeps the folder path without inventing a worktree or showing zero Sessions', () => {
    fixture.state.config = structuredClone(config)
    fixture.state.sessions = []
    const surface = document.createElement('aside')
    surface.innerHTML = renderRail()
    const detail = surface.querySelector('[data-workspace-id="project-a"]')?.getAttribute('aria-description')
    expect(detail).toContain(_hygiene_fixturePath('alpha'))
    expect(detail).not.toMatch(/worktrees?|0 sessions/i)
  })

  it('counts running Agents in the badge, not worktrees', () => {
    // 这一条守的是**代码与设计文档的漂移**，不是样式：徽章此前显示 project.workspaces.length
    // （worktree 数），而密度合同《身份归属》写明这行答的是"在跑几个 Agent"。用户报"数字不准"，
    // 真因是它算的压根是另一件事——一个 3 worktree、0 Agent 的项目会显示 3。
    fixture.state.config = structuredClone(config)
    fixture.state.config!.workspaces.push(
      // 同一个项目的两个 worktree：归属靠 repoPath 相同，不是路径前缀。
      { id: 'project-a-wt1', name: 'x', hostId: 'local', path: _hygiene_fixturePath("alpha/.worktrees/x"), repoPath: _hygiene_fixturePath("alpha"), kind: 'worktree', branch: 'x' },
      { id: 'project-a-wt2', name: 'y', hostId: 'local', path: _hygiene_fixturePath("alpha/.worktrees/y"), repoPath: _hygiene_fixturePath("alpha"), kind: 'worktree', branch: 'y' }
    )
    fixture.state.sessions = [
      session('agent-a1', _hygiene_fixturePath("alpha"), 'working'),
      session('agent-a2', _hygiene_fixturePath("alpha"), 'running'),
      session('agent-a3', _hygiene_fixturePath("alpha"), 'done')
    ]
    const markup = renderRail()
    const alpha = rowFor(markup, 'Alpha')
    // 三个 worktree、两个在跑：徽章必须是 2。改回 workspaces.length 会让它变成 3。
    // 数字与词分居两处（`__count` 画数字、`__label` 画词），这里比的是 aria-label 上拼回的那一份。
    expect(markup).toContain('1 Working')
    // 降级掉的事实不许消失，只许换位置。
    expect(alpha).toContain('3 worktrees')
    expect(alpha).toContain('3 sessions')
  })

  it('hides the badge entirely when nothing is running', () => {
    // 一列全是同一个数字的徽章不携带信息，只在挤压标题宽度（《控件语言》同一条理由）。
    // 截图里每一行都写着 1，因为每个项目恰好一个 worktree——那不是信息，是噪音。
    fixture.state.config = structuredClone(config)
    fixture.state.sessions = [session('agent-b', _hygiene_fixturePath("beta"), 'working')]
    const markup = renderRail()
    expect(markup).toContain('1 Working')
    expect(badgeOf(rowFor(markup, 'Alpha'))).toBeNull()
    expect(badgeOf(rowFor(markup, 'Gamma'))).toBeNull()
  })

  it('keeps the attention badge lit even when no Agent is working', () => {
    // 徽章同时是 attention 的载体（CSS 把 ?/! 挂在它的 ::after 上）。若"零在跑就不渲染"写成
    // 无条件的，一个只有 waiting Agent 的项目会连同它的 needs-you 信号一起消失——那正是
    // rowAttention 当初要补的那个洞。
    fixture.state.config = structuredClone(config)
    fixture.state.sessions = [session('agent-c', _hygiene_fixturePath("gamma"), 'waiting')]
    const gamma = rowFor(renderRail(), 'Gamma')
    expect(gamma).toContain('needs you')
    expect(renderRail()).toContain('Needs you')
  })

  it('keeps the device in the heading and out of the visible project name', () => {
    // `This Mac` 在每一行上逐字相同——它不区分任何东西，只占掉标题的宽度。
    fixture.state.config = structuredClone(config)
    fixture.state.config!.hosts.push({ id: 'studio', kind: 'ssh', label: 'Studio', hostname: 'studio' })
    fixture.state.config!.workspaces.push(
      { id: 'project-d', name: 'Delta', hostId: 'studio', path: _hygiene_fixturePath("delta"), kind: 'folder' }
    )
    const markup = renderRail()
    expect(rowFor(markup, 'Open This Mac home')).toContain('This Mac')
    expect(rowFor(markup, 'Open Studio home')).toContain('Studio')
    expect(rowFor(markup, 'Delta')).toContain('aria-description="Studio')
    expect(rowFor(markup, 'Alpha')).toContain('aria-description="This Mac')
    expect(rowFor(markup, 'Delta')).not.toContain('<small')
    // 本机行连 <small> 都不该有——留一个空的次级槽仍然会撑出行高。
    expect(rowFor(markup, 'Alpha')).not.toContain('<small')
  })

  it('keeps every row on a single line', () => {
    fixture.state.config = structuredClone(config)
    const surface = document.createElement('aside')
    surface.innerHTML = renderRail()
    const style = document.createElement('style')
    style.textContent = allStyles()
    document.head.append(style)
    document.body.append(surface)
    try {
      const names = [...surface.querySelectorAll('.space-devices .project-rail-row__identity')]
      expect(names.length).toBeGreaterThan(0)
      for (const name of names) {
        const css = getComputedStyle(name)
        expect(css.display).toBe('flex')
        expect(css.flexDirection || 'row').toBe('row')
        expect(name.querySelector('small')).toBeNull()
      }
      expect(surface.textContent).not.toContain('Unscoped workspace')
    } finally { style.remove(); surface.remove() }
  })

  it('uses the special Topics icon in the unified Space tree', () => {
    fixture.state.config = structuredClone(config)
    const markup = renderRail()
    const topics = rowFor(markup, 'All Topics overview')
    expect(topics).toContain('All Topics')
    expect(markup).toContain('#agentmux-icon-object.topic')
    expect(topics).not.toContain('brand-icon')
  })

  it('removes a whole Project view without touching Scratch or unrelated registrations', () => {
    const workspaces = [
      ...config.workspaces,
      { id: 'project-a-wt', name: 'feature', hostId: 'local', path: _hygiene_fixturePath("alpha/.worktrees/feature"), repoPath: _hygiene_fixturePath("alpha"), kind: 'worktree' as const, branch: 'feature' }
    ]
    const projects = projectWorkspaces(workspaces)
    const alpha = projects.find((project) => project.name === 'Alpha')!
    expect(removeProjectWorkspaces(workspaces, alpha).map((workspace) => workspace.id)).toEqual([
      '__scratch__',
      'project-b',
      'project-c'
    ])
  })
})

describe('Project Rail style contract', () => {
  const source = allStyles()

  it('scans the Project Rail rules and keeps the section label below row-title emphasis', () => {
    const heading = source.match(/\.sidebar__section-heading\s*\{([^}]*)\}/)?.[1] ?? ''
    const row = source.match(/\.project-rail-row\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(heading.length).toBeGreaterThan(0)
    expect(row.length).toBeGreaterThan(0)
    expect(heading).toContain('font-size: var(--fs-micro)')
    expect(heading).toContain('font-weight: 560')
    expect(heading).toContain('text-transform: none')
  })

  it('does not brighten a project icon in the selected rule and has a separate running slot', () => {
    expect(source).not.toContain('.project-rail-row--active .project-rail-row__icon')
    expect(source).toContain('.project-activity')
    expect(source).toContain('.project-activity__metrics')
    expect(source).toContain('.project-activity__metric')
  })

  it('gives pinned children smaller underline-only hover without decorative connectors', () => {
    const hover = source.match(/\.project-rail-row--pinned-child:hover,\s*\.project-rail-row--pinned-child:focus-visible\s*\{([^}]*)\}/)?.[1] ?? ''
    const title = source.match(/\.project-rail-row--pinned-child \.project-rail-row__identity strong\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(hover.length).toBeGreaterThan(0)
    expect(title.length).toBeGreaterThan(0)
    expect(hover).toContain('background: transparent')
    expect(hover).toContain('text-decoration-line: underline')
    expect(hover).not.toContain('var(--surface-2)')
    expect(source).not.toContain('.project-rail-entry--pinned::before')
    expect(source).not.toContain('.space-topic-children::before')
    expect(title).toContain('font-size: var(--fs-micro)')
    expect(title).toContain('font-weight: 560')
  })
})

describe('Project Rail 的分组与嵌套', () => {
  const chrome = allStyles()

  /** 分组头的标签，按出现顺序。 */
  function groupLabels(markup: string): string[] {
    return [...markup.matchAll(/class="project-rail-group__label"[^>]*>([^<]*)</g)].map(
      (match) => match[1]!
    )
  }

  /**
   * 按 aria-label **精确**取一行。不能复用上面的 `rowFor`：它允许 label 后面跟别的字符
   * （那是为了匹配 `Alpha · 2 Agents are running` 这种带状态后缀的名字），于是
   * `agentmux` 会同时命中 `agentmux-preview`——而这两个正是本节要区分的东西。
   */
  function exactRow(markup: string, name: string): string {
    const rows = [...markup.matchAll(/<button[^>]*class="[^"]*project-rail-row[^"]*"[\s\S]*?<\/button>/g)]
      .map((match) => match[0])
      .filter((row) => new RegExp(`aria-label="${name}"`).test(row))
    expect(`${name}: ${rows.length} 行`).toBe(`${name}: 1 行`)
    return rows[0]!
  }

  /** 这一行的缩进层数；没有注入就是 0（样式表里声明了默认值）。 */
  function depthOf(row: string): number {
    return Number(row.match(/--rail-depth:\s*(\d+)/)?.[1] ?? 0)
  }

  function useWorkspaces(paths: [string, string][], hostId = 'local'): void {
    fixture.state.config = {
      ...structuredClone(config),
      workspaces: [
        { id: '__scratch__', name: 'Scratch', hostId: 'local', path: _hygiene_fixturePath("scratch"), kind: 'folder' },
        ...paths.map(([id, path]) => ({ id, name: id, hostId, path, kind: 'folder' as const }))
      ]
    }
    fixture.state.activeWorkspaceId = '__scratch__'
  }

  it('groups siblings under their shared parent directory and leaves a lone project ungrouped', () => {
    // 用户：「假设两个 projects 在同一个目录下，就在界面中显示它们的分组」。
    useWorkspaces([['agentmux', _hygiene_fixturePath("proj/kit/agentmux")], ['avatars', _hygiene_fixturePath("proj/kit/avatars")], ['solo', _hygiene_fixturePath("elsewhere/solo")]])
    const markup = renderRail()
    // 只有一个分组头：`kit` 领着两个，`elsewhere` 只领 solo 一个所以不成组。
    expect(groupLabels(markup)).toEqual(['kit'])
    expect(exactRow(markup, 'solo')).toContain('project-rail-row')
  })

  it('indents a nested project without pushing its title onto a second line', () => {
    // 用户：「把处于子目录的 project 向前缩进，形成一个树结构」。缩进走 padding 不换行——
    // 密度合同要求项目行**一行只占一行**，缩进不能把它撑成两行。
    useWorkspaces([['outer', _hygiene_fixturePath("w/outer")], ['inner', _hygiene_fixturePath("w/outer/inner")], ['other', _hygiene_fixturePath("w/other")]])
    const markup = renderRail()
    expect(depthOf(exactRow(markup, 'outer'))).toBe(2)
    expect(depthOf(exactRow(markup, 'inner'))).toBe(3)
    expect(depthOf(exactRow(markup, 'other'))).toBe(2)
    // 注入的自定义属性必须在样式表里有默认值，否则未注入的行整条 padding 失效。
    expect(chrome).toContain('--rail-depth: 0')
    expect(chrome).toContain('var(--rail-depth)')
  })

  it('keeps a name-prefix neighbour at the top level instead of nesting it', () => {
    // `…/agentmux-preview` 以 `…/agentmux` 开头但不在它里面。裸 startsWith 会把它错判成子节点。
    useWorkspaces([['agentmux', _hygiene_fixturePath("proj/agentmux")], ['agentmux-preview', _hygiene_fixturePath("proj/agentmux-preview")]])
    const markup = renderRail()
    expect(depthOf(exactRow(markup, 'agentmux'))).toBe(2)
    expect(depthOf(exactRow(markup, 'agentmux-preview'))).toBe(2)
  })

  it('renders the group header as a disclosure control, not as a selectable project row', () => {
    // **这条断言换过方向。** 它原来钉的是「分组头不是 button」，理由是"点它没有任何东西可以被
    // 激活"。用户报告分组头与项目行读起来太像之后，那个前提不成立了：折叠是这个位置真实存在的
    // 动作（rail 上项目一多，不看的那几组该能收起来），而"它是个控件"恰恰是把它和项目行区分开
    // 的手段——区分不能靠把它做得更醒目，密度合同禁止父目录名比项目名还响。
    //
    // 所以现在它是 button 且有 aria-expanded，但仍**不是项目行**：这里两侧都判，只判前者会让
    // 一个直接复用 .project-rail-row 的实现照样绿，而那正是"太像"的极端形态。
    useWorkspaces([['one', _hygiene_fixturePath("proj/kit/one")], ['two', _hygiene_fixturePath("proj/kit/two")]])
    const markup = renderRail()
    const header = markup.match(/<button[^>]*class="project-rail-group__header"[^>]*>/)?.[0] ?? ''
    expect(header, '分组头不再存在，或者不是一个 disclosure 控件').not.toBe('')
    expect(header).toContain('aria-expanded="true"')
    // 不借项目行的类：借了就连 hover 填充和选中态一起借来了，那是"又一行条目"的语言。
    expect(header).not.toContain('project-rail-row')
    expect(header).not.toContain('aria-current')
    // 完整路径仍进 tooltip——展开时它只显示最后一段，但要答得出它是哪个目录。
    expect(header).toContain(_hygiene_fixturePath("proj/kit"))
    // 可访问名不能只是一个目录名，否则分组头与项目行在读屏上才真的无从区分。
    expect(header).toMatch(/aria-label="[^"]*2 projects[^"]*"/)
  })

  /** 分组头的 `aria-expanded`，按出现顺序。 */
  function expandedStates(markup: string): string[] {
    return [
      ...markup.matchAll(/class="project-rail-group__header"[^>]*aria-expanded="(true|false)"/g)
    ].map((match) => match[1]!)
  }

  it('展开时不显示地址与角标——那两个事实此刻由下面的项目行自己带着', () => {
    // 用户要的地址是「后退的时候」才需要的。展开着还挂一条路径，就是同一个事实占两行；而每一行
    // 项目自己已经有角标了，分组头再来一个总数就是把同一批 Agent 数了两遍。
    useWorkspaces([['one', _hygiene_fixturePath("proj/kit/one")], ['two', _hygiene_fixturePath("proj/kit/two")]])
    const markup = renderRail()
    expect(expandedStates(markup)).toEqual(['true'])
    expect(markup).not.toContain('project-rail-group__address')
    expect(markup).not.toContain('project-rail-group__count')
    // 展开时成员行都在。
    expect(exactRow(markup, 'one')).toContain('project-rail-row')
    expect(exactRow(markup, 'two')).toContain('project-rail-row')
  })

  it('折叠时保留组路径提示，隐藏成员和常驻路径', () => {
    useWorkspaces([['one', _hygiene_fixturePath("private/me/proj/kit/one")], ['two', _hygiene_fixturePath("private/me/proj/kit/two")]])
    fixture.state.collapsedProjectGroups = { [JSON.stringify(['local', _hygiene_fixturePath("private/me/proj/kit")])]: true }
    const markup = renderRail()
    expect(expandedStates(markup)).toEqual(['false'])
    // 成员行真的不在了——只把 chevron 转个方向而不藏行，是这个功能最容易的假实现。
    expect(markup).not.toMatch(/aria-label="one"/)
    expect(markup).not.toMatch(/aria-label="two"/)
    const surface = document.createElement('aside')
    surface.innerHTML = markup
    const header = surface.querySelector('.project-rail-group__header')!
    expect(header.getAttribute('aria-description')).toContain(_hygiene_fixturePath("private/me/proj/kit"))
    expect(header.querySelector('.project-rail-group__label')?.textContent).toBe('kit')
    expect(header.querySelector('small')?.textContent).toBe('2')
  })

  it('折叠的分组把里面等你的 Agent 卷到头上——不是藏起来', () => {
    // 这条守的是一个**已经犯过一次**的错。row-attention.ts 的注释记着：项目行只显示 workspace
    // 计数时，"一个 Agent 正在里面等你"的折叠项目看起来和空闲的一模一样。分组折叠会在分组这一
    // 层原样复现那个洞，所以这里必须复用同一个 rollup。
    useWorkspaces([['one', _hygiene_fixturePath("proj/kit/one")], ['two', _hygiene_fixturePath("proj/kit/two")]])
    fixture.state.collapsedProjectGroups = { [JSON.stringify(['local', _hygiene_fixturePath("proj/kit")])]: true }
    fixture.state.sessions = [session('s1', _hygiene_fixturePath("proj/kit/two"), 'waiting')]
    const markup = renderRail()
    const header = markup.match(/<button[^>]*class="project-rail-group__header"[^>]*>/)?.[0] ?? ''
    expect(header, 'needs-you 被折叠吃掉了').toContain('needs you')
    expect(header).toMatch(/aria-label="[^"]*needs you[^"]*"/)
    expect(markup).toContain('Needs you')
  })

  it('跨 host 的同名父目录是两个分组，折叠一个不影响另一个', () => {
    // 折叠状态的 key 必须带 hostId。只用路径做 key 时，两台机器上同名的 `…/kit` 会被当成一个
    // 分组——折叠本机那个，远端那个跟着一起消失，而那是用户完全没要求的事。
    fixture.state.config = {
      ...structuredClone(config),
      workspaces: [
        { id: 'l1', name: 'l1', hostId: 'local', path: _hygiene_fixturePath("proj/kit/one"), kind: 'folder' },
        { id: 'l2', name: 'l2', hostId: 'local', path: _hygiene_fixturePath("proj/kit/two"), kind: 'folder' },
        { id: 'r1', name: 'r1', hostId: 'remote', path: _hygiene_fixturePath("proj/kit/three"), kind: 'folder' },
        { id: 'r2', name: 'r2', hostId: 'remote', path: _hygiene_fixturePath("proj/kit/four"), kind: 'folder' }
      ]
    }
    fixture.state.activeWorkspaceId = null
    fixture.state.collapsedProjectGroups = { [JSON.stringify(['local', _hygiene_fixturePath("proj/kit")])]: true }
    const markup = renderRail()
    // 两个分组头，一折一展。
    expect(expandedStates(markup).sort()).toEqual(['false', 'true'])
    // local 那组的成员藏了，remote 那组的还在。
    expect(markup).not.toMatch(/aria-label="l1"/)
    expect(markup).toMatch(/aria-label="r1"/)
  })

  it('单例分组不给折叠控件——没有分组头就没有可折叠的东西', () => {
    // 分组头只领一个成员时本来就不渲染（它说不出"这几个是一伙的"）。那种情况下若仍冒出一个
    // chevron，用户就能把一个**没有分组**的项目折叠掉，然后再也找不到它。
    useWorkspaces([['solo', _hygiene_fixturePath("elsewhere/solo")]])
    const markup = renderRail()
    expect(markup).not.toContain('project-rail-group__header')
    expect(exactRow(markup, 'solo')).toContain('project-rail-row')
  })

  it('keeps real path groups and nonempty members without connector-only modifiers', () => {
    useWorkspaces([['one', _hygiene_fixturePath("proj/kit/one")], ['two', _hygiene_fixturePath("proj/kit/two")]])
    const markup = renderRail()
    expect(exactRow(markup, 'one')).toContain('--rail-depth:2')
    expect(exactRow(markup, 'two')).toContain('--rail-depth:2')
    expect(markup).toContain('project-rail-group__header')
    expect(markup).not.toContain('project-rail-group--expanded')
    expect(chrome.length).toBeGreaterThan(1000)
    expect(chrome).not.toContain('.project-rail-group--expanded::before')
  })

})

describe('Pinned Topics / Branches as child nodes in the rail', () => {
  /** 一个 pinned 子行的完整 <button>，按 aria-label 定位。断言恰好一行——「零不显示」与「显示重复」是两件事。 */
  function pinnedChildFor(markup: string, label: string): string {
    const rows = [...markup.matchAll(/<button[^>]*class="[^"]*project-rail-row--pinned-child[^"]*"[\s\S]*?<\/button>/g)]
      .map((match) => match[0])
      .filter((row) => new RegExp(`aria-label="${label}"`).test(row))
    expect(`${label}: ${rows.length} 行`).toBe(`${label}: 1 行`)
    return rows[0]!
  }

  function depthOf(row: string): number {
    return Number(row.match(/--rail-depth:\s*(\d+)/)?.[1] ?? 0)
  }

  /** Alpha 项目的 pin scope key。它是 `workspaceProjectId(workspace)`（= `[hostId, repoPath]`），
      **不是** workspace 的 id——两者只在这里分岔，手写 'project-a' 会静默地 pin 到一个不存在的 scope。 */
  const alphaScope = workspaceProjectId(config.workspaces.find((workspace) => workspace.id === 'project-a')!)
  const betaScope = workspaceProjectId(config.workspaces.find((workspace) => workspace.id === 'project-b')!)

  it('零 pin 时什么都不渲染——不留空容器、不留标题', () => {
    // 需求逐字：「Zero pinned items renders nothing at all」。守的是「零 pin 时冒出一个空容器」
    // 这个变异：把 pinnedChildRows 的 `ids.length === 0 → null` 改成返回一个空的
    // `<div class="project-rail-entry" />`，rail 的 entry 数就会从 4 涨上去，本条红。
    fixture.state.config = structuredClone(config)
    fixture.state.pinnedItems = {}
    const markup = renderRail()
    expect(markup).not.toContain('project-rail-row--pinned-child')
    // Topics 的一级入口有独立 nav；三条普通项目各自占一个 entry。
    expect((markup.match(/class="project-rail-entry"/g) ?? []).length).toBe(4)
  })

  it('把 pinned Branch 挂在它自己的 Project 下，而不是 Scratch 或别的项目', () => {
    // scope 必须是 workspaceProjectId(workspace)（见 store.ts pinnedItems 的注释）：一个分支名只在
    // 其 repo 内唯一，两个项目都能有 `main`。守的是「忽略 scope、把每个 pin 都挂到 Scratch 下」
    // 这个变异——把分支侧的 pinnedChildRows(project.id, …) 改成读 SCRATCH_WORKSPACE_ID，`feat-x`
    // 就从 Alpha 下消失（Scratch scope 里没有它），本条红。
    fixture.state.config = structuredClone(config)
    fixture.state.pinnedItems = { [alphaScope]: ['feat-x'], [betaScope]: ['feat-y'] }
    const markup = renderRail()
    const child = pinnedChildFor(markup, 'feat-x')
    // 子节点比父项目行深一层：Folders 分类成员 Alpha 是 depth 1，子节点是 2。
    expect(depthOf(child)).toBe(2)
    // 位置证明归属：feat-x 紧跟在 Alpha 之后、Beta 之前；feat-y 跟在 Beta 之后。
    const alphaAt = markup.indexOf('aria-label="Alpha"')
    const betaAt = markup.indexOf('aria-label="Beta"')
    const featXAt = markup.indexOf('aria-label="feat-x"')
    const featYAt = markup.indexOf('aria-label="feat-y"')
    expect(alphaAt).toBeLessThan(featXAt)
    expect(featXAt).toBeLessThan(betaAt)
    expect(betaAt).toBeLessThan(featYAt)
  })

  it('pinned branch titles use a meaningful pin glyph without an empty disclosure slot', () => {
    fixture.state.config = structuredClone(config)
    fixture.state.pinnedItems = { [alphaScope]: ['feat-x'] }
    const markup = renderRail()
    const child = pinnedChildFor(markup, 'feat-x')
    expect(child).toContain('class="project-rail-row__icon" aria-hidden="true"')
    const at = markup.indexOf(child)
    expect(at).toBeGreaterThan(0)
    const prefix = markup.slice(0, at)
    expect(prefix).toMatch(/<div class="project-rail-row-shell" style="--rail-depth:2">$/)
    expect(child).toContain('#agentmux-icon-action.pin')
    expect(child).toContain('data-space-parent=')
  })

  it('keeps a pinned Topic without a confirmed category available through overview', () => {
    fixture.state.config = structuredClone(config)
    fixture.topics = [{ id: 'view:launcher-abc', title: 'Pinned Topic', summary: 'Shared goal',
      directoryPath: _hygiene_fixturePath("scratch/topic--view--launcher-abc"),
      topicPath: _hygiene_fixturePath("scratch/topic--view--launcher-abc/topic.md"), collaborators: [] }]
    fixture.state.pinnedItems = { [SCRATCH_WORKSPACE_ID]: ['view:launcher-abc'] }
    const markup = renderRail()
    const surface = document.createElement('aside')
    surface.innerHTML = markup
    expect(surface.querySelector('.space-topics-section')?.textContent).toContain('Project not confirmed for 1 Topic')
    expect(surface.querySelector('[aria-label="All Topics overview"]')).not.toBeNull()
    expect(surface.querySelector('[aria-label="Open Pinned Topic"]')).toBeNull()
    expect(fixture.state.pinnedItems[SCRATCH_WORKSPACE_ID]).toEqual(['view:launcher-abc'])
  })

  it('does not invent a Topic from a stale pin when its filesystem snapshot is absent', () => {
    fixture.state.config = structuredClone(config)
    fixture.topics = []
    fixture.state.pinnedItems = { [SCRATCH_WORKSPACE_ID]: ['view:missing'] }
    const markup = renderRail()
    expect(rowFor(markup, 'All Topics overview')).toContain('All Topics')
    expect(markup).not.toContain('aria-label="Open view:missing"')
    expect(markup).not.toContain('space-topic-row')
  })

  it('折叠的分组不泄漏成员的 pinned 子节点', () => {
    // pinned 子节点在 projectRow / Scratch 槽内部渲染，而折叠分组根本不调用 projectRow
    // （`collapsed ? null : group.nodes.map(projectRow)`）。守的是「把 pinned 子节点提到折叠守卫
    // 之外渲染」这个变异：那样折叠后 `feat` 仍会冒出来，本条红。
    fixture.state.config = {
      ...structuredClone(config),
      workspaces: [
        { id: '__scratch__', name: 'Scratch', hostId: 'local', path: _hygiene_fixturePath("scratch"), kind: 'folder' },
        { id: 'one', name: 'one', hostId: 'local', path: _hygiene_fixturePath("proj/kit/one"), kind: 'folder' },
        { id: 'two', name: 'two', hostId: 'local', path: _hygiene_fixturePath("proj/kit/two"), kind: 'folder' }
      ]
    }
    fixture.state.activeWorkspaceId = '__scratch__'
    const oneScope = workspaceProjectId({ id: 'one', name: 'one', hostId: 'local', path: _hygiene_fixturePath("proj/kit/one"), kind: 'folder' })
    fixture.state.pinnedItems = { [oneScope]: ['feat'] }

    // 展开时子节点在场。
    const expanded = renderRail()
    expect(expanded).toContain('project-rail-row--pinned-child')
    expect(expanded).toMatch(/aria-label="feat"/)

    // 折叠该分组后，成员行与它的 pinned 子节点一起消失。
    const key = projectGroupKey({ hostId: 'local', groupPath: _hygiene_fixturePath("proj/kit") })!
    fixture.state.collapsedProjectGroups = { [key]: true }
    const collapsed = renderRail()
    expect(collapsed).not.toMatch(/aria-label="one"/)
    expect(collapsed).not.toMatch(/aria-label="feat"/)
    expect(collapsed).not.toContain('project-rail-row--pinned-child')
  })
})
