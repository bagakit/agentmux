import { describe, expect, it } from 'vitest'
import {
  composeAgentLaunchPrompt
} from '../../../packages/core/src/agent-outbound-message.js'
import {
  agentMuxBaseHelp,
  agentMuxCliHelpCatalog,
  agentMuxBaseSkill,
  agentMuxCommandHelp
} from '../../../packages/core/src/agentmux-cli-help.js'
import { agentMuxModuleSkill } from '../../../packages/core/src/agentmux-cli-module-skills.js'
import { AGENTMUX_CLI_COMMANDS, parseAgentMuxCliInvocation } from '../../../packages/core/src/agentmux-cli-commands.js'
import {
  directionalNeighbor,
  type DirectionalNeighborInput
} from '../src/renderer/src/lib/directional-addressing.js'

// Follow the same path as a new Agent. Placement belongs to space --skill,
// executable parameters to the registered command, discovery to the launch prompt.
const SPACE_SKILL = agentMuxModuleSkill('space')!

/** 取 skill 里一个带右界的小节，避免只取左界让邻节顶上（见记忆 section-slice-without-right-bound）。 */
function skillSection(startHeader: string, endHeader: string): string {
  const start = SPACE_SKILL.indexOf(startHeader)
  if (start < 0) return ''
  const end = SPACE_SKILL.indexOf(endHeader, start + startHeader.length)
  return end < 0 ? '' : SPACE_SKILL.slice(start, end)
}

const launchGuide = composeAgentLaunchPrompt('do the work', true).text

function splitView(): DirectionalNeighborInput {
  return {
    regionId: 'left',
    tabId: 'tab-2',
    tabOrder: ['tab-1', 'tab-2', 'tab-3'],
    regions: [
      { regionId: 'left', bounds: { x: 0, y: 0, width: 0.5, height: 1 } },
      { regionId: 'right', bounds: { x: 0.5, y: 0, width: 0.5, height: 1 } }
    ]
  }
}

function unsplitView(): DirectionalNeighborInput {
  return {
    regionId: 'only',
    tabId: 'tab-2',
    tabOrder: ['tab-1', 'tab-2', 'tab-3'],
    regions: [{ regionId: 'only', bounds: { x: 0, y: 0, width: 1, height: 1 } }]
  }
}

describe('T-006 注入引导：可发现自定义 Executor 与移动命令', () => {
  it('移动命令从实际注册表派生，skill 逐个教出对象语法和原执行身份保全', () => {
    const registry = new Map(AGENTMUX_CLI_COMMANDS.map(command => [command.method, command.summary]))
    expect(registry.size).toBeGreaterThan(0)
    // 不写死 'promote'：从"某个 Region 搬进一个 Tab"这个语义在注册表里认出移动动词。
    const moveCommands = [...registry].filter(([, desc]) => /region[\s\S]*into[\s\S]*tab/i.test(desc)).map(([method]) => method)
    expect(moveCommands.length).toBeGreaterThan(0) // 扫描非空
    // 注入的确切用法面必须教出每一个移动动词——新增一个移动动词到注册表却不在 skill 教，这里红。
    for (const method of moveCommands) {
      expect(SPACE_SKILL).toContain(`amux ${method.replaceAll('.', ' ')} --region`)
    }
    // 且它教的是"移动/搬出"，不是"再开一份"——promote 不碰 Run。
    const section = skillSection('## Move a Region into its own Tab', '## Read what is in a direction')
    expect(section.length).toBeGreaterThan(0)
    expect(section).toMatch(/never starts, stops, or restarts/i)
    expect(section).toMatch(/do not duplicate[\s\S]*cwd, Host, Session or Run/i)
    expect(section).toContain('--from-display-workspace')
    expect(section).toContain('--from-group')
    expect(launchGuide).toContain('space --skill')
  })

  it('目录列出每个模块，命令帮助指向实际负责的模块', () => {
    const directory = agentMuxBaseSkill()
    const help = agentMuxBaseHelp()
    const catalog = new Map(agentMuxCliHelpCatalog().map(entry => [entry.path, entry]))
    for (const { method } of AGENTMUX_CLI_COMMANDS) {
      const entry = catalog.get(method)!
      expect(entry, method).toBeDefined()
      expect(help).toContain(`  amux ${method.split('.')[0]}\n`)
      expect(directory).toContain(`amux ${entry.module} --skill`)
      expect(agentMuxCommandHelp(method)).toContain(`amux ${entry.module} --skill`)
    }
  })

  it('配置与打开 Executor 的说明能从启动引导找到实际查询命令', () => {
    expect(launchGuide).toContain('space --skill')
    expect(agentMuxModuleSkill('agent')).toContain('amux space --skill')
    expect(SPACE_SKILL).toMatch(/configured executor[\s\S]{0,120}amux settings executors ls[\s\S]{0,80}exact ID/i)
    expect(agentMuxCommandHelp('settings.executors.ls')).toContain('amux settings executors ls')
  })

  it('空间示例经实际 CLI parser 接受，不把旧 flag 或虚构目的地教给 Agent', async () => {
    const section = skillSection('## Choose a split from the visible layout', '## Confirm the actual destination')
    expect(section.length).toBeGreaterThan(0)
    const examples = [...section.matchAll(/^amux ([^\n]+)$/gm)].map(match => match[1]!)
    expect(examples.length).toBeGreaterThan(0)
    for (const example of examples) {
      const parsed = await parseAgentMuxCliInvocation(example.split(' '))
      expect(AGENTMUX_CLI_COMMANDS).toContain(parsed.command)
    }
  })

  it('从启动引导到 Browser 手册再到页面程序的实际用法和授权', () => {
    expect(launchGuide).toContain('browser --skill')
    expect(launchGuide).not.toContain('browser run --browser')
    const browser = agentMuxModuleSkill('browser')!
    expect(browser).toContain('Reuse the Browser already confirmed for this task')
    expect(browser).toContain('Read its actual target/capabilities before')
    expect(browser).toContain('amux --help --full browser run')
    const run = agentMuxCommandHelp('browser.run', 'full')!
    expect(run).toContain('amux browser run --browser')
    expect(run).toContain('snapshot()')
    expect(run).toContain('Settings › Agent › Access & Permissions')
  })
})

