const assert = require('node:assert/strict')

const q = selector => 'document.querySelector(' + JSON.stringify(selector) + ')'
const row = id => '.goals-board [data-demand-id=' + JSON.stringify(id) + ']'

/** Real Goal data, with isolated preview workspaces and no native submission. */
module.exports = async ({ input, evaluate, size, click, capture, waitFor, paint, result, debuggerSession }) => {
  const goal = input.inventory.find(item => item.id === input.verificationGoal)
  assert.ok(goal?.planState?.total && goal.planState.total === goal.planState.done)
  const original = input.inventory.find(item => item.id === input.dependencyGoal)
  await evaluate('goalsMainMote.seed()')
  result.observations = []
  for (const [width, height, theme] of [[2056, 1176, 'dark'], [620, 880, 'light']]) {
    const take = async name => {
      await paint()
      assert.equal(await evaluate('document.documentElement.scrollWidth > innerWidth'), false)
      await capture(width + '-' + theme + '-' + name, width)
    }
    await size(width, height)
    await debuggerSession.sendCommand('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: width < 800 ? 'reduce' : 'no-preference' }]
    })
    await evaluate('goalsWorkScenes.readBoard(' + JSON.stringify(input) + ')')
    await evaluate('goalsVisual.appearance(' + JSON.stringify(theme) + ')')
    const view = q('[aria-label="Board view"]')
    await waitFor('Boolean(' + view + ')')
    await click(view)
    await waitFor('Boolean(' + q(row(goal.id)) + ')')
    await take('board')
    const lead = q('[data-goal-spotlight]')
    const graph = q(row(original.id) + ' [data-goal-workflow-preview]')
    const facts = await evaluate(`({
      stage: ${lead}?.dataset.stage, subject: ${lead}?.dataset.goalSpotlight,
      nodes: ${graph}?.querySelectorAll('[data-ticket-state]').length,
      nodeWidth: ${graph}?.querySelector('[data-ticket-state]')?.getBoundingClientRect().width,
      width: ${graph}?.getBoundingClientRect().width
    })`)
    result.observations.push({ width, facts })
    assert.equal(facts.nodes, original.plan.nodes.length)
    assert.ok(facts.width > 100 && facts.nodeWidth > 2)
    assert.equal(facts.stage, 'you')
    await click(q('[data-goal-flow-stage="you"]'))
    await waitFor('Boolean(' + q(row(facts.subject)) + ')')
    await take('mine')
    await click(q('[data-goal-flow-all]'))
    await waitFor('Boolean(' + q(row(goal.id)) + ')')
    await click(q(row(goal.id) + ' .goals-row__copy > strong'))
    await waitFor('Boolean(' + q('.goals-detail') + ')')
    const send = q('[data-goal-verification] [data-goal-grounding]')
    const chooser = q('[data-goal-verification] .launcher-mote__target')
    const option = label => 'Array.from(document.querySelectorAll("[role=menuitem]")).find(item => item.textContent.trim() === ' + JSON.stringify(label) + ')'
    await waitFor('Boolean(' + chooser + ')')
    await take('verification')
    await evaluate('window.releaseVerification = goalsWorkScenes.holdVerification(' + JSON.stringify(goal) + '); true')
    await click(send)
    await waitFor(q('[data-goal-verification]') + '?.dataset.goalVerification === "sending"')
    await take('sending')
    await evaluate('releaseVerification()')
    await waitFor(q('[data-goal-verification]') + '?.dataset.goalVerification !== "sending"')
    await paint()
    assert.equal(await evaluate(q('[data-goal-verification]') + '?.dataset.goalVerification'), 'rejected')
    await take('not-sent')
    await click(chooser)
    await waitFor('Boolean(' + option('Existing Agent') + ')')
    await take('choose')
    await click(option('Existing Agent'))
    await waitFor('Boolean(' + q('[aria-label="Existing Agent"]') + ')')
    assert.equal(await evaluate(send + '.disabled'), true)
    await take('existing')
    const select = async (field, value) => {
      await click(q('[aria-label="' + field + '"]'))
      const item = `Array.from(document.querySelectorAll('.selection-field__menu [role="option"]')).find(item => item.dataset.value === ${JSON.stringify(value)})`
      await waitFor('Boolean(' + item + ')')
      await click(item)
      await waitFor('!' + send + '.disabled')
    }
    await select('Existing Agent', JSON.stringify(['local', 'main-mote-original-agent']))
    await take('agent-selected')
    await click(chooser)
    await waitFor('Boolean(' + option('New Agent') + ')')
    await click(option('New Agent'))
    await waitFor('Boolean(' + q('[aria-label="Verification Agent"]') + ')')
    assert.equal(await evaluate(send + '.disabled'), true)
    await take('new')
    await select('Verification Agent', 'wrong')
    await take('configuration-selected')
  }
}
