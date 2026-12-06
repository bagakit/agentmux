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
      await new Promise(done => setTimeout(done, 160))
      await read(frame)
      assert.equal(await read(bounds), true, 'Original workface and toolkit controls do not overlap or leave the window')
      const readings = await read(`Array.from(document.querySelectorAll('button .toolkit-status-metric')).map(node => node.textContent)`)
      if (width > 1000) {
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
    await fs.writeFile(path.join(evidence, stage + '-scene.json'), JSON.stringify({ completed: true, frames }, null, 2))
    win.destroy(); app.exit(0)
  } catch (error) {
    await fs.writeFile(path.join(evidence, stage + '-scene.json'), JSON.stringify({ completed: false, failure: error.stack, frames }, null, 2))
    console.error(error.stack)
    win?.destroy(); app.exit(1)
  }
})
