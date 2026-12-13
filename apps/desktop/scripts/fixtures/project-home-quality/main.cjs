const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const syncFs = require('node:fs')
const path = require('node:path')
const { app, BrowserWindow } = require('electron')

const [html, temporary, evidence] = process.argv.slice(2)
app.setPath('userData', path.join(temporary, 'user-data'))
app.setPath('sessionData', path.join(temporary, 'session-data'))
const report = { schema: 'agentmux.project-home-quality.v1', passed: false, frames: [], assertions: [] }
let win

app.whenReady().then(async () => {
  try {
    win = new BrowserWindow({
      width: 1180,
      height: 760,
      useContentSize: true,
      show: false,
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false }
    })
    win.webContents.on('console-message', details => {
      if (details.level === 'error') console.error(details.message)
    })
    const read = code => win.webContents.executeJavaScript(code)
    const paint = () => read('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    const until = async (label, code) => {
      const deadline = Date.now() + 12000
      do {
        if (await read(code)) return
        await new Promise(resolve => setTimeout(resolve, 40))
      } while (Date.now() < deadline)
      throw new Error(`Scene not ready: ${label}`)
    }
    const capture = async (name, label) => {
      await paint()
      await new Promise(resolve => setTimeout(resolve, 160))
      const geometry = await read(`(() => {
        const node = document.querySelector('.project-home-surface')
        const rect = node.getBoundingClientRect()
        return {
          width: innerWidth,
          height: innerHeight,
          surface: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, bottom: rect.bottom, right: rect.right },
          state: node.querySelector('[data-home-state]')?.dataset.homeState,
          appearance: document.documentElement.dataset.appearance,
          documentWidth: document.documentElement.scrollWidth,
          lead: node.querySelector('.project-home__lead')?.textContent ?? '',
          cards: [...node.querySelectorAll('.project-home__card')].map(card => card.getAttribute('aria-label'))
        }
      })()`)
      assert.ok(geometry.surface.width > 0 && geometry.surface.height > 0, `${label} has a visible Project Home`)
      assert.ok(geometry.documentWidth <= geometry.width + 1, `${label} has no horizontal overflow`)
      assert.ok(geometry.surface.right <= geometry.width + 1, `${label} stays inside the viewport`)
      const bytes = (await win.webContents.capturePage()).toPNG()
      await fs.writeFile(path.join(evidence, `${name}.png`), bytes)
      report.frames.push({ path: `${name}.png`, label, geometry, sha256: require('node:crypto').createHash('sha256').update(bytes).digest('hex') })
    }

    await win.loadFile(html)
    await until('Topics fixture ready', 'window.topicsQuality?.ready')
    await read('topicsQuality.theme("light"); topicsQuality.empty()')
    await until('empty Project Home', 'document.querySelector(".project-home__lead h2")?.textContent.includes("Start your first Topic")')
    await capture('project-home-empty-light', 'Empty Project Home has one clear creation step')

    await read('topicsQuality.theme("dark"); topicsQuality.projectHomeActive()')
    await until('active Project Home', 'document.querySelector(".project-home__lead h2")?.textContent.includes("Continue")')
    assert.ok(await read('document.querySelector("[aria-label=\\"Continue Design system and interaction quality\\"]") !== null'))
    report.assertions.push({ name: 'active-next-step-owner', passed: true })
    await capture('project-home-active-dark', 'Active Project Home leads with Continue working')

    await read('topicsQuality.theme("light"); topicsQuality.projectHomeRecovery()')
    win.setContentSize(760, 560)
    await paint()
    await until('recovery Project Home', 'document.querySelector(".project-home__lead h2")?.textContent.includes("Design direction session")')
    assert.ok(await read('document.querySelector("[aria-label=\\"Resume Design direction session\\"]") !== null'))
    report.assertions.push({ name: 'recovery-candidate-owner', passed: true })
    await capture('project-home-recovery-narrow-light', 'Recovery Project Home keeps Resume visible in a narrow light frame')

    win.setContentSize(1200, 800)
    await read('topicsQuality.theme("dark"); topicsQuality.projectHomeActive()')
    await paint()
    await require('./project-tree.cjs')({ win, report, read, until, capture, paint })
    report.passed = true
  } catch (error) {
    report.failure = { name: error.name, message: error.message, stack: error.stack }
    if (win && !win.isDestroyed()) syncFs.writeFileSync(path.join(evidence, 'failure.png'), (await win.webContents.capturePage()).toPNG())
  } finally {
    if (win && !win.isDestroyed()) win.destroy()
    syncFs.writeFileSync(path.join(evidence, 'actual.json'), JSON.stringify(report, null, 2))
    app.exit(report.passed ? 0 : 1)
  }
})
