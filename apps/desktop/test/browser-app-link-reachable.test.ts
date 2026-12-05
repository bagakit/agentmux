import { describe, expect, it, vi } from 'vitest'
import { agentMuxModuleSkill } from '../../../packages/core/src/agentmux-cli-module-skills.js'
import { agentMuxCommandHelp } from '../../../packages/core/src/agentmux-cli-help.js'
import { composeAgentLaunchPrompt } from '../../../packages/core/src/agent-outbound-message.js'
import { visibleSettingsSections } from '../src/renderer/src/components/SettingsPanel.js'
import { appLinkRefusedMessage } from '../src/main/browser-app-link.js'

vi.hoisted(() => vi.stubGlobal('__AGENTMUX_WEB_PREVIEW__', true))

function refusalSectionName(): string | null {
  const match = appLinkRefusedMessage('alphaapp').match(/Settings\s*›\s*([A-Za-z ]+?)(?:\.|$)/u)
  return match?.[1]?.trim() ?? null
}

describe('应用链接：拒绝点名的位置真的到得了', () => {
  it('拒绝文案点名了一个 Settings 小节，而且说的是「怎么撤回」', () => {
    const message = appLinkRefusedMessage('alphaapp')
    // 前提自检：这条判据的靶子还在。整句被重写时下面取名字会得到 null，而 null 在「没点名」
    // 与「判据坏了」之间不可区分，所以先把在场判掉。
    expect(message, '拒绝文案里连 scheme 都没说，用户不知道是哪一类链接被挡了').toContain('alphaapp')
    expect(refusalSectionName(), '拒绝没点名具体是 Settings 的哪一节，用户只能自己翻').not.toBeNull()

    // 点名位置还不够：得说清在那儿做什么。「去 Settings 看看」是一句无法行动的话。
    expect(message.toLowerCase(), '没说到那儿之后要做什么动作').toMatch(/forget/u)
  })

  it('被点名的那一节在 Settings 里真的存在，而且搜得出来', () => {
    const named = refusalSectionName()
    expect(named, '文案没点名，前一条已解释').not.toBeNull()

    // 用户找这一节的实际路径就是搜索框，所以判据走组件真正调用的那个过滤函数，
    // 不是「SECTIONS 里有没有这个字符串」。
    const matched = visibleSettingsSections(named!).map((section) => section.id)
    expect(matched, `拒绝让用户去 Settings › ${named}，但搜 “${named}” 一节都搜不出来`).not.toHaveLength(0)
    expect(matched, `搜 “${named}” 没搜到 browser 这一节`).toContain('browser')

    // 反向挡板：若过滤退化成恒返回全部，上面两条会恒真。
    expect(visibleSettingsSections('zzzznotakeyword'), '搜索没在过滤——上面两条恒真').toEqual([])
  })

  // settings-browser-draft mounts this panel and follows Forget through the actual owner.
  it('启动引导和命令帮助指向同一份应用链接说明', () => {
    const launch = composeAgentLaunchPrompt('Read the page', true).text
    expect(launch).toContain('browser --skill')
    expect(launch).not.toContain('browser run --browser')
    for (const command of ['browser.open', 'browser.run']) {
      expect(agentMuxCommandHelp(command)).toContain('amux browser --skill')
    }
    const skill = agentMuxModuleSkill('browser')!.replace(/\s+/gu, ' ')
    expect(skill).toContain('desktop app link can leave pageInfo().url unchanged')
    expect(skill).toContain('Do not retry a click on that evidence alone')
    expect(skill).toContain('asks the person unless it has a saved choice for that scheme')
    expect(skill).toContain('Only the person can answer')
    expect(skill).toContain('Settings › ' + refusalSectionName())
    expect(agentMuxCommandHelp('settings.browser-links.forget')).toContain('next link asks again')
  })
})
