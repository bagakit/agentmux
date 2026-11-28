const assert = require('node:assert/strict')
const { focus, taskLayoutControls } = require('./task-layout-controls.cjs')

module.exports = async function forkFeedback({win, read, until, settle, click, capture, result}) {
  const row = focus + ' .focus-context-card:has(> .focus-context[data-session-id="working"])'
  const icon = row + ' .agent-operation-feedback--focus-fork button'
  const panel = '.agent-operation-feedback__popover[data-focus-fork-detail="true"]'
  const open = () => read(`getComputedStyle(document.querySelector(${JSON.stringify(panel)}) ?? document.createElement('div')).visibility === 'visible' && !!document.querySelector(${JSON.stringify(panel)})`)
  const height = () => read(`document.querySelector(${JSON.stringify(row)}).getBoundingClientRect().height`)
  const send = (method, parameters) => win.webContents.debugger.sendCommand(method, parameters)
  const move = (x, y) => send('Input.dispatchMouseEvent', {type: 'mouseMoved', x, y})
  const locate = selector => read(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)})
    element.scrollIntoView({block: 'nearest'})
    const rect = element.getBoundingClientRect()
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, width: rect.width,
      inWindow: rect.left >= 0 && rect.right <= innerWidth + 1 && rect.top >= 0 && rect.bottom <= innerHeight + 1 }
  })()`)
  const key = async (name, code) => {
    for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', {
      type, key: name, code: name, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code,
      ...(type === 'keyDown' && name === 'Enter' ? {text: '\r'} : {}),
    })
  }
  const hover = async () => {
    const {x, y} = await locate(icon)
    await move(x, y)
    await until('duration-gated Fork details', open)
  }
  const modes = taskLayoutControls({click, read, until})
  await until('ordinary local task', () => read(`window.unifiedFocusProof?.ready && !!document.querySelector(${JSON.stringify(row)})`))
  result.before = await read('window.unifiedFocusProof.facts()')

  for (const mode of ['cards', 'list']) {
    win.setContentSize(1440, 900)
    await read('window.unifiedFocusProof.theme("dark")')
    await modes.choose(mode)
    await settle()
    const before = await height()
    await read('window.forkFeedbackProof.show(true)')
    try {
      await until('only placement remains unconfirmed', () => read(`document.querySelector(${JSON.stringify(icon)})?.getAttribute('aria-label')?.includes('Fork 已创建')`))
    } catch (cause) {
      result.operation = await read(`({held: window.forkFeedbackProof.held(), calls: window.forkFeedbackProof.calls, visibility: document.visibilityState, label: document.querySelector(${JSON.stringify(icon)})?.getAttribute('aria-label')})`)
      throw cause
    }
    assert.equal(await height(), before, mode + ' height does not grow')
    assert.equal((await locate(icon)).width, 22)
    await capture(mode + '-inline.png', mode + ' existing row with compact status')
    await hover()
    assert.equal((await locate(panel)).inWindow, true)
    await capture(mode + '-hover.png', mode + ' original operation details on hover')
    const p = await locate(panel)
    await move(p.x, p.y)
    await new Promise(done => setTimeout(done, 230))
    assert.equal(await open(), true)
    await move(4, 4)
    await until('hover-only details close on leaving', async () => !await open())
    await hover()
    await click(panel + ' [data-operation-action="check"]')
    await until('manual exact check completes inside the open surface', () => read(`document.querySelector(${JSON.stringify(panel + ' [data-operation-action="check"]')})?.getAttribute('aria-busy') === 'false'`))
    await key('Escape', 27)
    await until('Escape closes details', async () => !await open())

    await move(4, 4)
    win.setContentSize(420, 800)
    await read('window.unifiedFocusProof.theme("light")')
    await send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-reduced-motion', value: 'reduce'}]})
    await settle()
    await locate(icon)
    await read(`document.querySelector(${JSON.stringify(row + ' > .focus-context')}).focus()`)
    await key('Tab', 9)
    assert.equal(await read(`document.activeElement.matches(${JSON.stringify(icon)})`), true, 'Fork details follow the task in Tab order')
    await key('Enter', 13)
    await until('keyboard opens Fork details', open)
    assert.equal((await locate(panel)).inWindow, true)
    await capture(mode + '-keyboard-narrow.png', mode + ' keyboard opening in a narrow light workbench')
    await key('Escape', 27)
    await until('keyboard details close', async () => !await open())
    await until('Escape returns focus to the exact Fork control', () => read(`document.activeElement.matches(${JSON.stringify(icon)})`))
    await read('window.forkFeedbackProof.show(false)')
  }
  await read('window.forkFeedbackProof.show(true); window.forkFeedbackProof.retireChild()')
  await hover()
  await click(panel + ' [data-operation-action="check"]')
  await until('same child later closed', () => read(`document.querySelector(${JSON.stringify(panel)})?.textContent.includes('子 Agent 已创建，后来已关闭')`))
  assert.equal((await locate(panel)).inWindow, true)
  await capture('list-retired.png', 'List after rechecking the original child in a narrow window')
  await key('Escape', 27)
  await until('close retirement details', async () => !await open())
  await move(4, 4)
  win.setContentSize(1440, 900)
  await read('window.unifiedFocusProof.theme("dark")')
  await modes.choose('cards')
  await settle()
  await hover()
  assert.equal(await read(`document.querySelector(${JSON.stringify(panel)})?.textContent.includes('原放置回执仍待核对')`), true)
  assert.equal(await read('window.forkFeedbackProof.held().phase'), 'retired')
  await capture('cards-retired.png', 'Cards keeps the same retirement after switching views')
  result.reads = await read('window.forkFeedbackProof.calls')
  const space = ['space', 'retained-fork'], creation = ['creation', 'local', 'fork-child']
  assert.deepEqual(result.reads, [space, ['resolve', 'local', 'retained-fork'], creation, space, creation, space, creation, space, creation])
  result.after = await read('window.unifiedFocusProof.facts()')
  assert.deepEqual(result.after.runs, result.before.runs)
  assert.deepEqual(result.after.drafts, result.before.drafts)
  result.passed = true
}