describe('T-006 区分"导航到 Tab"与"可见的 Region"', () => {
  it('行为：分栏时方向落在可见 Region，没分栏才退到相邻 Tab——两种不同的位置', () => {
    // 分了栏，"右边"是眼睛看得见的那一格 Region。
    expect(directionalNeighbor(splitView(), 'right')).toEqual({ kind: 'region', regionId: 'right' })
    // 没分栏，"右边"退到 Tab 条上相邻的那张 Tab（导航到另一张完整 View）。
    expect(directionalNeighbor(unsplitView(), 'right')).toEqual({ kind: 'tab', tabId: 'tab-3' })
  })

  it('行为：上/下永远不指 Tab（Tab 条是一维水平序列）', () => {
    expect(directionalNeighbor(unsplitView(), 'up')).toEqual({ kind: 'none' })
    expect(directionalNeighbor(unsplitView(), 'down')).toEqual({ kind: 'none' })
  })

  it('引导教出这个区分而非混为一谈：分栏→可见 Region，无分栏→相邻 Tab，上下不指 Tab', () => {
    const section = skillSection('## Read what is in a direction', '## Confirm the actual destination')
    expect(section.length).toBeGreaterThan(0) // 扫描非空
    expect(section).toMatch(/split[\s\S]*visible Region/i)
    expect(section).toMatch(/nothing is split[\s\S]*adjacent Tab/i)
    expect(section).toMatch(/not the\s+same/i) // 明说是两个不同的位置
    expect(section).toMatch(/Up and down never name a Tab/i)
    expect(launchGuide).toContain('inspect your exact Region')
    expect(agentMuxBaseSkill()).toContain('Inspect the whole Tab and neighbors')
  })
})

describe('T-006 以方向、可读性、最小扰动决策并回读', () => {
  it('启动提示提供空间入口，空间手册要求核对身份与回执', () => {
    expect(launchGuide).toContain('space --skill')
    expect(SPACE_SKILL).toMatch(/directional Region in that same Tab[\s\S]*readable together/)
    expect(SPACE_SKILL).toContain('Preserve existing content, readable text/actions and later human focus')
    expect(SPACE_SKILL).toContain('Keep the original page, user input')
    expect(SPACE_SKILL).toContain('confirm the returned Browser, Tab, Region and navigation receipt')
  })

  it('空间手册要求以实际回执确认移动落点', () => {
    const section = skillSection('## Confirm the actual destination', '## Save a Category or ordinary Topic avatar')
    expect(section.length).toBeGreaterThan(0)
    expect(section).toMatch(/after any move inspect the result/i)
    expect(section).toContain('--display-workspace')
    expect(section).toContain('--group')
    expect(section).toContain('space inspect --operation-id OPERATION')
    expect(section).toMatch(/unknown[\s\S]*unconfirmed[\s\S]*do not blindly retry/i)
    const splitGuide = skillSection('## Choose a split from the visible layout', '## Move a Region into its own Tab')
    expect(splitGuide.length).toBeGreaterThan(0)
    expect(splitGuide).toContain('inspected anchor and a readable direction')
    const placement = skillSection('Before opening an Agent or file', 'For web pages,')
    expect(placement).toContain('whole visible layout')
    expect(placement).toContain('Preserve existing content, readable text/actions and later human focus')
    for (const path of ['space', 'space.mv', 'space.promote', 'agent.open', 'file.open']) {
      const help = agentMuxCommandHelp(path)
      expect(help, path).not.toBeNull()
      expect(help).toContain('amux space --skill')
    }
  })
})

describe('T-006 不列窄宽特例（负向要求要真的咬）', () => {
  const directionSection = skillSection('## Choose a split from the visible layout', '## Confirm the actual destination')
  const spatialText = `${launchGuide}\n${directionSection}`

  it('正向承重：引导把"拆哪格"委托给 Agent 对可见版面的判断，而不是按尺寸给规则', () => {
    expect(skillSection('Before opening an Agent or file', 'For web pages,')).toContain('Choose the exact anchor and direction from content and current geometry')
  })

  it('负向边界：不枚举窄/宽尺寸特例、不要求面积相等', () => {
    expect(launchGuide.length).toBeGreaterThan(0)
    expect(directionSection.length).toBeGreaterThan(0)
    for (const forbidden of [/\bnarrow\b/i, /\bwide\b/i, /窄/, /宽/, /equal area/i, /same size/i, /面积相等/]) {
      expect(spatialText).not.toMatch(forbidden)
    }
  })
})
