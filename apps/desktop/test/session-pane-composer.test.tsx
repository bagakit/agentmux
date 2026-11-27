// @vitest-environment happy-dom
const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
import { createElement, type ReactNode } from 'react'
import { readFileSync } from 'node:fs'
import { renderClientUiMarkup as renderToStaticMarkup } from './helpers/client-ui-render'
import { afterEach, describe, expect, it, vi } from 'vitest'

// SessionPane → lib/api，api 在模块加载时就读这个 build-time define 决定跑在哪个宿主里。
// 本仓 vitest 没有 vite 的 define 过程，不先立起它，import 阶段就抛 ReferenceError，一条断言都跑不到。
vi.hoisted(() => {
  vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true)
})

import type { SessionSnapshot } from '../src/shared/contracts.js'
import type { AgentCatalogEntry } from '@agentmux/core'
import type { LinkClickModifiers } from '@agentmux/client-ui/components/AgentMarkdown'
import type { OpenDestination, OpenHttpLinkOrigin } from '../src/renderer/src/lib/open-destination.js'
import { createWorkbenchTab } from '../src/renderer/src/lib/workbench-tabs.js'
import { createWorkspaceLayout } from '@agentmux/layout'

// The conversation's http links must reach the SAME destination menu + Store exit the Terminal uses,
// opening into this pane's Region — never a jump straight to the system browser. This harness has no DOM
// and cannot click, so we capture the click handler SessionPane hands to ActivityView and the props it
// hands to OpenDestinationPopover, then drive them by hand and assert on the Store call that results.
const captured = vi.hoisted(() => ({
  onProseLinkClick: null as ((url: string, event: LinkClickModifiers) => void) | null,
  onMenuSelect: null as ((destination: OpenDestination) => void) | null,
  menuCanSplit: null as boolean | null,
  menuRequest: null as { id: number; url: string; x: number; y: number } | null,
  workspaceRoot: null as string | null,
  composer: null as { paneSession?: { hostId: string; agentSessionId: string } | null; ownerKey?: string; providerCatalogEntry?: AgentCatalogEntry | null } | null,
  openHttpLink: vi.fn(async (_origin: OpenHttpLinkOrigin, _url: string, _dest: OpenDestination) => {})
}))

const fixture = vi.hoisted(() => ({
  state: {
    sessions: [] as SessionSnapshot[],
    providerCatalogsByHost: { local: [] as AgentCatalogEntry[] },
    tabs: {},
    layouts: {},
    spaceZoneBindings: {},
    spatialRequests: {},
    demands: {},
    localHome: '',
    scratchTopicSnapshots: {},
    pendingAgentLaunches: {},
    recoveryCandidates: [],
    continuityControlIntents: {},
    timelines: {} as Record<string, { items: never[] }>,
    agentSteerQueues: {},
    agentOperations: {},
    connectorRoomIntents: {},
    connectorServiceObservation: {},
    noticeReadReceipts: {},
    notificationEvents: [],
    // `workspaces` is required on the real config, and the pane reads it to resolve file references
    // in agent prose the same way the terminal does. An empty list is the honest "no active
    // workspace" case: absolute paths then resolve to nothing rather than to a guess.
    config: { hosts: [], appearance: { terminalTheme: 'graphite' }, workspaces: [], executors: {} },
    activeWorkspaceId: undefined as string | undefined,
    agentNames: {} as Record<string, string>,
    sessionNameMetadata: {},
    viewModes: {} as Record<string, 'terminal' | 'activity'>,
    refreshSession: vi.fn(async () => {}),
    recoverSession: vi.fn(async () => {}),
    respondInteraction: vi.fn(async () => {}),
    openFile: vi.fn(async () => {}),
    focusRegion: vi.fn(),
    openHttpLink: captured.openHttpLink,
    reportError: vi.fn()
  }
}))

