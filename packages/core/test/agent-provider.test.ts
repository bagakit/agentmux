import { codexManagedHooks, withCodexLaunchHooks } from '../src/providers/codex-hook-services.js'
import { fixtureEpoch as reshapeFixtureEpoch } from './helpers/fixture-values.js'
import { fixturePath } from './helpers/fixture-values.js'
import { describe, expect, it } from 'vitest'
import { homedir } from 'node:os'
import { join, sep } from 'node:path'
import { claudeManagedPlugin } from '../src/providers/claude.js'
import { defaultAgentMuxStateDirectory } from '../src/runtime-paths.js'
import { AgentProviderRegistry } from '../src/agent-provider.js'
import { LAUNCH_OPTIONS_BY_PROVIDER_ID } from '../src/providers/launch-options.js'

describe('built-in agent providers', () => {
  const providers = new AgentProviderRegistry()

  it('keeps existing objects when singular registration or replacement is invalid', () => {
    const pi = providers.get('pi'), codex = providers.get('codex'), claude = providers.get('claude')
    const registry = new AgentProviderRegistry([pi, codex])
    const before = registry.catalog()
    expect(before.map(provider => provider.id)).toEqual(['pi', 'codex'])
    const incompleteClaude = { ...claude }, incompleteCodex = { ...codex }
    delete incompleteClaude.planManagedHooks
    incompleteCodex.planManagedHooks = claude.planManagedHooks
    expect(() => registry.register(incompleteClaude))
      .toThrow(expect.objectContaining({ code: 'INVALID_AGENT_PROVIDER' }))
    expect(registry.catalog()).toEqual(before)
    expect(() => registry.replace(incompleteCodex))
      .toThrow(expect.objectContaining({ code: 'INVALID_AGENT_PROVIDER' }))
    expect(registry.catalog()).toEqual(before)
    expect(registry.get('pi')).toBe(pi)
    expect(registry.get('codex')).toBe(codex)
    registry.register(claude)
    expect(registry.catalog().map(provider => provider.id)).toEqual(['pi', 'codex', 'claude'])
    expect(registry.get('claude')).toBe(claude)
  })

  it('publishes a complete catalog for every built-in Agent', () => {
    expect(providers.catalog().map((entry) => ({
      id: entry.id,
      executable: entry.executable,
      expectedProcess: entry.expectedProcess,
      promptDelivery: entry.promptDelivery,
      readySignal: entry.readySignal.kind,
      hook: entry.hookStrategy.kind,
      permission: entry.capabilities.permission,
      resume: entry.resumeStrategy.kind,
      acp: entry.acpStrategy.kind,
      replyCorrelation: entry.capabilities.replyCorrelation
    }))).toEqual([
      {
        id: 'codex', executable: 'codex', expectedProcess: 'codex',
        promptDelivery: 'positional-argv', readySignal: 'foreground-process',
        hook: 'native', permission: 'respond', resume: 'provider-native', acp: 'none',
        replyCorrelation: 'none'
      },
      {
        id: 'claude', executable: 'claude', expectedProcess: 'claude',
        promptDelivery: 'positional-argv', readySignal: 'foreground-process',
        hook: 'native', permission: 'respond', resume: 'provider-native', acp: 'none',
        replyCorrelation: 'none'
      },
      {
        id: 'traex', executable: 'traex', expectedProcess: 'traex',
        promptDelivery: 'positional-argv', readySignal: 'foreground-process',
        hook: 'none', permission: 'none', resume: 'provider-native', acp: 'none',
        replyCorrelation: 'none'
      },
      {
        id: 'hermes', executable: 'hermes', expectedProcess: 'hermes',
        promptDelivery: 'hermes-query', readySignal: 'foreground-process',
        hook: 'native', permission: 'observe', resume: 'none', acp: 'none',
        replyCorrelation: 'none'
      },
      {
        id: 'pi', executable: 'pi', expectedProcess: 'pi',
        promptDelivery: 'positional-argv', readySignal: 'foreground-process',
        // permission 是 'none' 而不是别家那个 'observe'：Pi 没有任何可订阅的授权/等待事件
        // （上游 `extensions/types.ts` 里没有 permission 族；`ui_prompt_*` 只在扩展自己弹窗时发）。
        hook: 'native', permission: 'none', resume: 'provider-native', acp: 'none',
        replyCorrelation: 'none'
      },
      {
        id: 'grok', executable: 'grok', expectedProcess: 'grok',
        promptDelivery: 'positional-argv', readySignal: 'foreground-process',
        hook: 'native', permission: 'observe', resume: 'provider-native', acp: 'adapter',
        replyCorrelation: 'none'
      },
      {
        id: 'gemini', executable: 'gemini', expectedProcess: 'gemini',
        promptDelivery: 'flag-prompt-interactive', readySignal: 'foreground-process',
        hook: 'native', permission: 'observe', resume: 'provider-native', acp: 'none',
        replyCorrelation: 'none'
      },
      {
        id: 'antigravity', executable: 'agy', expectedProcess: 'agy',
        promptDelivery: 'flag-prompt-interactive', readySignal: 'foreground-process',
        hook: 'native', permission: 'observe', resume: 'provider-native', acp: 'adapter',
        replyCorrelation: 'none'
      },
      {
        id: 'cursor', executable: 'cursor-agent', expectedProcess: 'cursor-agent',
        promptDelivery: 'positional-argv', readySignal: 'foreground-process',
        hook: 'native', permission: 'observe', resume: 'provider-native', acp: 'none',
        replyCorrelation: 'none'
      },
      {
        // 唯一一个 expectedProcess ≠ executable 的条目：Kimi 启动时把进程名改成 `Kimi Code`，
        // 而 readySignal 是按进程名比对的。别"顺手"把它改回 `kimi` 对齐上面九行——那会让
        // 这个 Provider 永远等不到就绪。理由与出处见 providers/kimi.ts 与 providers/kimi.test.ts。
        id: 'kimi', executable: 'kimi', expectedProcess: 'kimi',
        promptDelivery: 'post-launch-only', readySignal: 'foreground-process',
        hook: 'native', permission: 'observe', resume: 'provider-native', acp: 'none',
        replyCorrelation: 'none'
      },
      {
        id: 'droid', executable: 'droid', expectedProcess: 'droid',
        promptDelivery: 'positional-argv', readySignal: 'foreground-process',
        hook: 'native', permission: 'observe', resume: 'provider-native', acp: 'none',
        replyCorrelation: 'none'
      },
      {
        id: 'copilot', executable: 'copilot', expectedProcess: 'copilot',
        promptDelivery: 'positional-argv', readySignal: 'foreground-process',
        hook: 'native', permission: 'observe', resume: 'provider-native', acp: 'none',
        replyCorrelation: 'none'
      },
      {
        id: 'opencode', executable: 'opencode', expectedProcess: 'opencode',
        promptDelivery: 'positional-argv', readySignal: 'foreground-process',
        hook: 'native', permission: 'observe', resume: 'provider-native', acp: 'none',
        replyCorrelation: 'none'
      },
      ...[['dsh', 'dsh'], ['fx', 'fx'], ['kiro', 'kiro-cli'], ['omp', 'omp'],
        ['qwen-code', 'qwen'], ['goose', 'goose'], ['cline', 'cline'],
        ['auggie', 'auggie'], ['codebuddy', 'codebuddy'], ['devin', 'devin'],
        ['kilo', 'kilo'], ['qoder', 'qodercli'], ['autohand', 'autohand'],
        ['muse', 'muse'], ['mistral-vibe', 'vibe-acp'], ['amp', 'amp-acp'],
        ['mimo-code', 'mimo'], ['minimax-code', 'code-acp'], ['opencode2', 'opencode2']
      ].map(([id, executable]) => ({
        id, executable, expectedProcess: executable, promptDelivery: 'post-launch-only',
        readySignal: 'foreground-process', hook: 'none', permission: 'none',
        resume: 'provider-native', acp: 'adapter', replyCorrelation: 'none'
      }))
    ])
  })

  it('keeps the original executor arguments, keeping launch variables local to the selected ACP process', async () => {
    const env = { TEST_EXECUTOR: 'private' }
    const cwd = fixturePath('tmp/acp profiles')
    const args = ['--profile', 'work space']
    for (const [id, prefix] of [['muse', ['acp']], ['amp', []], ['qwen-code', ['--acp']]] as const) {
      const provider = providers.get(id)
      const command = join(cwd, provider.executable)
      const prepared = await provider.prepareManagedLaunch!({ command, args, env }, 'launch-operation', {
        kind: 'create', workspacePath: cwd, invocationArgs: args, prompt: 'original draft'
      })
      expect(prepared.nativeActor?.launch).toEqual({ command, args })
      expect(JSON.parse(prepared.plan.args[1]!)).toEqual({ command, cwd, args: [...prefix, ...args] })
      expect(prepared.plan.env.TEST_EXECUTOR).toBe('private')
      expect(prepared.plan.env.MUSE_EXPERIMENTAL_ACP).toBe(id === 'muse' ? 'on' : undefined)
      expect(env).toEqual({ TEST_EXECUTOR: 'private' })
    }
  })

  it('publishes each Provider timeline capability through the catalog', () => {
    const catalog = new Map(providers.catalog().map((provider) => [provider.id, provider]))

    expect(catalog.get('codex')?.capabilities.timeline).toBe('complete-events')
    expect(catalog.get('traex')?.capabilities.timeline).toBe('unavailable')
  })

  it('distinguishes explicit-managed hook install from unmanaged native providers', () => {
    const catalog = new Map(providers.catalog().map((provider) => [provider.id, provider.hookStrategy]))
    // AgentMux writes and owns these providers' hook config. Hermes joins them: AgentMux merges its
    // shell hooks into ~/.hermes/config.yaml plus the consent allowlist (see createHermesManagedHookPlan).
    // grok joins them too: its own file under ~/.grok/hooks/ (that directory is always-trusted, so the
    // install needs no folder-trust grant) — see createGrokManagedHookPlan.
    // cursor joins them with TWO mutations: the user-layer ~/.cursor/hooks.json plus the workspace
    // trust marker — see createCursorManagedHookPlan.
    for (const id of ['claude', 'antigravity', 'hermes', 'grok', 'gemini', 'cursor'] as const) {
      expect(catalog.get(id)).toEqual({ kind: 'native', installation: 'explicit-managed' })
    }
    expect(catalog.get('codex')).toEqual({ kind: 'native', installation: 'launch-carried' })
    // pi 也在这一档：它的扩展面是 in-process JS，AgentMux 往 `<agent-dir>/extensions/agentmux.js`
    // 写一份自己独占的扩展（见 createPiManagedHookPlan）。此前它记 unmanaged，理由写的是"pi TS
    // extension has no surface AgentMux writes"——那句话是在没有第一方证据时下的判断，已被上游源码
    // 推翻：装载合同（目录、default 函数导出、可订阅事件名）逐条可读。
    expect(catalog.get('pi')).toEqual({ kind: 'native', installation: 'explicit-managed' })
    // Native hooks AgentMux understands but genuinely cannot install: kimi 的配置面是
    // `~/.kimi/config.toml`——本仓四种 merge 策略没有一种能编辑 TOML，而那是用户自己的主配置
    // （model/credentials/theme 都在里面），整份覆盖会是数据损坏而非安装。它必须**不**声明
    // explicit-managed，好让启动时的安装触发如实跳过它。
    expect(catalog.get('kimi')).toEqual({ kind: 'native', installation: 'unmanaged' })
    // 挡板：unmanaged 这一档必须真的还有人。上面那条只断言 kimi 是 unmanaged——若哪天它也被实现成
    // managed，这一档就空了，而"explicit-managed 与 unmanaged 是两回事"这个区分本身也就没被守住。
    // 那时该做的是找一个新的 unmanaged 样本或删掉这条区分，不是让断言静默退化成恒真。
    const unmanaged = providers.catalog().filter(
      (provider) => provider.hookStrategy.kind === 'native' && provider.hookStrategy.installation === 'unmanaged'
    )
    expect(unmanaged.length).toBeGreaterThan(0)
    // Providers with no hooks at all stay `none`, never a fake native.
    expect(catalog.get('traex')).toEqual({ kind: 'none' })
  })

  it.each(['claude', 'traex', 'pi'] as const)('delivers %s prompts as positional argv data', (id) => {
    const plan = providers.get(id).buildLaunch({
      workspacePath: fixturePath("tmp/work"),
      prompt: 'fix "quoted"\ntext',
      args: ['--model', 'demo'],
      env: {}
    })
    expect(plan).toEqual({
      command: id,
      args: ['--model', 'demo', 'fix "quoted"\ntext', ...(id === 'claude' ? ['--plugin-dir', claudeManagedPlugin().directory] : [])],
      env: {}
    })
  })

  it('delivers codex prompts with hook trust bypass', () => {
    const plan = providers.get('codex').buildLaunch({
      workspacePath: fixturePath("tmp/work"),
      prompt: 'fix "quoted"\ntext',
      args: ['--model', 'demo'],
      env: {}
    })
    expect(plan).toEqual({
      command: 'codex',
      args: [...withCodexLaunchHooks(['--model', 'demo']).args, '--dangerously-bypass-hook-trust', '--', 'fix "quoted"\ntext'],
      env: {}
    })
  })

  it('uses Hermes native query mode and keeps the TUI alive', () => {
    const plan = providers.get('hermes').buildLaunch({
      workspacePath: fixturePath("tmp/work"),
      prompt: 'inspect this repo',
      args: ['--yolo'],
      env: { DEMO: '1' }
    })
    expect(plan).toEqual({
      command: 'hermes',
      args: ['chat', '--query', 'inspect this repo', '--yolo', '--tui'],
      env: { DEMO: '1' }
    })
  })

  it('keeps shell-looking prompts as one argv value', () => {
    const plan = providers.get('codex').buildLaunch({
      workspacePath: fixturePath("tmp/work"),
      prompt: ("$(touch " + (fixturePath("tmp/not-executed)"))),
      args: [],
      env: {},
      commandOverride: fixturePath("opt/tools/codex")
    })
    expect(plan.command).toBe(fixturePath("opt/tools/codex"))
    expect(plan.args).toEqual([...withCodexLaunchHooks([]).args, '--dangerously-bypass-hook-trust', '--', ("$(touch " + (fixturePath("tmp/not-executed)")))])
  })

  it('launches Grok with the argv separator that guards flag-looking prompts', () => {
    expect(providers.get('grok').buildLaunch({
      workspacePath: fixturePath("tmp/work"), prompt: '--version', args: ['--model', 'demo'], env: {}
    })).toEqual({ command: 'grok', args: ['--model', 'demo', '--', '--version'], env: {} })
    // No prompt → no trailing separator.
    expect(providers.get('grok').buildLaunch({
      workspacePath: fixturePath("tmp/work"), prompt: '', args: ['--model', 'demo'], env: {}
    })).toEqual({ command: 'grok', args: ['--model', 'demo'], env: {} })
  })

  it.each(['gemini', 'antigravity'] as const)('launches %s via --prompt-interactive', (id) => {
    const command = id === 'antigravity' ? 'agy' : 'gemini'
    expect(providers.get(id).buildLaunch({
      workspacePath: fixturePath("tmp/work"), prompt: 'fix "quoted"\ntext', args: ['--yolo'], env: {}
    })).toEqual({ command, args: ['--prompt-interactive', 'fix "quoted"\ntext', '--yolo'], env: {} })
    // No prompt → interactive with no flag.
    expect(providers.get(id).buildLaunch({
      workspacePath: fixturePath("tmp/work"), prompt: '', args: [], env: {}
    })).toEqual({ command, args: [], env: {} })
  })

  it('launches Cursor with a positional prompt on cursor-agent', () => {
    expect(providers.get('cursor').buildLaunch({
      workspacePath: fixturePath("tmp/work"), prompt: 'review this', args: ['--force'], env: {}
    })).toEqual({ command: 'cursor-agent', args: ['--force', 'review this'], env: {} })
  })

  it('只有空白的 prompt 一律当没有 prompt，不许变成一个 argv 令牌', () => {
    // 承重点是 buildLaunch 里那一次 `context.prompt.trim()`。把它去掉后每个 Provider 的
    // buildArgs 都只按 `prompt ?` 判真假，于是 '   ' 会作为**一个真实参数**递给 CLI：
    // claude 一族多出一个空白位置参数（被当成一条"内容是空格"的用户请求），
    // grok 会多出一个 `--` 分隔符，gemini 会多出 `--prompt-interactive '   '`。
    // 这三种形态各错各的，所以按 Provider 分组断言，而不是笼统说一句"参数没变"。
    const pluginDir = claudeManagedPlugin().directory
    // Claude carries its plugin dir via --plugin-dir even with no prompt.
    expect(providers.get('claude').buildLaunch({
      workspacePath: fixturePath("tmp/work"), prompt: ' \t\n ', args: ['--model', 'demo'], env: {}
    }).args).toEqual(['--model', 'demo', '--plugin-dir', pluginDir])
    for (const id of ['traex', 'pi', 'cursor'] as const) {
      expect(providers.get(id).buildLaunch({
        workspacePath: fixturePath("tmp/work"), prompt: ' \t\n ', args: ['--model', 'demo'], env: {}
      }).args).toEqual(['--model', 'demo'])
    }
    expect(providers.get('grok').buildLaunch({
      workspacePath: fixturePath("tmp/work"), prompt: '   ', args: ['--model', 'demo'], env: {}
    }).args).toEqual(['--model', 'demo'])
    expect(providers.get('gemini').buildLaunch({
      workspacePath: fixturePath("tmp/work"), prompt: '   ', args: ['--yolo'], env: {}
    }).args).toEqual(['--yolo'])
    // 反面锚点：真有内容时前后空白**不许**被吃掉之外的东西影响——trim 只用于判空与去边界空白，
    // 内部的换行与引号逐字节保留（上面 positional-argv 那组已钉住内部字节）。
    expect(providers.get('claude').buildLaunch({
      workspacePath: fixturePath("tmp/work"), prompt: '  fix it  ', args: [], env: {}
    }).args).toEqual(['  fix it  ', '--plugin-dir', pluginDir])
  })

  // grok、gemini、cursor 都已离开这一组：grok 的 `--resume <SESSION_ID_OR_TITLE>` 来自本机 `--help`；
  // gemini 的 `--resume <uuid>` 来自读实现（findSession 是 UUID 优先，help 文本少说了）；cursor 的
  // `--resume [chatId]` 同样来自读 bundle（`else fe=o.resume` 直传 chat id）。三者的 resume argv 分别在
  // test/providers/{grok,gemini,cursor}.test.ts 里断言。
  //
  // TraeX now contributes its native resume subcommand. Hermes still has no
  // Provider-native resume contribution; do not infer it from other Providers.
  it.each(['hermes'] as const)('exposes %s as not supporting provider-native resume', (id) => {
    expect(providers.get(id).catalog.capabilities.providerResume).toBe(false)
    expect(() => providers.get(id).buildResumeLaunch({
      workspacePath: fixturePath("tmp/work"),
      nativeHandle: { kind: 'provider', providerId: id, sessionId: 'native-x' },
      prompt: 'continue now',
      args: [],
      env: {}
    })).toThrow('does not support')
  })

  it('resumes the exact TraeX native conversation with its configured invocation and optional prompt', () => {
    const traex = providers.get('traex')
    expect(traex.catalog.capabilities.providerResume).toBe(true)
    const context = { workspacePath: fixturePath('tmp/work'), commandOverride: 'configured-traex',
      nativeHandle: { kind: 'provider' as const, providerId: 'traex', sessionId: 'exact-original' },
      args: ['--model', 'original-model'], env: { ORIGINAL: 'kept' } }
    expect(traex.buildResumeLaunch(context)).toEqual({ command: 'configured-traex',
      args: ['resume', 'exact-original', '--model', 'original-model'], env: context.env })
    expect(traex.buildResumeLaunch({ ...context, prompt: 'continue "quoted"\non another line' })).toEqual({
      command: 'configured-traex', args: ['resume', 'exact-original', 'continue "quoted"\non another line', '--model', 'original-model'], env: context.env })
    expect(() => traex.buildResumeLaunch({ ...context, nativeHandle: { ...context.nativeHandle, providerId: 'codex' } }))
      .toThrow(expect.objectContaining({ code: 'INVALID_NATIVE_SESSION_HANDLE' }))
  })

  it('publishes grok as the only built-in with an addressable posture control, drawn from its declaration', () => {
    const catalog = new Map(providers.catalog().map((provider) => [provider.id, provider]))

    // grok exposes `/always-approve [on|off]` — two modes, each SET by a distinct in-band slash command.
    // The catalog carries the DESCRIBE half (labels + tiers) and NO keystroke, so a byte never crosses IPC.
    expect(catalog.get('grok')?.postureControl).toEqual({
      id: 'approval',
      label: 'Approvals',
      modes: [
        { id: 'ask', label: 'Ask each time', description: 'Grok asks before running commands or editing files.', tier: 'safe' },
        { id: 'always-approve', label: 'Auto-approve', description: 'Skip all permission prompts for this session.', tier: 'danger' }
      ]
    })
    expect(JSON.stringify(catalog.get('grok')?.postureControl)).not.toContain("/always-approve")

    // Every other built-in exposes only a blind Shift+Tab cycle (or an unnavigable popup), which is not
    // addressable — so it declares no posture control and the composer draws nothing for it.
    for (const id of ['codex', 'claude', 'gemini', 'traex', 'hermes', 'pi', 'antigravity', 'cursor'] as const) {
      expect(catalog.get(id)?.postureControl).toBeUndefined()
    }
  })

  it('resolves grok posture keystrokes core-side and fails closed for providers without a control', () => {
    // grok's mode ids resolve to the exact bytes the CLI needs — a SET, not a blind cycle.
    expect(providers.get('grok').planPostureSet('ask')).toEqual({ data: (("/always-approve") + " off\r") })
    expect(providers.get('grok').planPostureSet('always-approve')).toEqual({ data: (("/always-approve") + " on\r") })
    // A mode grok does not declare fails closed.
    expect(() => providers.get('grok').planPostureSet('yolo')).toThrow('does not declare')
    // A Provider that declares no posture control refuses the operation rather than emitting a blind key.
    expect(() => providers.get('claude').planPostureSet('always-approve')).toThrow('does not expose a live posture control')
  })

  it('builds Antigravity resume launch with --conversation and --prompt-interactive', () => {
    const plan = providers.get('antigravity').buildResumeLaunch({
      workspacePath: fixturePath("tmp/work"),
      nativeHandle: { kind: 'provider', providerId: 'antigravity', sessionId: 'conv-123' },
      prompt: 'continue this task',
      args: ['--effort', 'high'],
      env: {}
    })
    expect(plan).toEqual({
      command: 'agy',
      args: ['--conversation', 'conv-123', '--effort', 'high', '--prompt-interactive', 'continue this task'],
      env: {}
    })
  })

  it('plans interactive prompt submission with the Provider terminal protocol', () => {
    expect(providers.get('codex').terminalHandshake).toEqual({
      query: '\u001b[?u',
      response: '\u001b[?0u'
    })
    expect(providers.get('codex').terminalPromptRender).toEqual({
      frameStart: '\u001b[?2026h',
      activeComposer: '›',
      frameEnd: '\u001b[?2026l'
    })
    expect(providers.get('codex').planPromptInput('continue')).toEqual({
      kind: 'render-then-submit', payload: '\u001b[200~continue\u001b[201~', renderedText: 'continue', submit: '\r'
    })
    expect(providers.get('codex').planPromptInput('line1\nline2')).toEqual({
      kind: 'render-then-submit',
      payload: '\u001b[200~line1\nline2\u001b[201~',
      renderedText: 'line1\nline2',
      submit: '\r'
    })
    expect(providers.get('codex').planPromptInput('line1\r\nline2')).toMatchObject({
      renderedText: 'line1\nline2'
    })
    expect(providers.get('codex').planPromptInput('text with \u001b escape')).toEqual({
      kind: 'render-then-submit',
      payload: '\u001b[200~text with \u241b escape\u001b[201~',
      renderedText: 'text with \u241b escape',
      submit: '\r'
    })
    for (const id of ['traex', 'hermes', 'pi'] as const) {
      expect(providers.get(id).terminalHandshake).toBeUndefined()
      expect(providers.get(id).terminalPromptRender).toBeUndefined()
      expect(providers.get(id).planPromptInput('continue')).toEqual({
        kind: 'single-phase', data: 'continue\r'
      })
      expect(providers.get(id).planPromptInput('line1\nline2')).toEqual({
        kind: 'single-phase', data: 'line1\nline2\r'
      })
      expect(providers.get(id).planPromptInput('text with \u001b escape')).toEqual({
        kind: 'single-phase', data: 'text with \u001b escape\r'
      })
    }
  })

  it.each(['codex', 'claude'] as const)(
    'makes %s explicitly own its typed terminal response protocol',
    (providerId) => {
      const provider = providers.get(providerId)
      // Only one-shot native callback decisions are declared. A persistent permission update
      // cannot be inferred from a terminal position or a generic tool-wide rule.
      const options = providerId === 'claude'
        ? [
            { id: 'allow-once', label: 'Allow once', kind: 'allow-once' as const },
            { id: 'reject-once', label: 'Deny', kind: 'reject-once' as const }
          ]
        : [
            { id: 'allow-once', label: 'Allow', kind: 'allow-once' as const },
            { id: 'reject-once', label: 'Deny', kind: 'reject-once' as const }
          ]
      const request = {
        kind: 'permission' as const,
        id: `${providerId}-permission`,
        agentSessionId: `${providerId}-session`,
        title: 'Allow command?',
        options,
        evidence: {
          source: 'native-hook' as const,
          observedAt: reshapeFixtureEpoch(0, 0, 1),
          run: { runId: `${providerId}-run` },
          hookReceiptId: `${providerId}-permission`
        }
      }
      const reply = (optionId: string) => provider.planInteractionResponse(request, {
        kind: 'permission' as const,
        requestId: request.id,
        decision: { outcome: 'selected' as const, optionId }
      })
      expect(reply('allow-once')).toEqual({ data: '1' })
      expect(provider.planInteractionResponse(request, {
        kind: 'permission',
        requestId: request.id,
        decision: { outcome: 'cancelled' }
      })).toEqual({ data: '\u001b' })
    }
  )

  it('probes the selected executable on the execution host', async () => {
    const probes: string[] = []
    await expect(providers.get('claude').probeCapabilities({
      async hasExecutable(executable) {
        probes.push(executable)
        return executable === fixturePath("opt/claude")
      }
    }, fixturePath("opt/claude"))).resolves.toMatchObject({
      providerId: 'claude',
      executable: fixturePath("opt/claude"),
      installed: true,
      capabilities: { providerResume: true }
    })
    expect(probes).toEqual([fixturePath("opt/claude")])
  })

  it('decides installed from the configured command, staying honest when it changed but is unavailable', async () => {
    // The installed verdict tracks the executable the user actually configured, never a hardcoded
    // provider default and never a string match: pointing the command at a present wrapper reports
    // installed, and pointing it at a path that does not resolve reports not installed. Both halves
    // matter — a bug fix that forced installed to true would be a different dishonesty.
    const probed: string[] = []
    const probe = {
      async hasExecutable(executable: string) {
        probed.push(executable)
        return executable === fixturePath("opt/wrappers/my-claude")
      }
    }
    await expect(providers.get('claude').probeCapabilities(probe, fixturePath("opt/wrappers/my-claude")))
      .resolves.toMatchObject({ executable: fixturePath("opt/wrappers/my-claude"), installed: true })
    await expect(providers.get('claude').probeCapabilities(probe, fixturePath("opt/wrappers/missing")))
      .resolves.toMatchObject({ executable: fixturePath("opt/wrappers/missing"), installed: false })
    await expect(providers.get('claude').probeCapabilities(probe))
      .resolves.toMatchObject({ executable: 'claude', installed: false })
    // The exact strings probed are the configured command, not the catalog default, for each call.
    expect(probed).toEqual([fixturePath("opt/wrappers/my-claude"), fixturePath("opt/wrappers/missing"), 'claude'])
  })

  it('builds provider-native resume argv only from a matching verified handle', () => {
    expect(providers.get('codex').buildResumeLaunch({
      workspacePath: fixturePath("tmp/work"),
      nativeHandle: { kind: 'provider', providerId: 'codex', sessionId: 'native-1' },
      prompt: 'continue now',
      args: ['--model', 'demo'],
      env: {}
    })).toEqual({
      command: 'codex',
      args: [...withCodexLaunchHooks(['--model', 'demo']).args, '--dangerously-bypass-hook-trust', 'resume', 'native-1', '--', 'continue now'],
      env: {}
    })
    expect(() => providers.get('pi').buildResumeLaunch({
      workspacePath: fixturePath("tmp/work"),
      nativeHandle: { kind: 'provider', providerId: 'pi', sessionId: 'native-2' },
      prompt: 'continue now',
      args: [],
      env: {}
    })).toThrow('session file')
    expect(() => providers.get('hermes').buildResumeLaunch({
      workspacePath: fixturePath("tmp/work"),
      nativeHandle: { kind: 'provider', providerId: 'hermes', sessionId: 'native-3' },
      prompt: 'continue now',
      args: [],
      env: {}
    })).toThrow('does not support')
  })

  it('omits the prompt argv token for semantic continuity recovery', () => {
    expect(providers.get('codex').buildResumeLaunch({
      workspacePath: fixturePath("tmp/work"),
      nativeHandle: { kind: 'provider', providerId: 'codex', sessionId: 'native-1' },
      args: ['--model', 'demo'],
      env: {}
    })).toEqual({
      command: 'codex',
      args: [...withCodexLaunchHooks(['--model', 'demo']).args, '--dangerously-bypass-hook-trust', 'resume', 'native-1'],
      env: {}
    })
    expect(providers.get('claude').buildResumeLaunch({
      workspacePath: fixturePath("tmp/work"),
      nativeHandle: { kind: 'provider', providerId: 'claude', sessionId: 'native-2' },
      args: ['--model', 'demo'],
      env: {}
    })).toEqual({
      command: 'claude',
      args: ['--resume', 'native-2', '--model', 'demo', '--plugin-dir', claudeManagedPlugin().directory],
      env: {}
    })
    expect(providers.get('pi').buildResumeLaunch({
      workspacePath: fixturePath("tmp/work"),
      nativeHandle: {
        kind: 'provider',
        providerId: 'pi',
        sessionId: 'native-3',
        transcriptPath: fixturePath("tmp/session.jsonl")
      },
      args: [],
      env: {}
    })).toEqual({
      command: 'pi',
      args: ['--session', fixturePath("tmp/session.jsonl")],
      env: {}
    })
  })

  it('carries the resolved launch posture into resume argv without breaking the positional prompt', () => {
    // The create path appends `resolveLaunchArgv(selection)` after the caller args; resume must do the
    // same so a narrowed sandbox / permission-mode survives the stop/resume boundary rather than
    // reverting to the Provider's default. Each Provider retains its native option and prompt syntax.
    const codex = providers.get('codex')
    const codexPosture = codex.resolveLaunchArgv({ sandbox: 'read-only', approval: 'never' })
    expect(codexPosture).toEqual(['--sandbox', 'read-only', '--ask-for-approval', 'never'])
    expect(codex.buildResumeLaunch({
      workspacePath: fixturePath("tmp/work"),
      nativeHandle: { kind: 'provider', providerId: 'codex', sessionId: 'native-1' },
      prompt: 'resume now',
      args: codexPosture,
      env: {}
    })).toEqual({
      command: 'codex',
      args: [
        ...withCodexLaunchHooks(['--sandbox', 'read-only', '--ask-for-approval', 'never']).args,
        '--dangerously-bypass-hook-trust', 'resume', 'native-1', '--', 'resume now'
      ],
      env: {}
    })

    const claude = providers.get('claude')
    const claudePosture = claude.resolveLaunchArgv({ 'permission-mode': 'plan' })
    expect(claudePosture).toEqual(['--permission-mode', 'plan'])
    expect(claude.buildResumeLaunch({
      workspacePath: fixturePath("tmp/work"),
      nativeHandle: { kind: 'provider', providerId: 'claude', sessionId: 'native-2' },
      prompt: 'resume now',
      args: claudePosture,
      env: {}
    })).toEqual({
      command: 'claude',
      // Claude places args before the positional prompt, so the flag pair precedes it — still valid.
      args: ['--resume', 'native-2', '--permission-mode', 'plan', 'resume now', '--plugin-dir',
        claudeManagedPlugin().directory],
      env: {}
    })
  })

  it('normalizes Antigravity hook events into structured activity and states', () => {
    const provider = providers.get('antigravity')
    const preInvocation = provider.normalizeHook({
      providerId: 'antigravity',
      agentSessionId: 'agy-session-1',
      runId: 'agy-run-1',
      receiptId: 'rcpt-1',
      eventName: 'PreInvocation',
      payload: { conversationId: 'native-agy-1', transcriptPath: fixturePath("tmp/agy.jsonl") }
    }, {})
    expect(preInvocation.status.state).toBe('working')
    expect(preInvocation.nativeHandle).toEqual({
      kind: 'provider',
      providerId: 'antigravity',
      sessionId: 'native-agy-1',
      transcriptPath: fixturePath("tmp/agy.jsonl")
    })

    const toolUse = provider.normalizeHook({
      providerId: 'antigravity',
      agentSessionId: 'agy-session-1',
      runId: 'agy-run-1',
      receiptId: 'rcpt-2',
      eventName: 'PreToolUse',
      payload: { toolCall: { name: 'ask_question', args: { questions: [{ question: 'Allow write?', options: ['Yes', 'No'] }] } } }
    }, {})
    expect(toolUse.status.state).toBe('waiting')
    expect(toolUse.timeline).toHaveLength(1)
    const toolMutation = toolUse.timeline[0]
    expect(toolMutation?.type).toBe('append')
    if (toolMutation?.type === 'append') {
      expect(toolMutation.item.kind).toBe('permission')
    }

    const stop = provider.normalizeHook({
      providerId: 'antigravity',
      agentSessionId: 'agy-session-1',
      runId: 'agy-run-1',
      receiptId: 'rcpt-3',
      eventName: 'Stop',
      payload: { terminationReason: 'model_stop', fullyIdle: true }
    }, {})
    expect(stop.status.state).toBe('running')
    expect(stop.semanticState).toBe('unknown')
    expect(stop.lifecycleEvent).toBeNull()
    expect(stop.timeline).toHaveLength(1)
    const stopMutation = stop.timeline[0]
    expect(stopMutation?.type).toBe('append')
    if (stopMutation?.type === 'append') {
      expect(stopMutation.item.kind).toBe('lifecycle')
      expect(stopMutation.item.title).toBe('Stop')
    }
  })

  it('generates Antigravity managed hook plan with global path, agentmux-status bundle, and tool schemas', () => {
    const plan = (new AgentProviderRegistry().get("antigravity").planManagedHooks!({ workspacePath: fixturePath("unused-workspace") })!)
    expect(plan.providerId).toBe('antigravity')
    expect(plan.mutations).toHaveLength(1)
    const mutation = plan.mutations[0]
    expect(mutation?.path).toBe(`${homedir()}/.gemini/config/hooks.json`)
    const parsed = JSON.parse(mutation?.content ?? '{}') as {
      'agentmux-status': Record<string, Array<{ type?: string; matcher?: string; hooks?: unknown[]; command?: string }>>
    }
    const bundle = parsed['agentmux-status']
    expect(bundle).toBeDefined()
    expect(bundle['PreInvocation']?.[0]?.type).toBe('command')
    expect(bundle['PreInvocation']?.[0]?.command).toContain('--event PreInvocation')
    expect(bundle['PreToolUse']?.[0]?.matcher).toBe('*')
    expect(bundle['PreToolUse']?.[0]?.hooks?.[0]).toMatchObject({ type: 'command' })
    // The shared ~/.gemini file must be merged, not overwritten — AgentMux owns only its bundle key.
    expect(mutation?.merge).toEqual({ kind: 'json-managed-events', key: 'agentmux-status' })
  })

  it('declares Codex Hooks on the launch, without a workspace config plan', () => {
    const provider = new AgentProviderRegistry().get('codex')
    expect(provider.planManagedHooks).toBeUndefined()
    const hooks = codexManagedHooks()
    expect(hooks.SubagentStart).toHaveLength(1)
    expect(hooks.SubagentStop).toHaveLength(1)
    expect(provider.buildLaunch({workspacePath:fixturePath('tmp/work'),prompt:'',args:[],env:{}}).args)
      .toContainEqual(expect.stringContaining('hooks.SubagentStop='))
  })

  it('carries every Claude Hook in a plugin under AgentMux state, never in the workspace', () => {
    const provider = new AgentProviderRegistry().get('claude')
    const plan = provider.planManagedHooks!({ workspacePath: fixturePath('tmp/work') })!
    expect(plan.providerId).toBe('claude')
    // The plan does not depend on the workspace: a different workspace yields the same plan.
    expect(provider.planManagedHooks!({ workspacePath: fixturePath('tmp/other') })).toEqual(plan)
    const plugin = join(defaultAgentMuxStateDirectory(), 'providers', 'claude', 'plugins') + sep
    expect(plan.mutations.length).toBeGreaterThan(0)
    for (const mutation of plan.mutations) expect(mutation.path.startsWith(plugin)).toBe(true)
    const hooksFile = plan.mutations.find(mutation => mutation.path.endsWith(join('hooks', 'hooks.json')))!
    const parsed = JSON.parse(hooksFile.content) as {
      modules: string[]; hooks: Record<string, Array<{ matcher?: string; hooks?: Array<{ command?: string; timeout?: number }> }>>
    }
    expect(parsed.modules).toEqual(['./register.js'])
    for (const eventName of ['SessionStart', 'PermissionRequest', 'SubagentStart', 'SubagentStop']) {
      expect(parsed.hooks[eventName]?.[0]?.hooks?.[0]?.command).toContain('"$AGENTMUX_HOOK_RUNNER" --launch-scoped')
    }
    expect(parsed.hooks['PreToolUse']?.[0]?.matcher).toBe('*')
    // Non-tool lifecycle events carry no matcher.
    expect(parsed.hooks['SessionStart']?.[0]?.matcher).toBeUndefined()
  })

  it('resolves the managed hook plan for JSON- and YAML-config native providers, null for the rest', () => {
    // Codex has no workspace plan; Claude owns plugin files under AgentMux state; Antigravity owns its global config fragment.
    expect(new AgentProviderRegistry().get('codex').planManagedHooks).toBeUndefined()
    expect((new AgentProviderRegistry().get('claude').planManagedHooks?.({ workspacePath: fixturePath("tmp/work") }) ?? null)?.mutations[0]?.path.startsWith(join(defaultAgentMuxStateDirectory(), 'providers', 'claude', 'plugins'))).toBe(true)
    expect((new AgentProviderRegistry().get('antigravity').planManagedHooks?.({ workspacePath: fixturePath("tmp/work") }) ?? null)?.providerId).toBe('antigravity')
    // hermes writes into its global ~/.hermes: the YAML config plus the consent allowlist (two mutations).
    const hermesPlan = (new AgentProviderRegistry().get('hermes').planManagedHooks?.({ workspacePath: fixturePath("tmp/work") }) ?? null)
    expect(hermesPlan?.providerId).toBe('hermes')
    expect(hermesPlan?.mutations.map((mutation) => mutation.path.replace(homedir(), '~'))).toEqual([
      '~/.hermes/config.yaml',
      '~/.hermes/shell-hooks-allowlist.json'
    ])
    expect(hermesPlan?.mutations[0]?.merge).toEqual({ kind: 'yaml-managed-events' })
    expect(hermesPlan?.mutations[1]?.merge).toEqual({ kind: 'json-managed-approvals' })
    // A launch env carrying HERMES_HOME repoints the install to that dir directly (no `.hermes` append) —
    // hermes reads its config dir from $HERMES_HOME, so the installer must target the same dir the process
    // will read. This is the isolation lever the real-hermes e2e leans on.
    const scopedPlan = (new AgentProviderRegistry().get('hermes').planManagedHooks?.({ workspacePath: fixturePath("tmp/work"), env: { HERMES_HOME: fixturePath("tmp/scratch-hermes") } }) ?? null)
    expect(scopedPlan?.mutations.map((mutation) => mutation.path)).toEqual([
      fixturePath("tmp/scratch-hermes/config.yaml"),
      fixturePath("tmp/scratch-hermes/shell-hooks-allowlist.json")
    ])
    // pi 现在有 plan builder：它装一份自己独占的 in-process JS 扩展。用 env 把 agent dir 指到临时目录，
    // 免得这条断言依赖跑测试那台机器的 home。
    const piPlan = (new AgentProviderRegistry().get('pi').planManagedHooks?.({ workspacePath: fixturePath("tmp/work"), env: { PI_CODING_AGENT_DIR: fixturePath("tmp/scratch-pi") } }) ?? null)
    expect(piPlan?.providerId).toBe('pi')
    expect(piPlan?.mutations.map((mutation) => mutation.path)).toEqual([fixturePath("tmp/scratch-pi/extensions/agentmux.js")])
    // kimi 声明 native hook 但没有 plan builder（TOML 配置面，见 providers/kimi.ts 那段），于是解析成
    // null、不被自动安装。非 hook 的 Provider 同理。
    expect((new AgentProviderRegistry().get('kimi').planManagedHooks?.({ workspacePath: fixturePath("tmp/work") }) ?? null)).toBeNull()
    expect((new AgentProviderRegistry().get('traex').planManagedHooks?.({ workspacePath: fixturePath("tmp/work") }) ?? null)).toBeNull()
  })

  it('keeps launch-carried commands independent of the installation and preserves remaining native carriers', () => {
    const codexCommand = codexManagedHooks().SessionStart[0]!.hooks[0]!.command
    expect(codexCommand).toContain('ELECTRON_RUN_AS_NODE=1')
    expect(codexCommand).toContain('AGENTMUX_HOOK_PROVIDER=')
    expect(codexCommand).toContain('codex')
    expect(codexCommand).not.toContain(process.execPath)
    expect(codexCommand).not.toContain('agentmux-hook.js')
    expect(codexCommand).toContain('"$AGENTMUX_HOOK_RUNNER" --launch-scoped')

    const antigravityCommand = (
      JSON.parse((new AgentProviderRegistry().get("antigravity").planManagedHooks!({ workspacePath: fixturePath("unused-workspace") })!).mutations[0]?.content ?? '{}') as {
        'agentmux-status': Record<string, Array<{ command?: string }>>
      }
    )['agentmux-status']['PreInvocation']?.[0]?.command ?? ''
    expect(antigravityCommand).toContain('ELECTRON_RUN_AS_NODE=1')
    expect(antigravityCommand).toContain('AGENTMUX_HOOK_PROVIDER=')
    expect(antigravityCommand).toContain('antigravity')
    expect(antigravityCommand).not.toContain(process.execPath)
  })

  it('declares an explicit interpreter argv for Hermes shell=False and the same exact native approval pair', () => {
    const command = (
      JSON.parse((new AgentProviderRegistry().get("hermes").planManagedHooks!({ workspacePath: fixturePath("unused-workspace"), env: { HERMES_HOME: fixturePath("tmp/fake-home") } })!).mutations[0]?.content ?? '{}') as {
        hooks: Record<string, Array<{ command?: string }>>
      }
    ).hooks['pre_tool_call']?.[0]?.command ?? ''
    expect(command.startsWith('/bin/sh -c ')).toBe(true)
    expect(command).toContain('ELECTRON_RUN_AS_NODE=1')
    expect(command).toContain('AGENTMUX_HOOK_PROVIDER=')
    expect(command).toContain('hermes')
    expect(command).toContain('$AGENTMUX_HOOK_NODE')
    expect(command).not.toContain('agentmux-hook.js')
    // The allowlist approval must gate the SAME command string, byte-for-byte — hermes matches (event,
    // command) exactly, so any divergence would leave the hook un-approved and silently skipped.
    const approvals = (
      JSON.parse((new AgentProviderRegistry().get("hermes").planManagedHooks!({ workspacePath: fixturePath("unused-workspace"), env: { HERMES_HOME: fixturePath("tmp/fake-home") } })!).mutations[1]?.content ?? '{}') as {
        approvals: Array<{ event?: string; command?: string }>
      }
    ).approvals
    expect(approvals).toContainEqual({ event: 'pre_tool_call', command })
    // Approvals carry ONLY {event, command} — no timestamps — so the merge stays pure for the installer's
    // unchanged-hash guard, and we never write the global auto-accept opt-in.
    expect(approvals.every((approval) => Object.keys(approval).sort().join(',') === 'command,event')).toBe(true)
  })

  it('projects launch options only for providers that declare them (absence hides the control)', () => {
    const catalog = new Map(providers.catalog().map((provider) => [provider.id, provider.launchOptions]))
    // Each option comes from the Provider's native flag or interaction path.
    expect(catalog.get('codex')?.map((option) => option.id)).toEqual(['sandbox', 'approval'])
    // claude declares model + effort ahead of permission-mode; both --model and --effort are enumerated by
    // `claude --help`, so they are honestly declared (declaration order is what resolveLaunchArgv locks).
    expect(catalog.get('claude')?.map((option) => option.id)).toEqual(['model', 'effort', 'permission-mode'])
    expect(catalog.get('gemini')?.map((option) => option.id)).toEqual(['approval-mode'])
    expect(catalog.get('grok')?.map((option) => option.id)).toEqual(['interaction', 'permission-mode'])
    expect(catalog.get('traex')?.map((option) => option.id)).toEqual(['sandbox', 'permission-mode'])
    expect(catalog.get('hermes')?.map((option) => option.id)).toEqual(['yolo'])
    expect(catalog.get('antigravity')?.map((option) => option.id)).toEqual(['interaction', 'sandbox'])
    expect(catalog.get('cursor')?.map((option) => option.id)).toEqual(['mode', 'sandbox', 'approvals'])
    expect(catalog.get('pi')?.map(option => option.id)).toEqual(['interaction'])
  })

  it('LAUNCH_OPTIONS_BY_PROVIDER_ID answers for every Provider exactly what its catalog entry declares', () => {
    // 这张映射是给拿不到 Provider 本体的调用方用的——Desktop 的浏览器 preview 就是那个调用方，
    // 它导不了真 catalog（node:path / node:crypto 会进浏览器包），只能按 id 查。
    //
    // 它是手写的，所以必然会漂：漏掉一个 Provider 时，preview 会静默隐藏那个 Provider 的启动选项
    // 控件，而 Provider 侧一切正常，两边各自全绿。这条正是那次事故的形状——preview 曾用
    // `id === 'codex' ? … : id === 'claude' ? … : []` 回答，把另外六个有声明的 Provider 全藏了。
    //
    // 判据是**逐 Provider 与真 catalog 相等**，不是重数一遍 option id（上面那条已经在数了，
    // 再数一遍只会让两处一起漂）。两族（映射里有 / 映射里无）的并集必须是全部 Provider，
    // 否则漏掉的那个既不被"相等"守也不被"为空"守。
    const catalog = new Map(providers.catalog().map((provider) => [provider.id, provider.launchOptions]))
    const declared: string[] = []
    const empty: string[] = []
    for (const [id, options] of catalog) {
      const mapped = LAUNCH_OPTIONS_BY_PROVIDER_ID[id]
      if (options.length > 0) {
        declared.push(id)
        // 映射给的是 DECLARATION（带 argv），catalog 给的是 DESCRIBE 投影（无 argv），
        // 所以按 option id 与每个 option 的 choice id 序列比对——这是两半共有的部分。
        expect(mapped, `${id} declares launch options but the map has none`).toBeDefined()
        expect(mapped!.map((option) => option.id)).toEqual(options.map((option) => option.id))
        expect(mapped!.map((option) => option.choices.map((choice) => choice.id)))
          .toEqual(options.map((option) => option.choices.map((choice) => choice.id)))
      } else {
        empty.push(id)
        // 不声明的 Provider 在映射里必须**缺席**，而不是映射成空数组：那样查不出"忘了加"与
        // "确实没有"的区别。
        expect(mapped, `${id} declares no launch options, so the map must not list it`).toBeUndefined()
      }
    }
    // 两族并集就是全集：任何一个 Provider 都落进了上面某一侧，没有谁被跳过。
    expect([...declared, ...empty].sort()).toEqual([...catalog.keys()].sort())
    // 且映射里不许有 catalog 之外的 id——一个改了名的 Provider 会在这里露出来。
    expect(Object.keys(LAUNCH_OPTIONS_BY_PROVIDER_ID).sort()).toEqual(declared.sort())
  })

  it('projects the DESCRIBE half without leaking any argv across the catalog', () => {
    const codex = new Map(providers.catalog().map((provider) => [provider.id, provider]))
    const sandbox = codex.get('codex')?.launchOptions.find((option) => option.id === 'sandbox')
    expect(sandbox?.choices.map((choice) => choice.id)).toEqual([
      'read-only', 'workspace-write', 'danger-full-access'
    ])
    // The serializable descriptor carries labels/tiers the UI renders, never the launch argv.
    for (const choice of sandbox?.choices ?? []) {
      expect('argv' in choice).toBe(false)
      expect(typeof choice.label).toBe('string')
    }
    expect(sandbox?.choices.find((choice) => choice.id === 'danger-full-access')?.tier).toBe('danger')
  })

  it('resolves declared launch-option argv through the provider and composes two options', () => {
    // Verified against `codex --help`: `--sandbox <mode>` and `--ask-for-approval <policy>`.
    expect(providers.get('codex').resolveLaunchArgv({ sandbox: 'workspace-write' }))
      .toEqual(['--sandbox', 'workspace-write'])
    expect(providers.get('codex').resolveLaunchArgv({ sandbox: 'read-only', approval: 'never' }))
      .toEqual(['--sandbox', 'read-only', '--ask-for-approval', 'never'])
    // Verified against `claude --help`: `--model <alias>` enumerates fable/opus/sonnet, `--effort <level>`
    // enumerates low..max, and `--permission-mode <mode>`. Each resolves to its exact flag pair on its own.
    expect(providers.get('claude').resolveLaunchArgv({ 'permission-mode': 'plan' }))
      .toEqual(['--permission-mode', 'plan'])
    expect(providers.get('claude').resolveLaunchArgv({ model: 'opus' }))
      .toEqual(['--model', 'opus'])
    expect(providers.get('claude').resolveLaunchArgv({ effort: 'high' }))
      .toEqual(['--effort', 'high'])
    // All three selected compose in DECLARATION order (model, effort, permission-mode) regardless of the
    // key order the selection was serialized in — this locks the argv the spawn path appends.
    expect(providers.get('claude').resolveLaunchArgv({ 'permission-mode': 'plan', effort: 'max', model: 'sonnet' }))
      .toEqual(['--model', 'sonnet', '--effort', 'max', '--permission-mode', 'plan'])
  })

  it('fails closed when a launch-option selection names an option or choice the provider never declared', () => {
    // A provider with no options rejects any selection rather than silently dropping it.
    expect(() => providers.get('pi').resolveLaunchArgv({ sandbox: 'read-only' }))
      .toThrowError(/does not declare launch option 'sandbox'/)
    // A provider that declares other options still rejects one it never offered.
    expect(() => providers.get('cursor').resolveLaunchArgv({ 'permission-mode': 'plan' }))
      .toThrowError(/does not declare launch option 'permission-mode'/)
    // A declared option rejects an un-offered choice.
    expect(() => providers.get('codex').resolveLaunchArgv({ sandbox: 'yolo' }))
      .toThrowError(/has no choice 'yolo'/)
    // An empty selection contributes nothing.
    expect(providers.get('codex').resolveLaunchArgv({})).toEqual([])
  })

  it('resolves cursor to its verified argv, with the prompt still positional', () => {
    // cursor-agent `--mode <plan|ask>`, `--sandbox <enabled|disabled>`, `--force` — each verified
    // against the installed binary's own --help.
    const cursor = providers.get('cursor')
    const argv = cursor.resolveLaunchArgv({ mode: 'plan', sandbox: 'enabled', approvals: 'force' })
    expect(argv).toEqual(['--mode', 'plan', '--sandbox', 'enabled', '--force'])
    // cursor-agent takes the prompt positionally, so the resolved flags fold in ahead of it.
    expect(cursor.buildLaunch({
      workspacePath: fixturePath("repo"), prompt: 'ship it', args: argv, env: {}
    }).args).toEqual(['--mode', 'plan', '--sandbox', 'enabled', '--force', 'ship it'])
    // The permissive defaults contribute nothing, leaving the CLI's own default posture intact.
    expect(cursor.resolveLaunchArgv({ mode: 'default', approvals: 'default' })).toEqual([])
  })

  it('resolves the batch-two launch options to their exact verified argv, folded into buildArgs', () => {    // gemini `--approval-mode <default|auto_edit|yolo|plan>` — verified against the installed binary.
    // -y/--yolo is an alias for approval-mode yolo, so it is NOT a second option.
    const gemini = providers.get('gemini')
    expect(gemini.resolveLaunchArgv({ 'approval-mode': 'plan' })).toEqual(['--approval-mode', 'plan'])
    expect(gemini.resolveLaunchArgv({ 'approval-mode': 'yolo' })).toEqual(['--approval-mode', 'yolo'])
    // gemini front-loads --prompt-interactive; the resolved argv folds in AFTER the prompt via buildArgs.
    expect(gemini.buildLaunch({
      workspacePath: fixturePath("tmp/work"), prompt: 'go', args: gemini.resolveLaunchArgv({ 'approval-mode': 'yolo' }), env: {}
    })).toEqual({ command: 'gemini', args: ['--prompt-interactive', 'go', '--approval-mode', 'yolo'], env: {} })

    // grok `--permission-mode <default|acceptEdits|auto|dontAsk|bypassPermissions|plan>` — verified.
    // The launch option is the spawn-time analogue of grok's live /always-approve posture control.
    const grok = providers.get('grok')
    expect(grok.resolveLaunchArgv({ 'permission-mode': 'bypassPermissions' }))
      .toEqual(['--permission-mode', 'bypassPermissions'])
    // grok's `--` separator still guards a flag-looking prompt with the posture argv folded in.
    expect(grok.buildLaunch({
      workspacePath: fixturePath("tmp/work"), prompt: '--version', args: grok.resolveLaunchArgv({ 'permission-mode': 'plan' }), env: {}
    })).toEqual({ command: 'grok', args: ['--permission-mode', 'plan', '--', '--version'], env: {} })

    // traex `--sandbox` and `--permission-mode` — full permission-mode enum confirmed by reading the
    // complete --help past the truncating long descriptions: default | bypass_permissions | auto.
    const traex = providers.get('traex')
    expect(traex.resolveLaunchArgv({ sandbox: 'workspace-write' })).toEqual(['--sandbox', 'workspace-write'])
    expect(traex.resolveLaunchArgv({ 'permission-mode': 'bypass_permissions' }))
      .toEqual(['--permission-mode', 'bypass_permissions'])
    // Two options compose in declaration order.
    expect(traex.resolveLaunchArgv({ sandbox: 'read-only', 'permission-mode': 'auto' }))
      .toEqual(['--sandbox', 'read-only', '--permission-mode', 'auto'])

    // hermes `--yolo` is boolean: the conservative default contributes NO argv, the yolo choice the flag.
    const hermes = providers.get('hermes')
    expect(hermes.resolveLaunchArgv({ yolo: 'default' })).toEqual([])
    expect(hermes.resolveLaunchArgv({ yolo: 'yolo' })).toEqual(['--yolo'])
    // Folded into hermes' chat/query/tui argv shape.
    expect(hermes.buildLaunch({
      workspacePath: fixturePath("tmp/work"), prompt: 'inspect', args: hermes.resolveLaunchArgv({ yolo: 'yolo' }), env: {}
    })).toEqual({ command: 'hermes', args: ['chat', '--query', 'inspect', '--yolo', '--tui'], env: {} })

    // antigravity `--sandbox` is boolean: default off contributes NO argv, sandboxed adds the flag.
    const agy = providers.get('antigravity')
    expect(agy.resolveLaunchArgv({ sandbox: 'default' })).toEqual([])
    expect(agy.resolveLaunchArgv({ sandbox: 'sandboxed' })).toEqual(['--sandbox'])
  })

  it('tiers the batch-two danger choices honestly and never leaks argv through the DESCRIBE half', () => {
    const catalog = new Map(providers.catalog().map((provider) => [provider.id, provider]))
    const tier = (providerId: string, optionId: string, choiceId: string) =>
      catalog.get(providerId)?.launchOptions
        .find((option) => option.id === optionId)?.choices
        .find((choice) => choice.id === choiceId)?.tier
    // A mode that bypasses approval or sandboxing is 'danger'.
    expect(tier('gemini', 'approval-mode', 'yolo')).toBe('danger')
    expect(tier('grok', 'permission-mode', 'bypassPermissions')).toBe('danger')
    expect(tier('traex', 'sandbox', 'danger-full-access')).toBe('danger')
    expect(tier('traex', 'permission-mode', 'bypass_permissions')).toBe('danger')
    expect(tier('hermes', 'yolo', 'yolo')).toBe('danger')
    // agy: enabling the sandbox ADDS containment, so it is the safe tier; the unsandboxed default is caution.
    expect(tier('antigravity', 'sandbox', 'sandboxed')).toBe('safe')
    expect(tier('antigravity', 'sandbox', 'default')).toBe('caution')
    // The conservative default is 'safe'.
    expect(tier('gemini', 'approval-mode', 'default')).toBe('safe')
    expect(tier('grok', 'permission-mode', 'default')).toBe('safe')
    expect(tier('traex', 'sandbox', 'read-only')).toBe('safe')
    // The DESCRIBE half the catalog projects never carries the launch argv.
    for (const providerId of ['gemini', 'grok', 'traex', 'hermes', 'antigravity'] as const) {
      for (const option of catalog.get(providerId)?.launchOptions ?? []) {
        for (const choice of option.choices) {
          expect('argv' in choice).toBe(false)
        }
      }
    }
  })
})
