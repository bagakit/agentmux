const assert = require('node:assert/strict')

module.exports = async ({ read, until, resize, tap, button, capture, openGoal, result }) => {
  const goals = '.mobile-goals:not([hidden])'
  const shots = async (label, selector) => {
    for (const [width, height, appearance] of [[390, 844, 'light'], [320, 704, 'dark']]) {
      await resize(width, height)
      await read(`mobileProductScene.setAppearance("${appearance}")`)
      await read(`document.querySelector('${selector}').scrollIntoView({block:'center'})`)
      await capture(`goal-review-${label}-${width}-${appearance}`)
      const region = await read(`(() => {
        const node = document.querySelector('${selector}'), rect = node.getBoundingClientRect()
        return { visible:rect.bottom > 52 && rect.top < innerHeight, width:node.scrollWidth, available:node.clientWidth,
          controls:[...node.querySelectorAll('button')].filter(b=>b.getClientRects().length).map(b=>[b.textContent,b.getBoundingClientRect().height]) }
      })()`)
      assert.ok(region.visible && region.width <= region.available + 1, JSON.stringify(region))
      for (const [name, height] of region.controls) assert.ok(height >= 44, name)
    }
  }
  await until('typeof mobileProductScene !== "undefined"')
  await read('mobileProductScene.setBrandGoalScene("ticket")')
  await button('Goals', '.mobile-navigation')
  await until('document.querySelector(".mobile-goals-list").innerText.includes("待核对整体目标")')
  await shots('list', '.mobile-goals-list')
  await tap('.mobile-goals-list button', 'Read the current report')
  await until('document.querySelector(".mobile-goal-alignment")')
  const action = '.mobile-goal-alignment'
  assert.equal(await read('document.querySelector(".mobile-goal-decision")?.textContent'), '请求核对整体结果')
  assert.ok(await read('document.querySelector(".mobile-goals").textContent.includes("仅有工单证据")'))
  await shots('report', action)
  await button('请求核对整体结果', goals)
  await until('document.querySelector(".mobile-goal-alignment").textContent.includes("核对结果尚未确认")')
  await shots('unknown', action)
  await button('继续核对结果', goals)
  await until('mobileProductScene.facts().calls.filter(c=>c.method==="goal.discuss").length===2')
  const requests = await read('mobileProductScene.facts().calls.filter(c=>c.method==="goal.discuss").map(c=>c.params)')
  assert.deepEqual(requests[0], requests[1], 'The original discussion operation survives an unknown reply')
  assert.equal(requests[0].mode, 'grounding')
  assert.equal(requests[0].goalId, 'goal-original')
  assert.ok(requests[0].operationId)
  result.discussionRequests = requests
  await until('document.querySelector(".mobile-goal-alignment").textContent.includes("核对请求未发送")')
  await shots('rejected', action)
  await button('Focus', '.mobile-navigation')
  await button('实验建议', '.mobile-focus-project')
  await openGoal()
  await button('查看目标 把两个想法变成一个小实验')
  await until('document.querySelector(".mobile-goal-work")?.innerText.includes("成果与验收")')
  assert.ok(await read('document.querySelector(".mobile-goal-work .mobile-goal-meta").innerText.includes("待核对整体目标")'))
  await shots('conversation', '.mobile-goal-result')
  assert.deepEqual(await read('mobileProductScene.facts().calls.filter(c=>["goal.accept","goal.confirm","agent.open","goal.start","agent.send"].includes(c.method))'), [])
}