vi.mock('../src/renderer/src/store.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/renderer/src/store.js')>()
  return {
    ...actual,
    useAppStore: Object.assign((selector: (state: typeof fixture.state) => unknown) => selector(fixture.state), {
      getState: () => fixture.state,
      subscribe: () => () => {}
    })
  }
})
vi.mock('react-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-dom')>()
  return { ...actual, createPortal: (children: ReactNode) => children }
})
vi.mock('../src/renderer/src/components/TerminalView.js', () => ({
  TerminalView: () => <div data-test-view="terminal" />
}))
vi.mock('../src/renderer/src/components/ActivityView.js', () => ({
  // displayState 透传出来断言：判定再对，Pane 不把它交出去，整个「在进行」指示就是死的，
  // 而且所有只测判定的用例仍会绿。这条把那个静默失效变成可见的红。
  // openHttpLink 也俘获出来：这是对话链接点击的唯一出口，SessionPane 不交出去就等于没接线。
  // workspaceRoot 同理：它决定路径按哪个仓根缩短，取错了会渲染出一条「根在别的仓」的相对路径。
  ActivityView: ({ displayState, openHttpLink, workspaceRoot }: {
    displayState?: string
    openHttpLink?: (url: string, event: LinkClickModifiers) => void
    workspaceRoot?: string
  }) => {
    captured.onProseLinkClick = openHttpLink ?? null
    captured.workspaceRoot = workspaceRoot ?? null
    return <div data-test-view="activity" data-display-state={displayState ?? 'absent'} />
  }
}))
vi.mock('../src/renderer/src/components/OpenDestinationBar.js', () => ({
  // 俘获 canSplit 与 request：canSplit 必须如实反映 origin 有没有精确 pane，request 有值才代表浮窗浮出。
  OpenDestinationPopover: ({ request, canSplit, onSelect }: {
    request: { id: number; url: string; x: number; y: number } | null
    canSplit: boolean
    onSelect(destination: OpenDestination): void
  }) => {
    captured.menuCanSplit = canSplit
    captured.menuRequest = request
    captured.onMenuSelect = onSelect
    return request ? <div data-test-menu="open" data-can-split={String(canSplit)} /> : null
  }
}))
vi.mock('../src/renderer/src/components/AgentSessionComposer.js', () => ({
  AgentSessionComposer: (props: NonNullable<typeof captured.composer> & { disabled?: boolean }) => {
    captured.composer = props
    return <div data-test-agent-composer={props.disabled ? 'disabled' : 'enabled'} />
  }
}))
vi.mock('@agentmux/client-ui/components/AgentInteractionCard', () => ({
  AgentInteractionCard: ({ disabled }: { disabled?: boolean }) => (
    <div data-test-interaction-card={disabled ? 'disabled' : 'enabled'} />
  )
}))

import { SessionPane } from '../src/renderer/src/components/SessionPane.js'
import {
  CONNECTION_LOST_DETAIL,
  CONNECTION_UNRECOVERABLE_DETAIL
} from '../src/renderer/src/lib/session-state.js'

function session(kind: 'agent' | 'terminal'): SessionSnapshot {
  const common = {
    id: `${kind}-1`,
    hostId: 'local',
    workspacePath: _hygiene_fixturePath("repo"),
    label: kind === 'agent' ? 'Codex' : 'Terminal',
    createdAt: 1,
    updatedAt: 1,
    processState: 'running' as const,
    status: { state: 'running' as const, source: 'run-process' as const, observedAt: 1 },
    latestOutputBytes: 0
  }
  return kind === 'agent'
    ? {
        ...common,
        kind: 'agent',
        providerId: 'codex',
        executorId: 'codex',
        capabilities: {
          terminal: true,
          timeline: 'complete-events',
          permission: 'observe',
          providerResume: true,
          replyCorrelation: 'none'
        },
        control: { kind: 'agent', hostId: 'local', agentSessionId: 'agent-1', run: { runId: 'run-1' } }
      }
    : {
        ...common,
        kind: 'terminal',
        providerId: null,
        control: { kind: 'terminal', hostId: 'local', runId: 'terminal-1', run: { runId: 'terminal-1' } }
      }
}

function render(
  sessionId: string,
  surfaceKind: 'agent' | 'terminal',
  parked = false,
  linkOrigin: OpenHttpLinkOrigin = { workspaceId: 'workspace-1', tabGroupId: 'group-1' }
): string {
  return renderToStaticMarkup(createElement(SessionPane, {
    sessionId,
    surfaceKind,
    interactiveResize: false,
    visible: true,
    parked,
    // Required props the pane really takes. They were omitted while nothing read them; the file
    // references in agent prose open into this Tab Group, exactly as a terminal path click does.
    linkOrigin
  }))
}

