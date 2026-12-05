const assert = require('node:assert/strict')
module.exports = async ({ win, read, settle, until, press, frame, result }) => {
  await until(() => !!document.querySelector('.goal-decision input'))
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
      await frame(`question-${mode}-${width}.png`)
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
  await read(() => window.referenceSurfaceFixture.answered())
  await until(() => !!document.querySelector('.goal-decision__receipt'))
  await frame('answered-dark.png')
  win.setContentSize(390, 900)
  await read(() => window.referenceSurfaceFixture.localized())
  await settle()
  assert.equal(await read(() => [...document.querySelectorAll('.goal-decision label')].length === 2 &&
    !document.querySelector('.goal-decision :checked') && document.documentElement.scrollWidth === innerWidth &&
    [...document.querySelectorAll('.goal-decision label')].every(el => el.scrollWidth <= el.clientWidth + 1)), true)
  await frame('question-chinese-390.png')
}
