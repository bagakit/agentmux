const assert = require('node:assert/strict')
module.exports = async ({ win, read, settle, until, press, frame, result }) => {
  // Wait for the theme/selection transition to settle, including the button foreground.
  const snapshot = async name => {
    await settle()
    await read(() => Promise.all(document.querySelector('[data-goal-detail-id]')?.getAnimations({ subtree: true })
      .filter(item => item instanceof CSSTransition).map(item => item.finished.catch(() => {})) ?? []))
    await frame(name)
  }
  const recipient = () => read(() => {
    const send = document.querySelector('.goal-decision__send button')
    const to = document.querySelector('.goal-decision__recipient')
    if (!to || (send && !document.getElementById(send.getAttribute('aria-describedby')).contains(to))) return null
    const prefix = to.firstElementChild
    if (prefix.getBoundingClientRect().height > parseFloat(getComputedStyle(prefix).lineHeight) + 1 ||
      to.scrollWidth > to.clientWidth + 1) return null
    return to.querySelector('strong')?.title
  })
  await until(() => !!document.querySelector('.goal-decision input'))
  const target = await recipient()
  assert.ok(target?.includes('Host '))
  assert.equal(await read(() => !!document.querySelector('.goal-decision :checked')), false)
  for (const width of [1024, 390]) {
    win.setContentSize(width, 900)
    await settle()
    for (const mode of ['light', 'dark']) {
      await win.webContents.executeJavaScript(`window.referenceSurfaceFixture.theme('${mode}')`)
      await settle()
      assert.equal(await read(() => document.documentElement.scrollWidth === innerWidth && [...document.querySelectorAll('.goal-decision, .goal-decision label, .goal-decision button')].every(el => {
        const box = el.getBoundingClientRect()
        return box.width > 0 && box.left >= 0 && box.right <= innerWidth && el.scrollWidth <= el.clientWidth + 1
      })), true)
      assert.equal(await recipient(), target)
      await snapshot(`question-${mode}-${width}.png`)
      if (width === 1024 && mode === 'light') {
        await read(() => document.querySelector('.goal-decision input').focus())
        await press('Space')
        assert.equal(await read(() => document.querySelector('.goal-decision :checked')?.value), 'reviewer')
      }
      result.operations.push({ width, mode, withinColumn: true })
    }
  }
  win.setContentSize(1024, 900)
  await read(() => window.referenceSurfaceFixture.focus())
  await until(() => !!document.querySelector('.focus-decision'))
  await frame('focus-dark.png')
  await read(() => document.querySelector('.focus-decision').click())
  await until(() => !!document.querySelector('.goal-decision h3'))
  result.operations.push({ openedFromFocus: true })
  await read(() => document.querySelector('.goal-decision input').focus())
  await press('Down')
  await until(() => document.querySelector('.goal-decision :checked')?.value === 'continue')
  assert.equal(await read(() => document.activeElement === document.querySelector('.goal-decision :checked')), true)
  await snapshot('other-choice-dark.png')
  await read(() => window.referenceSurfaceFixture.interruptReply())
  await press('Tab')
  assert.equal(await read(() => document.activeElement === document.querySelector('.goal-decision__send button')), true)
  await press('Enter')
  await until(() => !!document.querySelector('.goal-decision [role="alert"]'))
  assert.equal(await read(() => document.querySelector('.goal-decision :checked')?.value), 'continue')
  assert.equal(await recipient(), target)
  await snapshot('retry-dark.png')
  result.operations.push({ keyboardChoice: true, failureKeptSelection: true })
  // Inspect a separately resolved question, independent of the interrupted send above.
  await read(() => window.referenceSurfaceFixture.answered())
  await until(() => !!document.querySelector('.goal-decision__receipt'))
  assert.equal(await recipient(), null)
  await read(() => document.querySelector('.goal-decision__receipt summary').focus())
  await press('Enter')
  await until(() => !!document.querySelector('.goal-decision__receipt details[open] .goal-decision__recipient'))
  assert.equal(await recipient(), target)
  for (const width of [1024, 390]) {
    win.setContentSize(width, 900)
    await settle()
    const layout = await read(() => {
      const summary = document.querySelector('.goal-decision__receipt summary')
      const box = summary.getBoundingClientRect()
      const check = summary.querySelector('.goal-decision__saved').getBoundingClientRect()
      const title = summary.querySelector('strong').getBoundingClientRect()
      const delivery = summary.querySelector('.goal-decision__delivery').getBoundingClientRect()
      return {
        aligned: Math.abs(box.left - check.left) < 1 && check.right < title.left && summary.scrollWidth <= summary.clientWidth + 1,
        stacked: delivery.top >= title.bottom && Math.abs(delivery.left - title.left) < 1,
        inline: delivery.left > title.right && delivery.right <= box.right
      }
    })
    assert.equal(layout.aligned, true)
    assert.equal(width === 390 ? layout.stacked : layout.inline, true)
    await snapshot(width === 390 ? 'answered-dark-390.png' : 'answered-dark.png')
    result.operations.push({ receiptWidth: width, ...layout })
  }
  await press('Enter')
  await until(() => !document.querySelector('.goal-decision__receipt .goal-decision__recipient'))
  result.operations.push({ sameRecipientOnRetryAndReceipt: true, releasedOnCollapse: true })
  await read(() => window.referenceSurfaceFixture.localized())
  await settle()
  assert.equal(await read(() => [...document.querySelectorAll('.goal-decision label')].length === 3 &&
    !document.querySelector('.goal-decision :checked') && document.documentElement.scrollWidth === innerWidth &&
    [...document.querySelectorAll('.goal-decision label')].every(el => el.scrollWidth <= el.clientWidth + 1)), true)
  await snapshot('question-chinese-390.png')
}
