import { agentMuxCommandHelp } from '../../../packages/core/src/agentmux-cli-help.js'
import { agentMuxModuleSkill } from '../../../packages/core/src/agentmux-cli-module-skills.js'
import { describe, expect, it } from 'vitest'
import { BROWSER_PAGE_CAPABILITY_NAMES } from '@agentmux/core'
import { BROWSER_PAGE_FUNCTION_NAMES } from '@agentmux/browser/operations'

describe('Agent 驱动页面：文档与实现自洽', () => {
  it('keeps message delivery separate from Browser ref input and GUI workarounds', () => {
    expect(agentMuxModuleSkill('message')).toContain('Never inject terminal input')
    const browser = agentMuxCommandHelp('browser.run', 'full')
    expect(browser).toContain('Elements are addressed by the refs a snapshot hands you')
    expect(browser).toContain('Do not guess another Browser or use GUI input')
  })

  it('lists precisely the injected page functions in the program manual linked by the skill', () => {
    expect(agentMuxModuleSkill('browser')).toContain('amux --help --full browser run')
    expect(BROWSER_PAGE_CAPABILITY_NAMES.length).toBeGreaterThan(0)
    expect([...BROWSER_PAGE_FUNCTION_NAMES]).toEqual([...BROWSER_PAGE_CAPABILITY_NAMES])
    const manual = agentMuxCommandHelp('browser.run', 'full')!
    const groups = manual.split('\n').filter(line => /^(observe|act|wait|navigate): /.test(line))
    expect(groups).toHaveLength(4)
    const taught = groups.flatMap(line => [...line.matchAll(/`(\w+)`/g)].map(match => match[1]!))
    expect(taught.sort()).toEqual([...BROWSER_PAGE_CAPABILITY_NAMES].sort())
  })

  it('teaches post-action reads without advertising a separate host capability', () => {
    const manual = agentMuxCommandHelp('browser.run', 'full')!
    expect(manual).toContain('snapshot.after(click(ref))')
    expect(manual).toContain('changes:true')
    expect(manual).toContain('retry only the observation')
    expect(BROWSER_PAGE_FUNCTION_NAMES).not.toContain('snapshot.after')
  })

  it('explains handoff and recovery without instructing the Agent to replay a stopped program', () => {
    const manual = agentMuxCommandHelp('browser.run', 'full')!
    for (const guide of [agentMuxModuleSkill('browser')!, manual]) {
      expect(guide).toContain('runRequiresHandoff')
      expect(guide).toContain('BROWSER_HUMAN_CONTROL_ACTIVE')
      expect(guide).toContain('resource.locations')
      expect(guide).toContain('Take control')
      expect(guide).toContain('Browser toolbar')
    }
    const stopped = manual.match(/^ +stopped +([\s\S]*?)^ +indeterminate +/m)?.[1]
    expect(stopped).toContain('Dispatched actions may still complete')
    expect(stopped).toContain('Do not rerun the whole program')
    expect(stopped).not.toMatch(/run (it|the program) again/i)
    expect(manual).not.toContain('retrying is safe')
  })
})