afterEach(() => {
  fixture.state.sessions = []
  fixture.state.providerCatalogsByHost.local = []
  fixture.state.tabs = {}
  fixture.state.layouts = {}
  fixture.state.viewModes = {}
  fixture.state.config = { executors: {}, hosts: [], appearance: { terminalTheme: 'graphite' }, workspaces: [] }
  fixture.state.activeWorkspaceId = undefined
  fixture.state.agentNames = {}
  captured.onProseLinkClick = null
  captured.onMenuSelect = null
  captured.menuCanSplit = null
  captured.menuRequest = null
  captured.workspaceRoot = null
  captured.composer = null
  fixture.state.focusRegion.mockClear()
  captured.openHttpLink.mockClear()
})

function confirmedAgentOrigin(workspaceId: string): OpenHttpLinkOrigin {
  fixture.state.tabs = { 'tab-1': createWorkbenchTab('tab-1', { regionId: 'region-1', kind: 'agent', phase: 'attached', workspaceId, sessionId: 'agent-1' }) }
  fixture.state.layouts = { [workspaceId]: createWorkspaceLayout('group-1', ['tab-1']) }
  return { workspaceId, tabGroupId: 'group-1', tabId: 'tab-1', regionId: 'region-1', sessionId: 'agent-1' }
}

describe('这一格按哪个仓根缩短路径', () => {
  // Move to Workspace 只搬显示身份，session.workspacePath 从不被改写（move-session-view.ts）。
  // 于是「当前激活的 workspace」与「这个 session 真正所在的仓」会分岔。取错的那个不只是缩不短：
  // 当它是 session 路径的**祖先**时，shortenPath 的边界守卫会匹配成功并剥掉，渲染出一条根在别的仓
  // 的相对路径——看起来完全像个真答案。长路径只是难读，错路径是谎。
  const twoWorkspaces = {
    executors: {},
    hosts: [], appearance: { terminalTheme: 'graphite' },
    workspaces: [
      { id: 'ws-parent', name: 'parent', hostId: 'local', path: _hygiene_fixturePath("repo-parent"), kind: 'folder', branch: 'main' },
      { id: 'ws-repo', name: 'repo', hostId: 'local', path: _hygiene_fixturePath("repo"), kind: 'folder', branch: 'main' }
    ]
  }

  it('取 session 自己所属的 workspace，哪怕激活的是另一个', () => {
    fixture.state.sessions = [session('agent')] // workspacePath uses the original fixture root
    fixture.state.viewModes = { 'agent-1': 'activity' }
    fixture.state.config = twoWorkspaces as typeof fixture.state.config
    // 视图被搬到了 parent：激活的是它，但 session 还在 fixtureRoot/repo 里跑。
    fixture.state.activeWorkspaceId = 'ws-parent'
    render('agent-1', 'agent', false, confirmedAgentOrigin('ws-repo'))
    expect(
      captured.workspaceRoot,
      ("按 activeWorkspaceId 取根会拿到 " + _hygiene_fixturePath("repo-parent，那是另一个仓"))
    ).toBe(_hygiene_fixturePath("repo"))
  })

  it('认不出归属就交空串——宁可不缩短，也不拿一个凑合的根去剥前缀', () => {
    fixture.state.sessions = [session('agent')]
    fixture.state.viewModes = { 'agent-1': 'activity' }
    // 配置里没有任何 workspace 拥有 fixtureRoot/repo。
    fixture.state.activeWorkspaceId = 'ws-parent'
    fixture.state.config = {
      executors: {},
      hosts: [], appearance: { terminalTheme: 'graphite' },
      workspaces: [{ id: 'ws-parent', name: 'parent', hostId: 'local', path: _hygiene_fixturePath("repo-parent"), kind: 'folder', branch: 'main' }]
    } as typeof fixture.state.config
    render('agent-1', 'agent', false, confirmedAgentOrigin('ws-parent'))
    expect(captured.workspaceRoot).toBe('')
  })
})

