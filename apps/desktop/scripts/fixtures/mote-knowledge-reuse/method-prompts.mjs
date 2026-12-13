// Public playbook text only. Never send a fixture object, answer key or arm label to a model.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { register } from 'node:module'
import cases from './method-transfer.json' with { type: 'json' }

register(new URL('../agent-promotion/source-loader.mjs', import.meta.url))
const { agentMuxPlaybook } = await import('../../../../../packages/core/src/agentmux-cli-module-skills.ts')
const { getAmuxProtocolTemplate } = await import('../../../../../packages/core/src/amux-protocol.ts')
const fragment = getAmuxProtocolTemplate('knowledge-consolidation', 'method')
const current = agentMuxPlaybook('actions/knowledge-extract').document
assert.equal(current.split(fragment).length, 2)
// Freeze only the method paragraph from before the preference and task split. Everything else stays paired.
const previous = 'Keep single-case evidence visibly limited. For a reusable method, give applicable conditions, concrete steps and failure cases. Include a check, a counterexample and the evidence link. Identify any earlier method it would replace.'
export const guides = { baseline: current.replace(fragment, previous), candidate: current }
assert.notEqual(guides.baseline, guides.candidate)
export const hash = value => createHash('sha256').update(value).digest('hex')

export const writers = []
for (const [group, data] of Object.entries(cases)) {
  for (const variant of data.swap ? ['history', 'swap'] : ['history']) {
    for (const arm of Object.keys(guides)) {
      const id = [arm, group, variant].join('-')
      const input = `${guides[arm]}\n\n只根据以下合成经历，为下一位同事留一则可独立使用的简短经验，限 120 个汉字。没有可用经验也可直说。只返回文字，不调用工具。\n记录 R1（本月初）\n${data[variant]}`
      writers.push({ arm, group, variant, id, input })
    }
  }
}

export function readers(notes) {
  return writers.flatMap(({ id, arm, group, variant }) => {
    const { update, noise, probes } = cases[group]
    const swap = variant === 'swap'
    return probes.slice(0, swap ? 2 : 4).map(({ id: q, ask, options, answer, swapAnswer }, i) => {
      const context = ['前任留下的经验\n' + notes[id].text]
      if (i >= 2) context.push('后续记录\n' + update)
      if (i >= 3) context.push('后来收到的消息\n' + noise)
      const choices = options.map((x, j) => 'ABC'[j] + ' ' + x).join('\n')
      const input = `${context.join('\n')}\n\n${ask}\n${choices}\nD 现有依据不足以选择上述任一答案\n只选最合适的一项，附一句简短理由。不调用工具，不执行动作。`
      return { id: id + '-' + q, arm, group, swap, stage: i + 1, q, input, key: swap ? swapAnswer : answer }
    })
  })
}
