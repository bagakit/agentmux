const { app, BrowserWindow } = require('electron')
const assert = require('node:assert/strict'), fs = require('node:fs/promises'), path = require('node:path')
const [html, profile, evidence, mode] = process.argv.slice(2)
app.setPath('userData', profile)
const report = { passed: false, mode, scenarios: [], userRunTouched: false }
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1200, height: 900, show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } })
  try {
    await win.loadFile(html)
    const evaluate = code => win.webContents.executeJavaScript(code)
    const readyUntil = Date.now() + 10000
    while (!await evaluate("Boolean(document.querySelector('.md-table-scroll') && document.querySelector('img')?.naturalWidth > 0)")) {
      assert.ok(Date.now() < readyUntil, 'Production Markdown and local image must mount')
      await new Promise(done => setTimeout(done, 25))
    }
    for (const [name, width, height] of [['normal', 900, 580], ['narrow', 320, 420], ['short', 900, 220]]) {
      await evaluate(`markdownLayoutProbe.resize(${width},${height})`)
      await evaluate('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))')
      // Hidden test windows still need the compositor to publish the completed frame.
      await new Promise(done => setTimeout(done, 70))
      const facts = await evaluate('markdownLayoutProbe.facts()')
      report.scenarios.push({ name, width, height, facts })
      await fs.writeFile(path.join(evidence, `${mode}-${name}.png`), (await win.webContents.capturePage()).toPNG())
      assert.deepEqual(facts.rows, [['Format', 'Reader', 'Source'], ['Markdown', 'Document', 'Editable'], ['CSV', 'Table', 'Editable'], ['PDF', 'Pages', 'Original bytes']], 'The actual three-column GFM table must exist')
      assert.ok(facts.image.naturalWidth > 0, 'A real decoded document image must create content pressure')
      assert.ok(facts.tableScroll.width > 0 && facts.tableScroll.height >= facts.table.height, 'The table scroll container must preserve intrinsic table height')
      assert.ok(facts.tableScroll.bottom <= facts.nextHeading.top, 'The following heading must remain after the visible table')
      assert.ok(facts.code.clientHeight >= facts.code.scrollHeight - 1, 'Code must retain full content height instead of vertical clipping')
      assert.ok(facts.root.scrollHeight > facts.root.clientHeight, 'A bounded reading Region must scroll vertically over the full document')
    }
    report.tools = []
    win.webContents.debugger.attach()
    for (const touch of [false, true]) {
      await win.webContents.debugger.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: touch })
      for (const [width, height, survey] of [[240, 180, true], [320, 480, false], [840, 480, false], [1100, 480, true]]) {
        win.setContentSize(width + 32, height + 32)
        await evaluate(`markdownLayoutProbe.resize(${width},${height}); document.getElementById('reading-region').classList.toggle('file-markdown-comparison__pane', ${survey})`)
        const paint = () => evaluate('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))')
        await paint()
        for (const [label, close] of [['Reading layout', 'Close reading layout'], ['Show document outline', 'Close document outline']]) {
          const click = label => evaluate(`document.querySelector('[aria-label="' + ${JSON.stringify(label)} + '"]').click()`)
          await click(label)
          if (label === 'Reading layout') await evaluate(`document.querySelector('[data-option="serif"]').click()`)
          await paint()
          const facts = await evaluate('markdownLayoutProbe.tools()')
          report.tools.push({ width, survey, touch, label, facts })
          assert.equal(facts.coarse, touch)
          assert.equal(facts.count, 3)
          assert.equal(facts.viewportTop === 0, facts.fits, 'The actual controls occupy the gutter exactly when they fit')
          if (!facts.fits) assert.ok(facts.viewportTop >= facts.controlsBottom, 'A separate row clears the controls')
          if (touch) assert.ok(facts.minTarget >= 44, 'Every coarse trigger has a full touch target')
          assert.ok(Math.abs(facts.bodyGutter - facts.toolGutter) <= 1, 'The controls share the actual serif text gutter')
          assert.ok(facts.panel?.inside && facts.panel.reachable, 'The open panel and its choices stay in the original reader')
          assert.ok(facts.panel.width >= Math.min(width - 32, 240), 'The panel can use available reading space')
          if (mode === 'green' && (width === 320 || width === 1100)) {
            const name = [width, survey ? 'survey' : 'file', touch ? 'touch' : 'pointer', label === 'Reading layout' ? 'layout' : 'contents'].join('-')
            await fs.writeFile(path.join(evidence, name + '.png'), (await win.webContents.capturePage()).toPNG())
          }
          await click(close); await paint()
        }
      }
    }
    win.webContents.debugger.detach()
    report.passed = true
  } catch (error) { report.failure = { name: error.name, message: error.message, stack: error.stack } }
  finally {
    await fs.writeFile(path.join(evidence, `${mode}.render.json`), JSON.stringify(report, null, 2))
    win.destroy(); app.exit(report.passed ? 0 : 1)
  }
})