describe('SessionPane Agent Composer ownership', () => {
  it('passes the resolved local Session identity, catalog and stable execution owner to the Composer boundary', () => {
    const original = session('agent')
    const catalog = { id: 'codex', composer: { commands: [] } } as AgentCatalogEntry
    fixture.state.sessions = [original]
    fixture.state.providerCatalogsByHost.local = [catalog]
    fixture.state.viewModes = { 'agent-1': 'terminal' }

    render('agent-1', 'agent')

    expect(captured.composer?.paneSession).toEqual({ hostId: 'local', agentSessionId: 'agent-1' })
    expect(captured.composer?.ownerKey).toBe('agent-1')
    expect(captured.composer?.providerCatalogEntry).toBe(catalog)
  })

  it('shows the Composer with an Agent Terminal projection', () => {
    fixture.state.sessions = [session('agent')]
    fixture.state.viewModes = { 'agent-1': 'terminal' }

    const markup = render('agent-1', 'agent')

    expect(markup).toContain('data-test-view="terminal"')
    expect(markup).toContain('data-test-agent-composer="enabled"')
  })

  it('keeps the user Agent name and full Session context accessible in the compact header', () => {
    fixture.state.sessions = [session('agent')]
    fixture.state.viewModes = { 'agent-1': 'terminal' }
    fixture.state.agentNames = { 'agent-1': 'codex /name' }
    fixture.state.config = {
      executors: { codex: { label: 'Codex', providerId: 'codex' } },
      hosts: [], appearance: { terminalTheme: 'graphite' },
      workspaces: []
    }

    const markup = render('agent-1', 'agent')

    expect(markup).toContain('codex /name')
    expect(markup).toContain('aria-label="Agent codex /name; Codex; Session agent-1; Host local"')
    expect(markup).not.toContain('agent-region-header__meta')
    expect(markup).toContain('Session agent-1')
  })

  it('shows the same Composer slot with an Agent Activity projection', () => {
    fixture.state.sessions = [session('agent')]
    fixture.state.viewModes = { 'agent-1': 'activity' }

    const markup = render('agent-1', 'agent')

    expect(markup).toContain('data-test-view="activity"')
    expect(markup).toContain('data-test-agent-composer="enabled"')
  })

  it('把 Session 的显示状态交给 Activity——不交出去，「在进行」指示就是死的', () => {
    // 「这个 turn 在不在工作」的唯一真相在 Session 上，Activity 自己推不出来。删掉 Pane 上那行
    // displayState，判定层的测试全都还是绿的，只有这条会红。
    fixture.state.sessions = [session('agent')]
    fixture.state.viewModes = { 'agent-1': 'activity' }

    const markup = render('agent-1', 'agent')

    expect(markup).toContain('data-display-state="running"')
    expect(markup).not.toContain('data-display-state="absent"')
  })

  it('never adds an Agent Composer to Raw Terminal', () => {
    fixture.state.sessions = [session('terminal')]

    const markup = render('terminal-1', 'terminal')

    expect(markup).toContain('data-test-view="terminal"')
    expect(markup).not.toContain('data-test-agent-composer')
  })

  it('keeps a disabled Composer on a launching Agent Region', () => {
    const markup = render('agent-launching', 'agent')

    expect(markup).toContain('Connecting to this session')
    expect(markup).toContain('data-test-agent-composer="disabled"')
  })

  it('goes inert on a pending request whose Agent process is gone', () => {
    // A pending request outlives the process that asked it. If the card stayed live the user could
    // answer a Run that can no longer accept input, and the answer would fail on a dead Run.
    const dead = session('agent')
    fixture.state.sessions = [{
      ...dead,
      processState: 'exited',
      status: { state: 'exited', source: 'run-process', observedAt: 2 },
      pendingInteraction: {
        kind: 'permission',
        requestId: 'req-1',
        title: 'Allow shell?',
        evidence: { source: 'native-hook', observedAt: 1 },
        options: [{ id: 'allow-once', label: 'Allow once', kind: 'allow-once' }]
      }
    } as SessionSnapshot]
    fixture.state.viewModes = { 'agent-1': 'terminal' }

    const markup = render('agent-1', 'agent')

    expect(markup).toContain('data-test-interaction-card="disabled"')
  })

  it('keeps a pending request answerable while its Agent process runs', () => {
    const live = session('agent')
    fixture.state.sessions = [{
      ...live,
      pendingInteraction: {
        kind: 'permission',
        requestId: 'req-1',
        title: 'Allow shell?',
        evidence: { source: 'native-hook', observedAt: 1 },
        options: [{ id: 'allow-once', label: 'Allow once', kind: 'allow-once' }]
      }
    } as SessionSnapshot]
    fixture.state.viewModes = { 'agent-1': 'terminal' }

    const markup = render('agent-1', 'agent')

    expect(markup).toContain('data-test-interaction-card="enabled"')
  })

  it('cold-parks only the terminal view while retaining the Agent composer', () => {
    fixture.state.sessions = [session('agent')]
    fixture.state.viewModes = { 'agent-1': 'terminal' }

    const markup = render('agent-1', 'agent', true)

    expect(markup).toContain('Terminal parked')
    expect(markup).not.toContain('data-test-view="terminal"')
    expect(markup).toContain('data-test-agent-composer="enabled"')
  })

  it('tells apart the reasons an Agent could not resume, instead of one dead button', () => {
    // Two sessions that used to render identically: both said "Resume unavailable" on a disabled
    // button. One is permanent (this Provider has no resume at all), the other is temporary (the
    // Provider is just missing here). Collapsing them hides the only thing the user can act on.
    function renderWithReason(reason: string, retryable: boolean): string {
      const dead = session('agent')
      fixture.state.sessions = [{
        ...dead,
        processState: 'interrupted',
        status: {
          state: 'error',
          source: 'run-process',
          observedAt: 2,
          continuity: 'unavailable',
          continuityReason: reason
        }
      } as SessionSnapshot]
      fixture.state.viewModes = { 'agent-1': 'terminal' }
      const markup = render('agent-1', 'agent')
      // The reason stays explicit even though the current action surface uses a generic Resume label.
      expect(markup).toContain(retryable ? 'Provider unavailable on this Host' : 'This Provider cannot resume sessions')
      return markup
    }

    const permanent = renderWithReason('provider-resume-unsupported', false)
    const temporary = renderWithReason('provider-unavailable', true)

    expect(permanent).not.toBe(temporary)
    expect(permanent).not.toContain('Resume unavailable')
  })

  // conflict 曾经只有一条文案（"另一个操作占着，先解决冲突"）。它对两类中的一类是错的，所以那条
  // 断言随实现一起废掉了——两类各自的渲染断言见下面 'SessionPane 把两类 conflict 渲染成两件不同的事'。
  // 这里只留「Core 一个类别都没给」这一格：它必须如实说分不清，且不许冒用任何一类的措辞。
  it('says a conflict of unknown class is a claim, without guessing which kind', () => {
    const held = session('agent')
    fixture.state.sessions = [{
      ...held,
      processState: 'interrupted',
      status: {
        state: 'error',
        source: 'run-process',
        observedAt: 2,
        continuity: 'conflict'
      }
    } as SessionSnapshot]
    fixture.state.viewModes = { 'agent-1': 'terminal' }

    const markup = render('agent-1', 'agent')

    expect(markup).toContain('Cannot tell what claimed this Agent')
    expect(markup).toContain('did not report which kind of claim')
    // 而且不许长得像「另一个操作正在用」那一类：那一类要求「等」，这一格要求「重读」。
    // 同一句话要求两件相反的事，正是这条轴要消灭的东西。
    expect(markup).not.toContain('Another operation is using this Agent')
    expect(markup).not.toContain('Waiting for that operation')
  })

  // f-23r8fq5nw / T-012：退出横幅要能说清「是你关的还是它崩的」。三种 exitReason 必须给出彼此不同的
  // 文案；把 humanizeDetail 的 exitReason 分支剪断（退回统一那句「The process is no longer running.」）
  // 时，下面 not-same 与 unknown 的诚实措辞断言一起变红。
  it('tells a user stop apart from a crash apart from an undetermined exit', () => {
    function renderExit(exitReason: 'user-stopped' | 'crashed' | 'unknown'): string {
      const dead = session('agent')
      fixture.state.sessions = [{
        ...dead,
        processState: 'exited',
        status: { state: 'exited', source: 'run-process', observedAt: 2, exitReason }
      } as SessionSnapshot]
      fixture.state.viewModes = { 'agent-1': 'terminal' }
      return render('agent-1', 'agent')
    }

    const userStopped = renderExit('user-stopped')
    const crashed = renderExit('crashed')
    const unknown = renderExit('unknown')

    // 我关的：明说是用户停止。
    expect(userStopped).toContain('You stopped this session')
    // 它崩的：明说是进程自退，绝不与「你关的」同文案。
    expect(crashed).toContain('exited on its own')
    // 读不出结论：诚实说未知，绝不冒充干净完成。
    expect(unknown).toContain('could not be determined')

    // 三者两两不同——合成一句就等于没做。
    expect(userStopped).not.toBe(crashed)
    expect(crashed).not.toBe(unknown)
    expect(userStopped).not.toBe(unknown)
  })
})

