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
      const controls = Array.from(document.querySelectorAll('.window-status-bar__surface-switch, .window-status-bar__utilities button'))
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
    async function reduceMotion() {
      win.webContents.debugger.attach('1.3')
      await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
      await waitUntil('matchMedia("(prefers-reduced-motion: reduce)").matches')
    }
    async function restoreMotion() {
      await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia', { features: [] })
      win.webContents.debugger.detach()
    }
    async function capture(file, width, height, theme, scene) {
      win.setContentSize(width, height)
      if (scene === 'footer' || scene === 'settings' || scene === 'baseline') await read(`window.metricsScene('${theme}', '${scene}')`)
      await waitUntil(`innerWidth === ${width} && document.documentElement.dataset.appearance === '${theme}'`)
      if (scene === 'settings') await waitUntil("document.querySelector('.toolkit-settings__network select')?.selectedOptions[0]?.textContent === 'en0'")
      await new Promise(done => setTimeout(done, scene.endsWith('speed') ? 750 : 160))
      await read(frame)
      if (scene === 'speed' || scene === 'narrow-speed') {
        assert.equal(await read(`(() => {
          const plot = document.querySelector('.usage-speed .performance-trend')
          const end = plot.querySelector('.performance-trend__latest circle:last-child').getBoundingClientRect()
          const cursor = plot.querySelector('.performance-trend__cursor circle')?.getBoundingClientRect()
          return Math.abs(end.left + end.width / 2 - plot.getBoundingClientRect().right) < 1
            && Math.abs(end.width - end.height) < 1 && (!cursor || Math.abs(cursor.width - cursor.height) < 1)
        })()`), true, 'Session plot reaches the final sample without stretching the markers')
      }
      if (scene === 'performance') {
        await waitUntil(`(() => {
          const panel = document.querySelector('.performance-popover')
          const lines = [...panel.querySelectorAll('.performance-live .performance-trend__line')]
          return lines.length === 2
            && !panel.getAnimations({ subtree: true }).some(a => a.playState === 'running' && a.effect.getComputedTiming().endTime < Infinity)
        })()`)
        assert.equal(await read(`[...document.querySelectorAll('.performance-live .performance-trend__line')].every(line =>
          [.6, .8, .98].every(part => line.isPointInStroke(line.getPointAtLength(line.getTotalLength() * part))))`),
          true, 'CPU and memory strokes reach their latest readings after resize')
        assert.equal(await read(`(() => {
          const body = document.querySelector('.performance-body').getBoundingClientRect()
          const leaders = document.querySelectorAll('.performance-metric__leader')
          const gauges = document.querySelectorAll('.performance-host-gauge')
          return leaders.length === 2 && gauges.length === 2 && [...leaders, ...gauges].every(item => {
            const box = item.getBoundingClientRect()
            return item.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && item.scrollWidth <= item.clientWidth &&
              box.top >= body.top && box.bottom <= body.bottom && box.left >= body.left && box.right <= body.right
          })
        })()`), true, 'Both leading groups and whole-host dials fit above the footer on first open')
      }
      assert.equal(await read(bounds), true, 'Original workface and toolkit controls do not overlap or leave the window')
      const readings = await read(`Array.from(document.querySelectorAll('button .toolkit-status-metric')).map(node => node.textContent)`)
      if (scene === 'speed') assert.ok(readings.includes('Session≈57 tok/s'))
      else if (width > 1000) {
        assert.ok(readings.some(text => text === 'CPU36%'), 'Wide footer shows the live CPU reading')
        if (scene === 'footer') assert.ok(readings.includes('App3.0 GiB') && readings.includes('Runs12.0 GiB'), 'App and Run memory are distinct')
        assert.ok(readings.some(text => /^Fleet[0-9.]+ tok\/s$/.test(text)), 'Wide footer shows the default rolling throughput')
        assert.ok(readings.some(text => text === 'Quota42 %'), 'Wide footer shows the custom reading')
      }
      if (width < 500) assert.ok(!readings.some(text => text.startsWith('CPU')), 'Narrow footer keeps the workface controls')
      const image = await win.webContents.capturePage(), bytes = image.toPNG()
      await fs.writeFile(path.join(evidence, file), bytes)
      frames.push({ file, width, height, theme, scene, readings, sha256: createHash('sha256').update(bytes).digest('hex') })
    }
    await capture('toolkit-status-wide-light.png', 1460, 400, 'light', 'baseline')
    await capture('toolkit-status-memory-light.png', 1800, 400, 'light', 'footer')
    win.setContentSize(1800, 720)
    await openAndCheckFocus('Agent observation')
    await waitUntil("document.querySelector('[aria-label=\"Fleet throughput\"] .performance-trend-reader')")
    await capture('toolkit-fleet.png', 1800, 720, 'light', 'fleet')
    assert.deepEqual(await read("Array.from(document.querySelectorAll('.usage-rates meter'), m => [m.value, m.max])"),
      [[90, 90], [90, 90], [60, 90]], 'Native meters retain the report denominator')
    assert.equal(await read("document.querySelectorAll('.performance-trend__reports rect').length"), 30)
    assert.match(await read("document.querySelector('.fleet-output .performance-trend-detail small').textContent"), /3 reports/)
    const chart = await read("document.querySelector('.fleet-output .performance-trend').getBoundingClientRect().toJSON()")
    win.webContents.sendInputEvent({ type:'mouseMove', x: Math.round(chart.left + chart.width / 60), y: Math.round(chart.bottom - 8) })
    await waitUntil(`document.querySelector('.fleet-output [data-sample-state=preview]')?.textContent.includes('Output 475 tok/s · Input 5,400 tok/s')`)
    const drag = (type, index) => win.webContents.sendInputEvent({ type, button:'left', clickCount:1, modifiers: type === 'mouseMove' ? ['leftButtonDown'] : [],
      x: Math.round(chart.left + chart.width * (index + .5) / 30), y: Math.round(chart.bottom - 8) })
    drag('mouseDown', 0)
    await waitUntil(`document.querySelector('.fleet-output [data-sample-state=selected]')?.textContent.includes('Output 475 tok/s')`)
    drag('mouseMove', 12)
    await waitUntil(`document.querySelector('.fleet-output [data-sample-state=selected]')?.textContent.includes('Output 517 tok/s')`)
    drag('mouseUp', 12)
    await read(`document.querySelector('.fleet-output [aria-label^="Latest "]').click()`)
    win.webContents.sendInputEvent({ type:'mouseMove', x: 1, y: 1 })
    await capture('toolkit-fleet-narrow.png', 420, 680, 'light', 'fleet')
    assert.ok(await read("document.querySelector('.performance-trend-scales')?.textContent.includes('23.9K')"),
      'The compact scale uses the same language as the legend')
    assert.equal(await read(`(() => {
      const values = [...document.querySelectorAll('.fleet-output__rates dd small')].map(el => el.getBoundingClientRect().bottom)
      return values.length === 3 && Math.max(...values) - Math.min(...values) <= 1
    })()`), true, 'All three units stay aligned in a narrow window')
    await read("window.metricsScene('dark','footer')")
    await reduceMotion()
    await capture('toolkit-fleet-still.png', 920, 740, 'dark', 'fleet')
    await restoreMotion()
    await read("document.querySelector('.fleet-output .performance-trend').focus()")
    win.webContents.sendInputEvent({type:'keyDown',keyCode:'Left'})
    win.webContents.sendInputEvent({type:'keyUp',keyCode:'Left'})
    await waitUntil(`document.querySelector('.fleet-output [data-sample-state=selected]')?.textContent.includes('Input')`)
    await capture('toolkit-fleet-selected.png', 920, 740, 'dark', 'fleet')
    assert.equal(await read(`(() => {
      const plot = document.querySelector('.fleet-output .performance-trend')
      const peak = plot.querySelector('.performance-trend__peak').getBoundingClientRect()
      const { left, width } = plot.getBoundingClientRect()
      const cursor = plot.querySelector('.performance-trend__cursor circle').getBoundingClientRect()
      return Math.abs(cursor.width - cursor.height) < 1 && Math.floor((peak.left + peak.width / 2 - left) / width * 30) === 12
    })()`), true, 'Round cursor and peak at the highest output bucket')
    await read(`document.querySelector('.fleet-output [aria-label="Next sample"]').click()`)
    await waitUntil(`document.querySelector('.fleet-output [aria-label="Next sample"]:disabled')`)
    await read(`document.querySelector('.fleet-output [aria-label^="Latest "]').click()`)
    await waitUntil("document.querySelector('.performance-trend-inspect')")
    await read("document.querySelector('.performance-trend-inspect').click()")
    await waitUntil(`document.querySelector('.fleet-output [data-sample-state=selected]')?.textContent.includes('Output 517 tok/s')`)
    await read("document.querySelector('.performance-actions button').click()")
    await waitUntil(`document.querySelector('.fleet-output [data-sample-state=selected]')?.textContent.includes('Output 517 tok/s')`)
    await read(`document.querySelector('.fleet-output [aria-label="Next sample"]').focus()`)
    win.webContents.sendInputEvent({type:'keyDown',keyCode:'Escape'})
    win.webContents.sendInputEvent({type:'keyUp',keyCode:'Escape'})
    await waitUntil(`document.activeElement === document.querySelector('.fleet-output .performance-trend') &&
      document.querySelector('.fleet-output [data-sample-state=idle]')`)
    for (const [sample, expected] of [['untimed', 'No matching engine timing'], ['partial', 'Partial coverage']]) {
      await read(`window.metricsScene('dark', 'footer', '${sample}')`)
      await read("document.querySelector('.performance-actions button').click()")
      await waitUntil(`document.querySelector('.fleet-output')?.textContent.includes('${expected}')`)
      await capture('toolkit-fleet-' + sample + '.png', 920, 740, 'dark', 'fleet')
    }
    await read("document.querySelector('[data-toolkit-close]').click()")
    await read("window.metricsScene('light','observation')")
    await waitUntil("document.querySelector('section[aria-label=\"Agent observation\"]')")
    await capture('toolkit-observation-settings.png', 760, 620, 'light', 'observation')
    await read(`document.querySelector('[aria-label="Observation scope"]').click()`)
    await waitUntil("document.querySelectorAll('[role=option]').length >= 5")
    await capture('toolkit-observation-sources.png', 760, 710, 'light', 'sources')
    await read(`Array.from(document.querySelectorAll('[role=option]')).find(node => node.textContent.includes('Workspace agent')).click()`)
    await waitUntil(`document.querySelector('input[value="decode"]')`)
    await read(`document.querySelector('input[value="decode"]').click()`)
    await waitUntil(`document.querySelector('.toolkit-settings__preview-tool')?.textContent.includes('Decode')`)
    await capture('toolkit-observation-decode.png', 420, 840, 'light', 'decode')
    await read("window.metricsScene('light','footer')")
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
    await capture('toolkit-performance-overview.png', 920, 820, 'dark', 'performance')
    const navTop = await read("document.querySelector('.performance-navigation').getBoundingClientRect().top")
    const compactWidth = await read("document.querySelector('.performance-popover').clientWidth")
    await read(`document.querySelector('.performance-live [aria-label="Inspect App CPU peak"]').click()`)
    await waitUntil(`document.querySelectorAll('.performance-live .performance-trend__cursor').length === 2`)
    await capture('toolkit-performance-inspect.png', 920, 820, 'dark', 'load')
    await read(`document.querySelector('.performance-live [aria-label="Clear App CPU sample selection"]').click()`)
    for (const id of ['resources', 'reclaim', 'diagnostics', 'artifacts']) {
      await read(`document.querySelector('[data-performance-section-tab="${id}"]').click()`)
      await waitUntil(`document.querySelector('[data-performance-section="${id}"]')?.clientHeight > 0`)
      if (id === 'reclaim') await waitUntil("document.querySelector('.performance-cache-bar')?.clientWidth > 0")
      await capture('toolkit-performance-' + id + '.png', 920, 820, 'dark', id)
      assert.equal(await read("document.querySelector('.performance-navigation').getBoundingClientRect().top"), navTop,
        'Tabs stay under the pointer when switching pages')
      assert.equal(await read(`(() => {
        const body = document.querySelector('.performance-body')
        return body.scrollWidth <= body.clientWidth + 1
      })()`), true, id + ' fits the Performance reader')
    }
    await read(`document.querySelector('[data-performance-section-tab="overview"]').click()`)
    await read("document.querySelector('.performance-status-details > summary').click()")
    await waitUntil("document.querySelector('.performance-status-details[open] .toolkit-status-metric-details')?.clientHeight > 0")
    await read("document.querySelector('.performance-status-details > summary').click()")
    for (const [entry, scope] of [['.performance-overview-runs', 'runs'], ['.performance-live__heading .performance-inline-action', 'app']]) {
      await read(`document.querySelector('${entry}').click()`)
      await waitUntil(`document.querySelector('[data-settings-target="${scope}"][aria-pressed=true]')?.clientWidth > 0`)
      await read(`document.querySelector('[data-performance-section-tab="overview"]').click()`)
    }
    await read("window.metricsScene('light','footer')")
    await read(`document.querySelector('[aria-label="Expand Performance"]').click()`)
    await waitUntil("document.querySelector('.performance-workbench[data-expanded=true]')")
    await capture('toolkit-performance-expanded.png', 920, 820, 'light', 'performance')
    await reduceMotion()
    await read(`document.querySelector('[aria-label="Compact Performance"]').click()`)
    await waitUntil("document.querySelector('.performance-workbench[data-expanded=false]')")
    await capture('toolkit-performance-still.png', 920, 820, 'light', 'performance')
    assert.equal(await read("document.querySelector('.performance-popover').clientWidth"), compactWidth,
      'First open and return from expanded mode share the same compact width')
    await restoreMotion()
    await read("document.querySelector('[data-toolkit-close]').click()")
    win.setContentSize(420, 460)
    await read("window.metricsScene('dark','footer')")
    await waitUntil("innerWidth === 420")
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
    await waitUntil("document.querySelector('button[data-toolkit-id=\"builtin:agent-observation\"] .toolkit-status-metric')?.textContent === 'Session≈57 tok/s'")
    await openAndCheckFocus('Agent observation')
    await waitUntil("document.querySelector('.usage-speed .performance-trend-reader')")
    await capture('toolkit-speed.png', 1800, 740, 'dark', 'speed')
    await read("document.querySelector('.usage-speed svg.performance-trend').focus()")
    win.webContents.sendInputEvent({type:'keyDown',keyCode:'Left'})
    win.webContents.sendInputEvent({type:'keyUp',keyCode:'Left'})
    await waitUntil("document.querySelector('.usage-speed [data-sample-state=selected]')?.textContent.includes('62 tok/s')")
    await capture('toolkit-speed-narrow.png', 420, 760, 'dark', 'narrow-speed')
    await read("document.querySelector('.usage-rates').scrollIntoView({ block: 'center' })")
    await waitUntil("document.querySelector('.usage-rates')?.textContent.includes('No matching engine timing')")
    await capture('toolkit-speed-coverage.png', 420, 760, 'dark', 'coverage')
    await fs.writeFile(path.join(evidence, stage + '-scene.json'), JSON.stringify({ completed: true, frames }, null, 2))
    win.destroy(); app.exit(0)
  } catch (error) {
    await fs.writeFile(path.join(evidence, stage + '-scene.json'), JSON.stringify({ completed: false, failure: error.stack, frames }, null, 2))
    console.error(error.stack)
    win?.destroy(); app.exit(1)
  }
})
