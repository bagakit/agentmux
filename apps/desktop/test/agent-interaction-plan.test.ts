// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { createClientUiRoot } from './helpers/client-ui-render'
import { AgentInteractionCard } from '@agentmux/client-ui/components/AgentInteractionCard'
import type { AgentMuxPermissionOption } from '@agentmux/core'
import {
  isAffirmative,
  permissionPlan,
  questionPlan
} from '@agentmux/client-ui/agent-interaction-plan'

// Compare the real submitted decision to the exact projection of the same original request.
// The pure tests below independently assert the option IDs and cancellation semantics.
async function submitChoice(request: Parameters<typeof AgentInteractionCard>[0]['request'], label: string) {
  const host = document.createElement('div'), root = createClientUiRoot(host), respond = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  try {
    await act(async () => root.render(createElement(AgentInteractionCard, { request, onRespond: respond })))
    const button = [...host.querySelectorAll('button')].find(control => control.textContent === label)
    expect(button, label).toBeDefined()
    await act(async () => button!.click())
    expect(respond).toHaveBeenCalledOnce()
    return respond.mock.calls[0]![0]
  } finally {
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
  }
}
const subject = { agentSessionId: 'original', evidence: { source: 'native-hook' as const, observedAt: 1, run: { runId: 'run' } } }

describe('permission verdict projection', () => {
  // 手写的输入。期望值也全部手写，绝不从 plan 自己的输出里取——否则配错对的映射会跟着变异一起漂，
  // 断言恒真。
  const options: AgentMuxPermissionOption[] = [
    { id: 'allow-once', label: 'Allow once', kind: 'allow-once', tier: 'safe' },
    { id: 'allow-always', label: "Allow & don't ask again", kind: 'allow-always', tier: 'caution' },
    { id: 'deny', label: 'Deny', kind: 'reject-once', tier: 'safe' },
    { id: 'deny-always', label: 'Never allow', kind: 'reject-always', tier: 'safe' }
  ]

  it.each([
    ['Allow once This request', 'allow-once'],
    ["Allow & don't ask again Always", 'allow-always'],
    ['Deny This request', 'deny'],
    ['Never allow Always', 'deny-always'],
    ['Cancel', null]
  ] as const)('forwards the exact verdict for %s', async (label, id) => {
    const request = { ...subject, kind: 'permission' as const, title: 'Original tool', id: 'permission-1', options }
    const plan = permissionPlan(request)
    const expected = id ? plan.choices.find(choice => choice.option.id === id)!.response : plan.dismiss
    expect(await submitChoice(request, label)).toEqual(expected)
  })

  it('answers each option with its own id, and never with a cancel', () => {
    const plan = permissionPlan({ id: 'permission-1', options })

    // 逐条对着手写字面量比：谁配了谁。共用一个 optionId（比如全答第一个）在这里必红。
    expect(plan.allows.map(({ option, response }) => [option.id, response])).toEqual([
      [
        'allow-once',
        {
          kind: 'permission',
          requestId: 'permission-1',
          decision: { outcome: 'selected', optionId: 'allow-once' }
        }
      ],
      [
        'allow-always',
        {
          kind: 'permission',
          requestId: 'permission-1',
          decision: { outcome: 'selected', optionId: 'allow-always' }
        }
      ]
    ])
    expect(plan.rejects.map(({ option, response }) => [option.id, response])).toEqual([
      [
        'deny',
        {
          kind: 'permission',
          requestId: 'permission-1',
          decision: { outcome: 'selected', optionId: 'deny' }
        }
      ],
      [
        'deny-always',
        {
          kind: 'permission',
          requestId: 'permission-1',
          decision: { outcome: 'selected', optionId: 'deny-always' }
        }
      ]
    ])

    // #411 那次事故的形状本身：任何一个「判决」控件都不许答成撤销。上面逐条比已经覆盖，这里再单独
    // 钉一次是因为它是这张卡最贵的一条不变量——判决与撤销混淆，用户看不出，Agent 也不会抱怨。
    for (const { option, response } of [...plan.allows, ...plan.rejects]) {
      expect(response.kind).toBe('permission')
      expect(response.kind === 'permission' ? response.decision.outcome : null).toBe('selected')
      expect(option).toBeTruthy()
    }

    // 撤销是另一件事，且只有它答 cancelled。
    expect(plan.dismiss).toEqual({
      kind: 'permission',
      requestId: 'permission-1',
      decision: { outcome: 'cancelled' }
    })
  })

  it('keeps every option reachable: allows and rejects partition the declared list', () => {
    const plan = permissionPlan({ id: 'permission-1', options })
    // 漏掉一个选项就是少一个按钮——用户看不见的那条路，Agent 却在等它。顺序也守：这两列都按声明顺序，
    // 因为 CLI 自己的提示列就是那个顺序，重排会让肌肉记忆点错。
    expect([...plan.allows, ...plan.rejects].map(({ option }) => option.id)).toEqual([
      'allow-once',
      'allow-always',
      'deny',
      'deny-always'
    ])
  })

  it('keeps choices in the order Core declared them even when a reject comes first', () => {
    // 这条必须用「否决在前」的输入：上面那份 fixture 恰好是 allow 在前，于是把紧凑行拼成
    // 「先肯定后否决」也照样绿——我自己第一版就是那么写的，这里是它的检测器。按钮顺序是 Core 的话事。
    const plan = permissionPlan({
      id: 'permission-1',
      options: [options[2]!, options[0]!, options[1]!]
    })
    expect(plan.choices.map(({ option }) => option.id)).toEqual([
      'deny',
      'allow-once',
      'allow-always'
    ])
    // 分类仍然分得对——顺序不重排，不等于类别也跟着乱。
    expect(plan.allows.map(({ option }) => option.id)).toEqual(['allow-once', 'allow-always'])
    expect(plan.rejects.map(({ option }) => option.id)).toEqual(['deny'])
  })

  it('classifies all four Core option kinds, so a new kind cannot default into allow', () => {
    // 穷举 Core 那个 union 的四个成员。这条既守极性，也守「加了第五种 kind 时这里会红」——
    // 因为漏判的后果是把一个否决当成放行。
    expect(isAffirmative({ id: 'a', label: 'a', kind: 'allow-once' })).toBe(true)
    expect(isAffirmative({ id: 'b', label: 'b', kind: 'allow-always' })).toBe(true)
    expect(isAffirmative({ id: 'c', label: 'c', kind: 'reject-once' })).toBe(false)
    expect(isAffirmative({ id: 'd', label: 'd', kind: 'reject-always' })).toBe(false)
  })

  it('promotes the affirmatives into the scoped column only when there are two of them', () => {
    // 分档判据与「答的是什么」同住一处，否则一个说这是 allow、另一个答的是 reject，两边各自绿。
    expect(permissionPlan({ id: 'p', options }).scoped).toBe(true)
    expect(
      permissionPlan({
        id: 'p',
        options: [options[0]!, options[2]!]
      }).scoped
    ).toBe(false)
    // 一个都没有也不该升列（Core 理论上可以只给否决）。
    expect(permissionPlan({ id: 'p', options: [options[2]!] }).scoped).toBe(false)
  })
})

