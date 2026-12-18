const { app, BrowserWindow } = require('electron')
const assert = require('node:assert/strict')
const { writeFile } = require('node:fs/promises')
const { mkdirSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const directory = process.env.DERIVED_VISUAL_ROOT
for (const key of ['home', 'appData', 'userData', 'sessionData']) { mkdirSync(join(directory, key), { recursive: true }); app.setPath(key, join(directory, key)) }
const wait = ms => new Promise(done => setTimeout(done, ms))
const receipt = { captureOnly: true, aestheticReview: 'not-performed', realComponents: ['SettingsPanel', 'DerivedActionsSettingsPane', 'SessionTakeoverSurface', 'ShortcutSettingsPane'], fixtureConfigOnly: true, userDataTouched: false, screenshots: [] }
app.whenReady().then(async () => {
  try {
    const win = new BrowserWindow({ width: 1250, height: 900, show: false, title: 'Derived actions · private review', webPreferences: { contextIsolation: true, nodeIntegration: false } })
    win.webContents.on('console-message', (_event, details) => { if (details.level === 'error') console.error('Renderer:', details.message) })
    win.webContents.debugger.attach('1.3')
    const evaluate = async expression => { const result = await win.webContents.debugger.sendCommand('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text); return result.result.value }
    const ready = async expression => { for (let i = 0; i < 100; i++) { if (await evaluate(expression)) return; await wait(100) } throw new Error('Private visual document not ready: ' + expression) }
    const click = async selector => {
      const point = await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw new Error('Missing real control '+${JSON.stringify(selector)});e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`)
      for (const type of ['mousePressed', 'mouseReleased']) await win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 })
      await wait(200)
    }
    const capture = async (name, width, height) => {
      win.setContentSize(width, height); await wait(300)
      const image = await win.webContents.debugger.sendCommand('Page.captureScreenshot', { format: 'png', fromSurface: true })
      await writeFile(join(directory, name + '.png'), Buffer.from(image.data, 'base64'))
      receipt.screenshots.push({ name, file: name + '.png', width, height })
    }
    const key = async (name, virtualCode) => {
      for (const type of ['keyDown', 'keyUp']) await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type, key: name, code: name, windowsVirtualKeyCode: virtualCode })
    }
    const escape = () => key('Escape', 27)
    await win.loadFile(process.env.DERIVED_VISUAL_HTML)
    await ready('Boolean(window.derivedVisual && document.querySelector(\'[data-settings-pane="derived-actions"] [data-derived-action-id="take-over"]\'))')
    win.showInactive()
    if (process.env.DERIVED_FOCUS_PRESETS === '1') {
      await click('[data-derived-action-id="preset:organize"]')
      await ready("!!document.querySelector('.derived-actions__preset-text')?.textContent.trim()")
      await capture('settings-organize-dark', 1250, 900)
      await click('[data-derived-action-id="preset:learn"]')
      const earlier = await evaluate("document.querySelector('.derived-actions__preset-text').textContent")
      await click('[aria-label="Preview recipient"] button:last-child')
      assert.notEqual(await evaluate("document.querySelector('.derived-actions__preset-text').textContent"), earlier)
      await capture('settings-experience-dark', 1250, 900)
      await evaluate('derivedVisual.appearance("light")')
      win.setContentSize(560, 860); await wait(300)
      if (!await evaluate("document.querySelector('.derived-actions__preset-text')?.checkVisibility()")) await click('[data-derived-action-id="preset:learn"]')
      await capture('settings-experience-narrow-light', 560, 860)
      await click('[aria-label="Preset instruction"] .derived-actions__actions button')
      await ready("document.querySelector('input[value=multiple]')?.checked")
      await capture('settings-copy-narrow-light', 560, 860)
      receipt.complete = true
      return
    }
    await capture('settings-official-dark', 1250, 900)
    await click('[data-derived-action-id="review-this-work"]')
    await capture('settings-custom-dark', 1250, 900)
    const executorSection = 'fieldset.derived-actions__agent'
    const range = executorSection + ' button[aria-label="Allowed Executors"]'
    const checked = '[role="listbox"][aria-label="Allowed Executors"] [role="option"][aria-selected="true"]'
    await ready(`document.querySelector(${JSON.stringify(range)})?.checkVisibility() &&
      [...document.querySelectorAll('${executorSection} input[role="switch"]')].map(input => input.checked).join() === 'false,true'`)
    await evaluate(`document.querySelector('${executorSection}').scrollIntoView({block:'center'})`)
    await capture('settings-executor-range-dark', 1250, 900)
    await click(range)
    await ready(`document.querySelectorAll(${JSON.stringify(checked)}).length === 1`)
    const secondId = await evaluate(`document.querySelector('[role="listbox"][aria-label="Allowed Executors"] [role="option"][aria-selected="false"]').dataset.value`)
    const second = '[role="option"][data-value=' + JSON.stringify(secondId) + ']'
    await click(second)
    await ready(`document.querySelectorAll(${JSON.stringify(checked)}).length === 2`)
    await capture('settings-executor-menu-dark', 1250, 900)
    await click(second)
    await escape()
    await evaluate('derivedVisual.appearance("light")')
    win.setContentSize(560, 860); await wait(300)
    await click('[data-derived-action-id="review-this-work"]')
    await ready(`document.querySelector('${executorSection}')?.checkVisibility()`)
    await evaluate(`document.querySelector('${executorSection}').scrollIntoView({block:'center'})`)
    await capture('settings-executor-range-narrow-light', 560, 860)
    await click(range)
    await ready(`document.querySelectorAll(${JSON.stringify(checked)}).length === 1`)
    await capture('settings-executor-menu-narrow-light', 560, 860)
    await key('ArrowDown', 40)
    await key('End', 35)
    const lastExecutor = await evaluate(`(() => {
      const results = document.querySelector('[role="listbox"][aria-label="Allowed Executors"]')
      const last = [...results.querySelectorAll('[role="option"]')].at(-1)
      return { focused: document.activeElement === last, scrollTop: results.scrollTop,
        visible: last.getBoundingClientRect().bottom <= results.getBoundingClientRect().bottom + 1 }
    })()`)
    assert.ok(lastExecutor.focused && lastExecutor.scrollTop > 0 && lastExecutor.visible, 'Keyboard navigation scrolls to the final Executor')
    await escape()
    await ready(`document.activeElement.matches(${JSON.stringify(range)})`)
    receipt.executorKeyboard = { ...lastExecutor, focusReturned: true }
    win.setContentSize(1250, 900); await wait(300)
    await evaluate('derivedVisual.appearance("dark")')
    await click('.derived-actions__scope-choice:has(input[value="multiple"])')
    await ready(`document.querySelector('fieldset.derived-actions__agent').textContent.includes('confirm new Agents in the Launcher')`)
    await capture('settings-multiple-dark', 1250, 900)
    await click('.derived-actions__scope-choice:has(input[value="both"])')
    await evaluate('derivedVisual.appearance("light")')
    await capture('settings-both-light', 1250, 900)
    const preview = '[aria-label="Multiple Agent menu preview"]'
    await ready(`document.querySelector(${JSON.stringify(preview)})?.querySelectorAll('.derive-panel__actions [data-derive-trigger]').length >= 4`)
    await evaluate(`document.querySelector(${JSON.stringify(preview)}).scrollIntoView({block:'center'})`)
    const previewPositions = () => evaluate(`[...document.querySelectorAll('.derived-actions__preview-grid > div')].map(el => { const { x, y, width } = el.getBoundingClientRect(); return { x, y, width } })`)
    await capture('settings-shared-preview-light', 1250, 900)
    receipt.widePreviews = await previewPositions()
    const [left, right] = receipt.widePreviews
    assert.ok(left.x + left.width <= right.x && left.y === right.y, 'Both preview menus share one row in a wide editor')
    await click(`${preview} .derive-panel__actions [data-derive-trigger]`)
    await ready(`document.querySelector(${JSON.stringify(preview + ' .derive-panel__title')}).textContent === '找出可合并或收尾的任务'`)
    await capture('settings-both-narrow-light', 560, 860)
    await evaluate(`document.querySelector(${JSON.stringify(preview + ' .derive-panel__title')}).scrollIntoView({block:'center'})`)
    await capture('settings-shared-preview-narrow-light', 560, 860)
    receipt.narrowPreviews = await previewPositions()
    const [top, bottom] = receipt.narrowPreviews
    assert.ok(top.x === bottom.x && top.y < bottom.y, 'Both preview menus stack in a narrow editor')
    await win.setContentSize(1250, 900)
    await wait(300)
    await click('[data-derived-matrix]')
    await ready(`document.querySelector('[data-derive-definition="custom:review-this-work"]')?.textContent.includes("Unsaved")`)
    await ready(`document.querySelector('[data-derive-definition="custom:review-this-work"] td')?.textContent.includes("Confirm in Launcher when only context is available.")`)
    const matrix = '.derive-matrix'
    const matrixSize = async () => evaluate(`(() => {
      const scroller = document.querySelector('.derive-matrix')
      const cells = [...scroller.querySelectorAll('[data-derive-definition="built-in:take-over"] td')]
      const [first, second] = cells.map(cell => cell.getBoundingClientRect())
      return { width: scroller.clientWidth, contentWidth: scroller.scrollWidth, rows: scroller.querySelectorAll('tbody tr').length,
        sideBySide: first.y === second.y && first.right <= second.x, stacked: first.bottom <= second.y }
    })()`)
    await capture('settings-matrix-light', 1250, 900)
    receipt.wideMatrix = await matrixSize()
    assert.ok(receipt.wideMatrix.rows === 8 && receipt.wideMatrix.sideBySide && receipt.wideMatrix.contentWidth <= receipt.wideMatrix.width)
    await evaluate('derivedVisual.appearance("dark")')
    await capture('settings-matrix-dark', 1250, 900)
    win.setContentSize(560, 860)
    await wait(300)
    await evaluate(`document.querySelector('${matrix}').scrollTop = 0`)
    await capture('settings-matrix-narrow-dark', 560, 860)
    receipt.narrowMatrix = await matrixSize()
    assert.ok(receipt.narrowMatrix.stacked && receipt.narrowMatrix.contentWidth <= receipt.narrowMatrix.width)
    await evaluate('derivedVisual.appearance("light")')
    await capture('settings-matrix-narrow-light', 560, 860)
    await evaluate(`document.querySelector('${matrix}').scrollTop = document.querySelector('${matrix}').scrollHeight`)
    await capture('settings-matrix-drafts-narrow-light', 560, 860)
    win.setContentSize(1250, 900)
    await wait(300)
    await click('[aria-label="Back to Derived actions"]')
    await ready(`document.activeElement.matches('[data-derived-matrix]')`)
    await click('[data-derived-action-id="pass-on-experience"]')
    await capture('settings-hidden-official-light', 1250, 900)
    await click('[data-derived-action-id="try-another-approach"]')
    await capture('settings-custom-narrow-light', 560, 860)
    await win.loadFile(process.env.DERIVED_VISUAL_HTML, { search: 'scene=surface' })
    await ready('Boolean(window.derivedVisual && document.querySelector(\'.session-takeover[data-derived-action]\'))')
    await evaluate('derivedVisual.appearance("dark")')
    await wait(400)
    await capture('surface-dark', 1250, 860)
    await evaluate('derivedVisual.appearance("light")')
    await capture('surface-light-narrow', 560, 860)
    await win.loadFile(process.env.DERIVED_VISUAL_HTML, { search: 'scene=menu' })
    await ready('Boolean(window.derivedVisual && document.querySelector(\'[role="group"][aria-label="Session lifecycle"]\'))')
    await evaluate('derivedVisual.appearance("dark")'); await wait(300)
    await capture('menu-custom-dark', 520, 620)
    await evaluate('derivedVisual.appearance("light")'); await wait(300)
    await capture('menu-custom-light', 520, 620)
    win.setContentSize(1250, 900)
    await win.loadFile(process.env.DERIVED_VISUAL_HTML, { search: 'scene=prompts' })
    const provider = 'button[aria-label="Prompt Provider scope"]'
    await ready(`Boolean(document.querySelector('[data-prompt-id="review"]'))`)
    if (!await evaluate(`document.querySelector(${JSON.stringify(provider)})?.checkVisibility()`)) await click('[data-prompt-id="review"]')
    await ready(`document.querySelector(${JSON.stringify(provider)})?.checkVisibility()`)
    await click(provider)
    await ready(`Boolean(document.querySelector('[role="option"][data-value="codex"][aria-selected="true"]'))`)
    await capture('settings-prompt-provider-menu-dark', 1250, 900)
    await escape()
    await evaluate('derivedVisual.appearance("light")')
    win.setContentSize(560, 860); await wait(300)
    if (!await evaluate(`document.querySelector(${JSON.stringify(provider)})?.checkVisibility()`)) await click('[data-prompt-id="review"]')
    await click(provider)
    await ready(`Boolean(document.querySelector('[role="option"][data-value="codex"][aria-selected="true"]'))`)
    await capture('settings-prompt-provider-menu-narrow-light', 560, 860)
    receipt.complete = true
  } catch (error) { receipt.complete = false; receipt.failure = { message: error instanceof Error ? error.message : String(error) } }
  finally {
    writeFileSync(join(directory, 'capture.json'), JSON.stringify(receipt, null, 2))
    app.quit()
  }
})