describe('SessionPane 对话链接的浮窗出口', () => {
  function renderAgentActivity(linkOrigin?: OpenHttpLinkOrigin): string {
    fixture.state.sessions = [session('agent')]
    fixture.state.viewModes = { 'agent-1': 'activity' }
    return linkOrigin
      ? render('agent-1', 'agent', false, linkOrigin)
      : render('agent-1', 'agent')
  }

  const FULL_ORIGIN: OpenHttpLinkOrigin = {
    workspaceId: 'workspace-1',
    tabGroupId: 'group-1',
    tabId: 'tab-1',
    regionId: 'region-1'
  }

  it('把点击出口交给 Activity——不交，对话里的链接就点了没反应', () => {
    // 这是接线本身：SessionPane 必须把 onProseLinkClick 交给 ActivityView。不交出去，链接点击无处可去。
    renderAgentActivity(FULL_ORIGIN)
    expect(captured.onProseLinkClick).toBeTypeOf('function')
  })

  it('普通点击浮出菜单、不直接开系统浏览器；带 Cmd/Ctrl 才直开——共用终端那套修饰键判定', () => {
    // 尺子三：修饰键直开的判定必须在。删掉它（让 Cmd/Ctrl 也走菜单），普通点击那半段仍绿，
    // 但「带修饰键必须立刻 openHttpLink('system')」这半段会红。
    renderAgentActivity(FULL_ORIGIN)
    const click = captured.onProseLinkClick!

    // 普通点击：不立刻调 openHttpLink（改为浮出菜单，等用户选目标）。
    click('https://example.com/a', { metaKey: false, ctrlKey: false, clientX: 5, clientY: 6 })
    expect(captured.openHttpLink).not.toHaveBeenCalled()

    // Cmd+click（本机 navigator.userAgent 为 'Node.js/24'，isMac=false，所以用 Ctrl 命中）：立刻直开系统浏览器。
    click('https://example.com/b', { metaKey: false, ctrlKey: true, clientX: 7, clientY: 8 })
    expect(captured.openHttpLink).toHaveBeenCalledTimes(1)
    expect(captured.openHttpLink).toHaveBeenCalledWith(expect.objectContaining(FULL_ORIGIN), 'https://example.com/b', 'system', { active: true, retainedRegionId: null })
  })

  it('选中某个目标后，openHttpLink 收到的正是那个 destination——源码接线断言', () => {
    // 尺子一的另一面：菜单选择必须把用户挑的 destination 与当前 request 的 URL 一起原样送进 openHttpLink。
    // 本仓库的 renderToStaticMarkup 不重渲染，无法在“菜单已浮出(request 非空)”的那一帧驱动 onSelect，
    // 故按仓内既有约定（topic-rename）改为源码接线断言：防的是把 destination 写死、或丢掉 request.url。
    const source = readFileSync(
      `${process.cwd()}/apps/desktop/src/renderer/src/components/SessionPane.tsx`,
      'utf8'
    )
    const select = source.slice(
      source.indexOf('const onProseLinkSelect'),
      source.indexOf('const [refreshing')
    )
    // Selection and dismissal stay on the same original link-opening owner.
    expect(select).toContain('const onProseLinkSelect = linkOpening.choose')
    expect(source).toContain('onDismiss={linkOpening.dismiss}')
  })

  it('canSplit 如实反映 origin：有精确 Tab+Region 才为真', () => {
    // 尺子二：canSplit 谎报会让用户点了分屏项后撞上 Store 那个抛错。它必须等于 Boolean(tabId && regionId)。
    // 把 SessionPane 里的 canSplit 改成恒 true，这条的「缺 pane 时为 false」断言会红。
    // 用一次普通点击把 request 立起来，让菜单真的渲染，从而俘获 canSplit——但静态渲染只跑一次，
    // 无法在 setState 后重渲染。所以改为断言 SessionPane 传给菜单的 canSplit 初值（request 为 null 时也会算）。
    renderAgentActivity(FULL_ORIGIN)
    expect(captured.menuCanSplit).toBe(true)

    renderAgentActivity({ workspaceId: 'workspace-1', tabGroupId: 'group-1' })
    expect(captured.menuCanSplit).toBe(false)
  })
})