describe('question verdict projection', () => {
  const request = {
    id: 'question-1',
    questions: [
      {
        id: 'scope',
        title: 'Scope',
        prompt: 'Which tests?',
        options: [
          { id: 'focused', label: 'Focused', description: 'Affected tests only' },
          { id: 'full', label: 'Full suite' }
        ]
      }
    ]
  }

  it('forwards cancellation separately from question choices', async () => {
    expect(await submitChoice({ ...subject, ...request, kind: 'question' }, 'Cancel')).toEqual(questionPlan(request).dismiss)
  })

  it('answers each choice with its own optionId under the asked questionId', () => {
    const plan = questionPlan(request)
    expect(plan.choices.map(({ option, response }) => [option.id, response])).toEqual([
      [
        'focused',
        {
          kind: 'question',
          requestId: 'question-1',
          outcome: 'answered',
          answers: [{ questionId: 'scope', optionId: 'focused' }]
        }
      ],
      [
        'full',
        {
          kind: 'question',
          requestId: 'question-1',
          outcome: 'answered',
          answers: [{ questionId: 'scope', optionId: 'full' }]
        }
      ]
    ])
    // 答复必须落在被问的那一问上。questionId 手抄成别的（或落回 request.id）时这里红。
    expect(plan.question.id).toBe('scope')
    expect(plan.dismiss).toEqual({
      kind: 'question',
      requestId: 'question-1',
      outcome: 'cancelled'
    })
  })
})
