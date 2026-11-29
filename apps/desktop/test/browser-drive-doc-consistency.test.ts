import { agentMuxCommandHelp } from '../../../packages/core/src/agentmux-cli-help.js'
import { agentMuxModuleSkill } from '../../../packages/core/src/agentmux-cli-module-skills.js'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { BROWSER_PAGE_CAPABILITY_NAMES } from '@agentmux/core'
import { BROWSER_PAGE_FUNCTION_NAMES } from '@agentmux/browser/operations'

/**
 * 仓里原有三处白纸黑字写着「不做这件事」，与 Agent 结构化驱动页面直接打架。这条守的是改写之后
 * 文档与实现自洽，而不是维护一份手写的「应该写了什么」清单。
 *
 * 断言从**文档来源**反推（AGENTS.md:85-88）：凡是「扫描一批文件找某个形状」的判据，都必须先证明
 * 扫描面非空。空扫描全绿是第三种白绿——两次实测都栽在这里（见 MEMORY「豁免表要配存活性自检」）。
 *
 * 本文件被 git 跟踪，所以**不能出现任何参考项目名**（守卫见 reference-name-containment.test.ts）。
 * 下面对 ideas/index.md 的断言一律按「结构/措辞」判，不按项目名判。
 */

const REPO_ROOT = new URL('../../../', import.meta.url)

function read(relativePath: string): string {
  return readFileSync(new URL(relativePath, REPO_ROOT), 'utf8')
}

/**
 * `ideas/` 被 `.git/info/exclude` 挡在版本库外，所以它在一份新 clone 里**不存在**。
 *
 * 这就要求「读不到」与「读到了但没改写」必须是两种结局，而不是同一种。若直接 `readFileSync` 然后
 * try/catch 成 skip，一次真的改丢了也会走同一条 skip 路径——判据被环境噪声伪造成阴性。
 * 所以这里先向 git 求证「它确实是被排除的」，只有确认排除且文件缺席才跳过；文件在场就必须判。
 */
function excludedDocOrSkip(relativePath: string): string | null {
  let excluded = false
  try {
    execFileSync('git', ['check-ignore', '-q', relativePath], { cwd: REPO_ROOT })
    excluded = true
  } catch {
    excluded = false
  }
  try {
    return read(relativePath)
  } catch {
    if (excluded) return null
    throw new Error(`${relativePath} 不在盘上，且 git 也不认为它被排除——这不是"本机没这份笔记"，是真丢了`)
  }
}