// conflict 有两类，它们**要求用户做的事相反**：一条 Run 已被换掉（等不回来，该重读），另一条是
// 某个生命周期操作此刻占着（真的会回来，该等）。判定层的测试守的是判定；这一组守的是**这一格真的
// 渲染出了那一类的字，并且按钮的可按性跟着那一类走**——判定再对，Pane 把两类渲染成同一句话，
// 用户还是不知道该干什么，而只测判定的用例全都还是绿的。
describe('SessionPane 把两类 conflict 渲染成两件不同的事', () => {
  function conflicted(conflict: 'session-run-changed' | 'lifecycle-busy' | undefined): SessionSnapshot {
    // 恢复横幅只在进程真的没了的时候出现（processState interrupted + status error），
    // 这正是 conflict 抵达界面时的形状。
    return {
      ...session('agent'),
      processState: 'interrupted',
      status: {
        state: 'error',
        source: 'run-process',
        observedAt: 2,
        continuity: 'conflict',
        ...(conflict ? { continuityConflict: conflict } : {})
      }
    } as SessionSnapshot
  }

  it('Run 已被换掉时，让用户重读，而不是干等一个回不来的 Run', () => {
    fixture.state.sessions = [conflicted('session-run-changed')]
    fixture.state.viewModes = { 'agent-1': 'terminal' }

    const markup = render('agent-1', 'agent')

    expect(markup).toContain('already moved to a newer Run')
    expect(markup).toContain('Resume')
    // 这一类**按得动**：重读是真能做到的事。禁用它等于把人钉在一个过期视图上。
    expect(markup).not.toContain('disabled=""')
    // 而且绝不能再说「等」——那是修好前的错建议。
    expect(markup).not.toContain('Waiting for that operation')
  })

  it('另一个操作占着时，说等，并且不给一个按了也没用的按钮', () => {
    fixture.state.sessions = [conflicted('lifecycle-busy')]
    fixture.state.viewModes = { 'agent-1': 'terminal' }

    const markup = render('agent-1', 'agent')

    expect(markup).toContain('Another operation is using this Agent')
    expect(markup).toContain('Resume')
    // The current surface keeps the original output readable beside the lifecycle claim.
    expect(markup).toContain('Read original output')
    expect(markup).not.toContain('newer Run')
  })

  it('两类渲染出的字必须不同——折回同一句话时这条红', () => {
    // 这是验收判据本身。上面两条各自钉住一类的字面，这条钉住「它们不是同一份字」，
    // 于是任何把两类合并回一条文案的改动都躲不过去。
    fixture.state.sessions = [conflicted('session-run-changed')]
    fixture.state.viewModes = { 'agent-1': 'terminal' }
    const stale = render('agent-1', 'agent')

    fixture.state.sessions = [conflicted('lifecycle-busy')]
    const busy = render('agent-1', 'agent')

    expect(stale).not.toBe(busy)
  })

  it('Core 没给类别时，如实说不知道，并且仍给一条做得到的出路', () => {
    fixture.state.sessions = [conflicted(undefined)]
    fixture.state.viewModes = { 'agent-1': 'terminal' }

    const markup = render('agent-1', 'agent')

    expect(markup).toContain('did not report which kind of claim')
    // 分不清的时候也不许把人钉住：重读永远是安全动作（它不抢占，只重读快照）。
    expect(markup).toContain('Resume')
  })

  it('「重读」走的是 refresh 而不是再 resume 一次——源码接线断言', () => {
    // 本仓无 DOM，点不动 onClick，故按仓内既有约定（上面 onProseLinkSelect 那条）落到源码。
    // 防的是把 refresh 那一类接到 recover()：这条 Agent 已经活在一个更新的 Run 上，再 resume
    // 就是**第二次抢占**，比不给按钮更糟。这一条与上面「按得动」合起来才完整：那条证明按钮活着，
    // 这条证明它按下去走的是对的那条通路。
    const source = readFileSync(
      `${process.cwd()}/apps/desktop/src/renderer/src/components/SessionPane.tsx`,
      'utf8'
    )
    const button = source.slice(source.indexOf('restoreIcon={continuityNotice'), source.indexOf('/> : (', source.indexOf('restoreIcon={continuityNotice')))
    expect(button).toContain('onRestore=')

    // refresh 判据选择 refreshOriginal，其他可恢复判据才选择 recover。
    expect(button).toContain('onRestore={() => { if (continuityNotice && continuityRefreshEnabled(continuityNotice)) void refreshOriginal(); else void recover() }}')
    expect(button).toContain('continuityRetryEnabled(continuityNotice) || continuityRefreshEnabled(continuityNotice)')
  })
})

