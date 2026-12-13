const {app, BrowserWindow, Menu} = require('electron')
const fs = require('node:fs/promises')
const path = require('node:path')
const assert = require('node:assert/strict')
const {createHash} = require('node:crypto')
const [html, , , privateRoot, evidence, stage] = process.argv.slice(2)
for (const key of ['home', 'userData', 'sessionData']) app.setPath(key, path.join(privateRoot, key))
app.on('window-all-closed', () => {})
app.whenReady().then(async () => {
  let win
  const frames = []
  try {
    Menu.setApplicationMenu(null)
    win = new BrowserWindow({ width: 1120, height: 570, show: false, webPreferences: { backgroundThrottling: false, sandbox: true } })
    await win.loadFile(html)
    win.webContents.on('console-message', (_event, details) => {
      if (details.level === 'error') console.error(details.message)
    })
    const read = code => win.webContents.executeJavaScript(code)
    const frame = 'new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))'
    const bounds = `(() => {
      const controls = Array.from(document.querySelectorAll('.window-status-bar__surface-switch, .window-status-bar__utilities > button, .toolkit-statusbar > button'))
      const rectangles = controls.map(control => control.getBoundingClientRect()).sort((a, b) => a.left - b.left)
      return rectangles.every((rectangle, index) => rectangle.left >= 0 && rectangle.right <= innerWidth &&
        (!index || rectangles[index - 1].right <= rectangle.left + 1))
    })()`
    async function waitUntil(condition) {
      for (let index = 0; index < 45; index++) {
        await read(frame)
        if (await read(condition)) return
      }
      throw new Error('Expected visual state is missing: ' + condition)
    }
    async function openAndCheckFocus(label) {
      const selector = `button[aria-label="${label}"]`
      await read(`(() => { const button = document.querySelector(${JSON.stringify(selector)}); button.focus(); button.click() })()`)
      await waitUntil(`document.activeElement?.hasAttribute('data-toolkit-close')`)
    }
    async function capture(file, width, height, theme, scene) {
      win.setContentSize(width, height)
      if (scene === 'footer' || scene === 'settings' || scene === 'baseline') await read(`window.metricsScene('${theme}', '${scene}')`)
      await waitUntil(`innerWidth === ${width} && document.documentElement.dataset.appearance === '${theme}'`)
      if (scene === 'settings') await waitUntil("document.querySelector('.toolkit-settings__network select')?.selectedOptions[0]?.textContent === 'en0'")
      await new Promise(done => setTimeout(done, scene.endsWith('speed') ? 750 : 160))
      await read(frame)
      assert.equal(await read(bounds), true, 'Original workface and toolkit controls do not overlap or leave the window')
      const readings = await read(`Array.from(document.querySelectorAll('button .toolkit-status-metric')).map(node => node.textContent)`)
      if (scene === 'speed') assert.ok(readings.includes('TPS≈57 tok/s'))
      else if (width > 1000) {
        assert.ok(readings.some(text => text === 'CPU36%'), 'Wide footer shows the live CPU reading')
        if (scene === 'footer') assert.ok(readings.includes('App3.0 GiB') && readings.includes('Runs12.0 GiB'), 'App and Run memory are distinct')
        assert.ok(readings.some(text => text === 'Turn21 tok/s'), 'Wide footer shows the original turn rate')
        assert.ok(readings.some(text => text === 'Quota42 %'), 'Wide footer shows the custom reading')
      }
      if (width < 500) assert.ok(!readings.some(text => text.startsWith('CPU')), 'Narrow footer keeps the workface controls')
      const image = await win.webContents.capturePage(), bytes = image.toPNG()
      await fs.writeFile(path.join(evidence, file), bytes)
      frames.push({ file, width, height, theme, scene, readings, sha256: createHash('sha256').update(bytes).digest('hex') })
    }
    await capture('toolkit-status-wide-light.png', 1460, 400, 'light', 'baseline')
    await capture('toolkit-status-memory-light.png', 1800, 400, 'light', 'footer')
    for (const width of [900, 730, 599, 490, 420]) {
      win.setContentSize(width, 460)
      await waitUntil(`innerWidth === ${width}`)
      assert.equal(await read(bounds), true, 'Controls survive the first narrow frame at ' + width)
    }
    await capture('toolkit-status-resize-light.png', 490, 460, 'light', 'resize')
    await capture('toolkit-status-narrow-dark.png', 420, 460, 'dark', 'footer')
    await openAndCheckFocus('Performance')
    await waitUntil("document.querySelector('.toolkit-status-metric-details')?.textContent.includes('128.0 GiB')")
    await capture('toolkit-status-narrow-performance.png', 420, 460, 'dark', 'performance')
    await read("document.querySelector('[data-toolkit-close]').click()")
    await openAndCheckFocus('More tools')
    await waitUntil("document.querySelector('.toolkit-overflow__list')?.children.length > 0")
    await capture('toolkit-status-narrow-more.png', 420, 460, 'dark', 'overflow')
    await read("document.querySelector('[data-toolkit-close]').click()")
    await capture('toolkit-settings-wide-light.png', 880, 660, 'light', 'settings')
    await capture('toolkit-settings-narrow-dark.png', 420, 720, 'dark', 'settings')
    win.setContentSize(980, 750)
    await read("window.metricsScene('light','usage')")
    await waitUntil("document.querySelector('.model-usage summary')?.clientWidth > 0")
    await read("document.querySelector('.model-usage summary').click()")
    await waitUntil("document.querySelectorAll('.model-usage__rows button').length === 3")
    await read("document.querySelector('.model-usage').scrollIntoView({block:'center'})")
    assert.equal(await read("document.querySelector('.settings-agent-toolbar .settings-resource-count').textContent"),
      '1 global template · Checked on This Mac', 'The template count and Host remain readable')
    await capture('executor-usage.png', 980, 840, 'light', 'usage')
    await read("document.querySelector('.model-usage__rows button').click()")
    await read("window.metricsScene('dark','usage')")
    await waitUntil("document.querySelector('.model-usage__bars [data-dim]')")
    win.setContentSize(420, 760)
    await waitUntil("innerWidth === 420 && document.querySelector('.model-usage__body')?.clientWidth > 300")
    await read("document.querySelector('.settings-resource-editor').scrollTop = 0")
    await capture('executor-usage-narrow.png', 420, 760, 'dark', 'usage')
    async function calendar(unit, theme, width, height) {
      win.setContentSize(width, height)
      await read(`window.metricsScene('${theme}', 'usage')`)
      await read(`document.querySelector('.model-usage [data-option="${unit}"]').click()`)
      await waitUntil(`innerWidth === ${width} && document.querySelector('.usage-map__grid[data-period="${unit}"] [data-level]')`)
      await read("document.querySelector('.model-usage__body').scrollIntoView({block:'center'})")
      assert.equal(await read("Array.from(document.querySelectorAll('.usage-map, .usage-map__grid, .model-usage__body')).every(el => el.scrollWidth <= el.clientWidth + 1)"), true)
    }
    await calendar('day', 'dark', 420, 800)
    await capture('executor-day.png', 420, 800, 'dark', 'day')
    await calendar('week', 'dark', 420, 800)
    await read("document.querySelector('.model-usage__rows button').click()")
    await waitUntil("document.querySelector('.usage-map__scale')?.textContent.includes('All models') && document.querySelector('.usage-map [data-dim]')")
    await capture('executor-week-narrow.png', 420, 800, 'dark', 'week')
    await read("document.querySelector('.model-usage__rows button').click()")
    await calendar('week', 'dark', 980, 840)
    await read("document.querySelector('.usage-map__grid [data-level=\"5\"]').click()")
    await waitUntil("document.querySelector('.model-usage__selection')")
    await read("document.querySelector('.model-usage').scrollIntoView({block:'center'})")
    await capture('executor-week.png', 980, 840, 'dark', 'week')
    await calendar('month', 'light', 980, 940)
    await waitUntil("document.querySelector('.usage-map__grid [data-future]')")
    await capture('executor-month.png', 980, 940, 'light', 'month')
    await calendar('month', 'light', 420, 880)
    await capture('executor-month-narrow.png', 420, 880, 'light', 'month')
    await read("window.metricsScene('dark', 'usage')")
    win.setContentSize(1800, 740)
    await waitUntil("document.querySelector('button[data-toolkit-id=\"builtin:agent-observation\"] .toolkit-status-metric')?.textContent === 'TPS≈57 tok/s'")
    await openAndCheckFocus('Agent observation')
    await waitUntil("document.querySelector('.usage-speed .performance-trend-reader')")
    await capture('toolkit-speed.png', 1800, 740, 'dark', 'speed')
    await read("document.querySelector('.usage-speed svg.performance-trend').focus()")
    win.webContents.sendInputEvent({type:'keyDown',keyCode:'Left'})
    win.webContents.sendInputEvent({type:'keyUp',keyCode:'Left'})
    await waitUntil("document.querySelector('.usage-speed [data-sample-state=selected]')?.textContent.includes('62 tok/s')")
    await capture('toolkit-speed-narrow.png', 420, 760, 'dark', 'narrow-speed')
    await fs.writeFile(path.join(evidence, stage + '-scene.json'), JSON.stringify({ completed: true, frames }, null, 2))
    win.destroy(); app.exit(0)
  } catch (error) {
    await fs.writeFile(path.join(evidence, stage + '-scene.json'), JSON.stringify({ completed: false, failure: error.stack, frames }, null, 2))
    console.error(error.stack)
    win?.destroy(); app.exit(1)
  }
})
