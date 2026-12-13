const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const syncFs = require('node:fs')
const path = require('node:path')
const { app, BrowserWindow } = require('electron')

const [html, temporary, evidence] = process.argv.slice(2)
for (const [key, directory] of Object.entries({ home: path.join(temporary, 'user-data/home'), appData: path.join(temporary, 'app-data'),
  userData: path.join(temporary, 'user-data'), sessionData: path.join(temporary, 'session-data') })) {
  syncFs.mkdirSync(directory, { recursive: true })
  app.setPath(key, directory)
  assert.equal(app.getPath(key), directory)
}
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
    const capture = async (name, label, required = [], surface = '[data-project-home]') => {
      await paint()
      await new Promise(resolve => setTimeout(resolve, 160))
      const geometry = await read(`(() => {
        const node = document.querySelector(${JSON.stringify(surface)})
        const rect = node.getBoundingClientRect()
        const targets = ${JSON.stringify(required)}.map(selector => {
          const target = node.querySelector(selector)
          if (!target) return { selector, missing: true }
          const { top, bottom, left, right, width, height } = target.getBoundingClientRect()
          const visible = width > 0 && height > 0 && target.checkVisibility({ opacityProperty: true, visibilityProperty: true })
          const inside = top >= Math.max(rect.top, 0) - 1 && bottom <= Math.min(rect.bottom, innerHeight) + 1 &&
            left >= Math.max(rect.left, 0) - 1 && right <= Math.min(rect.right, innerWidth) + 1
          const reachable = !target.disabled && target.contains(document.elementFromPoint(left + width / 2, top + height / 2))
          return { selector, text: target.innerText, top, bottom, left, right, visible, inside, reachable }
        })
        return {
          width: innerWidth,
          height: innerHeight,
          surface: { x: rect.x, y: rect.y, width: rect.width, height: rect.height, bottom: rect.bottom, right: rect.right },
          state: node.querySelector('[data-home-state]')?.dataset.homeState,
          appearance: document.documentElement.dataset.appearance,
          documentWidth: document.documentElement.scrollWidth,
          overflow: node.scrollWidth - node.clientWidth, scrollTop: node.scrollTop, targets,
          lead: node.querySelector('.project-home__lead')?.innerText ?? '',
          cards: [...node.querySelectorAll('.project-home__card')].map(card => card.getAttribute('aria-label'))
        }
      })()`)
      assert.ok(geometry.surface.width > 0 && geometry.surface.height > 0, `${label} has a visible Project Home`)
      assert.ok(geometry.documentWidth <= geometry.width + 1, `${label} has no horizontal overflow`)
      assert.ok(geometry.surface.right <= geometry.width + 1, `${label} stays inside the viewport`)
      assert.ok(geometry.overflow <= 1, label + ' has no horizontal scrolling inside Project Home')
      if (required.length) assert.equal(geometry.scrollTop, 0, label + ' starts at the top')
      for (const target of geometry.targets) assert.ok(target.visible && target.inside && target.reachable,
        label + ' must show the whole target before scrolling ' + JSON.stringify(target))
      const bytes = (await win.webContents.capturePage()).toPNG()
      await fs.writeFile(path.join(evidence, `${name}.png`), bytes)
      report.frames.push({ path: `${name}.png`, label, geometry, sha256: require('node:crypto').createHash('sha256').update(bytes).digest('hex') })
      return geometry
    }

    await win.loadFile(html)
    await until('Topics fixture ready', 'window.topicsQuality?.ready')
    await read('topicsQuality.theme("light"); topicsQuality.empty()')
    await until('empty Project Home', 'document.querySelector(".project-home__lead h2")?.textContent.includes("Start your first Topic")')
    await capture('project-home-empty-light', 'Empty Project Home has one clear creation step', ['[aria-label="Create first Topic"]'])

    await read('topicsQuality.theme("dark"); topicsQuality.projectHomeActive(); topicsQuality.addRecentTopic()')
    await until('active Project Home', 'document.querySelector(".project-home__lead")?.dataset.homeState === "active"')
    const [active, recent] = await read('topicsQuality.topics')
    const heading = '.project-home__lead h2'
    assert.equal(await read('document.querySelector(".project-home__lead h2").innerText'), active.title)
    const visibleText = await read('document.querySelector("[data-project-home]").innerText')
    assert.equal(visibleText.split(active.title).length - 1, 1, 'The active Topic appears once on Project Home')
    await capture('project-home-active-dark', 'Continue the active Topic and keep the other recent Topic available',
      [heading, `.project-home__lead [aria-label="Continue ${active.title}"]`, `[aria-label="Recent work"] [aria-label="Open ${recent.title}"]`])
    report.assertions.push({ name: 'active-next-step-owner', passed: true })

    await read('topicsQuality.theme("light"); topicsQuality.projectHomeRecovery()')
    win.setContentSize(760, 560)
    await paint()
    await until('recovery Project Home', 'document.querySelector(".project-home__lead h2")?.textContent.includes("Design direction session")')
    const recovery = await capture('project-home-recovery-narrow-light', 'Resume the original session under its Topic',
      [heading, '.project-home__lead p', '.project-home__lead [aria-label="Resume Design direction session"]'])
    assert.ok(recovery.lead.includes(active.title), 'Show which Topic owns the recoverable session')
    report.assertions.push({ name: 'recovery-candidate-owner', passed: true })

    win.setContentSize(1200, 800)
    await read('topicsQuality.theme("dark"); topicsQuality.projectHomeActive()')
    await paint()
    await require('./project-tree.cjs')({ win, report, read, until, capture, paint })
    assert.deepEqual(await read('topicsQuality.facts().controls'), [], 'Navigation never invokes session execution')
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