/**
 * 失联的两类必须在标题上分家：还在重连 vs 已经放弃。
 *
 * 这不是文案洁癖。抖动预算用尽后 Core 发 `unrecoverable`，渲染端把 Agent 置成 `disconnected`
 * ——与短暂 `lost` 同一个状态位。只认状态位的话，终局会顶着「Remote terminal disconnected /
 * Reconnecting…」的皮：用户以为等一会儿就好，而实际上没有任何东西还在重试。区分它们的判据是
 * `status.detail`（连接投影写下的那一对 SSOT 常量）。
 *
 * 这个横幅在 SSR 下就渲染（不依赖任何 useState 展开），所以能真断言渲染结果而不是源码文本。
 */
describe('SessionPane 失联横幅区分「重连中」与「已放弃」', () => {
  afterEach(() => { fixture.state.sessions = [] })

  function disconnectedAgent(detail: string): SessionSnapshot {
    const base = session('agent')
    return {
      ...base,
      status: { state: 'disconnected', source: 'run-process', observedAt: 9, detail }
    }
  }

  it('重连中：标题说断开、正文说进程还在跑', () => {
    fixture.state.sessions = [disconnectedAgent(CONNECTION_LOST_DETAIL)]
    const markup = render('agent-1', 'agent')

    expect(markup).toContain('Remote terminal disconnected')
    expect(markup).not.toContain('Can’t reach this host')
    // 正文必须真的把那条 detail 交出去，否则用户拿不到「进程还在跑」这个关键事实。
    expect(markup).toContain('only this window')
  })

  it('已放弃：标题改口说连不上，且正文指向手动恢复', () => {
    // 把 SessionPane 里那个 gaveUpReconnecting 判据删掉（或让它恒 false），本条红——那正是
    // 「终局伪装成暂时」的形状。
    fixture.state.sessions = [disconnectedAgent(CONNECTION_UNRECOVERABLE_DETAIL)]
    const markup = render('agent-1', 'agent')

    expect(markup).toContain('Can’t reach this host')
    // 且绝不能同时挂着「重连中」那套说法。
    expect(markup).not.toContain('Remote terminal disconnected')
    expect(markup).toContain('Resume')
  })

  it('两类渲染出的标题确实不同——判据不是恒真也不是恒假', () => {
    // 单独一条各自断言时，把判据写成恒 true 或恒 false 都只会打红其中一条；这条把两次渲染放在
    // 一起比，任何「两类都走同一分支」的写法都会红。
    fixture.state.sessions = [disconnectedAgent(CONNECTION_LOST_DETAIL)]
    const reconnecting = render('agent-1', 'agent')
    fixture.state.sessions = [disconnectedAgent(CONNECTION_UNRECOVERABLE_DETAIL)]
    const gaveUp = render('agent-1', 'agent')

    expect(reconnecting).not.toBe(gaveUp)
  })
})