describe('Agent 驱动页面：文档与实现自洽', () => {
  // ── 一、设计 SSOT 的两处「不新增 Browser Runtime」────────────────────────────────
  //
  // 这两条原判断在「不另建浏览器运行时」这个意义上仍然成立，要精确化不是删除。所以判据是
  // **原句还在** 且 **补上了区分**，两半都要判：只判后者的话，把原句整条删掉也会绿。

  const PLAN_DOC = 'docs/plans/agentmux-agent-native-browser-workspace.md'

  it('设计 SSOT 里两处 Browser Runtime 约束都保留原判断并补上了区分', () => {
    const plan = excludedDocOrSkip(PLAN_DOC)
    if (plan === null) return

    // 先证扫描面非空：这两句是被测主题，找不到就说明文档被重排过，断言在对空气生效。
    const runtimeClauses = plan.split('\n').filter((line) => line.includes('Browser Runtime'))
    expect(runtimeClauses.length, '设计 SSOT 里找不到 Browser Runtime 约束句——断言没有作用对象').toBe(2)

    // 每一句都要既保留原约束、又说清新增的是什么。逐句判，不是「整份文档里出现过」——
    // 后者会被另一句的措辞满足，让漏改的那句蒙混过关（MEMORY「在场判据在形状重复时失明」）。
    for (const clause of runtimeClauses) {
      expect(clause, `这句没说清「浏览器仍归 Desktop Main 持有」：${clause.slice(0, 40)}`)
        .toMatch(/Desktop Main/)
      expect(clause, `这句没区分出「新增的是执行脚本的子进程，不是浏览器」：${clause.slice(0, 40)}`)
        .toMatch(/子进程/)
    }
  })

  it('设计 SSOT 的非目标里写明了不做坐标模拟、改做结构化驱动', () => {
    const plan = excludedDocOrSkip(PLAN_DOC)
    if (plan === null) return
    expect(plan, '非目标里没有「不做坐标级键鼠模拟」这条').toMatch(/不做坐标级的键鼠模拟/)
    expect(plan, '只说了不做什么、没说改做什么——那就还是单纯的不干').toMatch(/结构化 ref 寻址/)
  })

  it('keeps message delivery separate from Browser ref input and GUI workarounds', () => {
    expect(agentMuxModuleSkill('message')).toContain('Do not replace it with terminal injection')
    const browser = agentMuxCommandHelp('browser.run', 'full')
    expect(browser).toContain('Elements are addressed by the refs a snapshot hands you')
    expect(browser).toContain('Do not guess another Browser or use GUI input')
  })

  // ── 三、「绝不抄代码」已废止，但两类真约束必须留下 ─────────────────────────────

  it('照抄禁令已废止，且无 LICENSE 与 copyleft 两类真约束原样保留', () => {
    const ideas = excludedDocOrSkip('ideas/index.md')
    if (ideas === null) return

    expect(ideas, '没有写明「绝不抄代码」已废止').toMatch(/废止/)

    // 废止必须是**有条件**的废止：两条真约束要写在**废止那一段里**，不是全文件某处出现过。
    // 「全文件 toMatch」在这里必假绿——这两个词在下方许可证表里各自还有一行，把废止段落里的
    // 豁免条款整条删掉，全文件判据照样绿（实测变异存活，MEMORY「在场判据在形状重复时失明」）。
    const disciplineHeading = '**参考项目纪律**'
    const disciplineStart = ideas.indexOf(disciplineHeading)
    expect(disciplineStart, '顶部《参考项目纪律》不在场——废止段落没有作用对象').toBeGreaterThan(-1)
    // 右界必须取到：切到文件末尾会让下方许可证表顶上来，等于没有收窄（MEMORY「只取左界的 section 判据」）。
    const disciplineEnd = ideas.indexOf('\n---', disciplineStart)
    expect(disciplineEnd, '《参考项目纪律》之后没有分节线——切片会一路吃到文件末尾').toBeGreaterThan(disciplineStart)
    const discipline = ideas.slice(disciplineStart, disciplineEnd)

    expect(discipline, '废止段落里没保留「无 LICENSE 仅可读机制」这条真约束').toMatch(/无 LICENSE/)
    expect(discipline, '废止段落里没保留 copyleft 这条真约束').toMatch(/copyleft/)

    // 消化要求：拿实现不拿世界观。这是废止之后唯一保留的方法论约束。
    expect(ideas, '没写消化要求——照抄而不消化会把人家的错误模型一起搬进来').toMatch(/消化/)
    expect(ideas, '消化要求里没点名错误模型要换成我方四分类').toMatch(/StepOutcome/)
  })

  it('「结构化 ref 寻址 ≠ 键鼠模拟」被写成了一句成文的线，而不是散落的暗示', () => {
    const ideas = excludedDocOrSkip('ideas/index.md')
    if (ideas === null) return

    // 判的是「成文」——它必须是一个**小节标题**，不是正文里顺带提一句。
    // 只判 `toMatch(/结构化 ref 寻址 ≠ 键鼠模拟/)` 会被别处的交叉引用满足：F 段那行正文里就写着
    // 「见 F 段末《结构化 ref 寻址 ≠ 键鼠模拟》」，于是把标题整条删掉判据照样绿（实测变异存活）。
    const HEADING = '#### 结构化 ref 寻址 ≠ 键鼠模拟'
    const headingStart = ideas.indexOf(HEADING)
    expect(headingStart, '这条线没有成文——正文里提过不算，它得是自己的小节').toBeGreaterThan(-1)

    // 右界取下一个小节，否则切片会一路吃到文件末尾，让隔壁小节的字顶上来充数。
    const nextHeading = ideas.indexOf('\n### ', headingStart)
    expect(nextHeading, '这一节之后没有下一个小节——切片没有右界').toBeGreaterThan(headingStart)
    const section = ideas.slice(headingStart, nextHeading)

    // 成文要能立得住：必须说清两者在**失败可判定性**上的区别，那才是它们不是同类的理由。
    // 只写一句口号而不给判据，下一个读者仍然只能当它是同一件事的两种说法。
    expect(section, '没说清坐标模拟的失败是不可判定的').toMatch(/不可判/)
    expect(section, '没说清 ref 寻址的失败是可判定的').toMatch(/可判。/)
  })

  it('F 段 computer use 行收窄为「不做坐标模拟」，且汇总计数句跟着一起改了', () => {
    const ideas = excludedDocOrSkip('ideas/index.md')
    if (ideas === null) return

    // 撤回要应用到每一处：表里那行改了、而上面两句汇总仍把它当「有意不做」举例，
    // 同一份文件就给出了相反的两个说法（MEMORY「撤回要应用到每一处」）。
    const stanceMentions = ideas.split('\n').filter((line) => line.includes('computer use「有意不做」'))
    expect(stanceMentions.length, '汇总计数句里找不到这一项——断言没有作用对象').toBeGreaterThan(0)
    for (const mention of stanceMentions) {
      expect(mention, `这句仍把它当作无条件的「有意不做」，与表里那行矛盾：${mention.slice(0, 30)}`)
        .toMatch(/坐标模拟/)
    }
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