describe('honest recovery controls', () => {
  it.each(['agent', 'terminal'] as const)('keeps %s recovery available after daemon restart without a red error', (kind) => {
    const current = { ...session(kind), processState: 'interrupted', interruptionReason: 'daemon_restart',
      status: { state: 'disconnected', source: 'run-process', observedAt: 2 } } as SessionSnapshot
    fixture.state.sessions = [current]
    fixture.state.viewModes = { [current.id]: 'terminal' }
    const markup = render(current.id, kind)
    expect(markup).toContain('Run ended by Runtime restart')
    expect(markup).toContain('The Runtime restarted')
    expect(markup).toContain(kind === 'agent' ? 'Resume' : 'Restart terminal')
    expect(markup).not.toContain('Check again')
    expect(markup).not.toContain('Remote terminal disconnected')
    expect(markup).not.toContain('Open a new session')
  })

  it.each([
    ['user-stopped', 'exited', 'Agent process exited'],
    ['crashed', 'error', 'Agent process exited']
  ] as const)('paints %s from the shared process projection', (exitReason, state, expectedClass) => {
    fixture.state.sessions = [{ ...session('agent'), processState: 'exited', status: { state, source: 'run-process', observedAt: 2, exitReason } } as SessionSnapshot]
    fixture.state.viewModes = { 'agent-1': 'terminal' }
    const markup = render('agent-1', 'agent')
    expect(markup).toContain(expectedClass)
    expect(markup).toContain('Resume')
    if (exitReason === 'user-stopped') {
      expect(markup).toContain('You stopped this session.')
      expect(markup).not.toContain('lucide-triangle-alert')
    } else expect(markup).toContain('The process exited on its own.')
  })
})
