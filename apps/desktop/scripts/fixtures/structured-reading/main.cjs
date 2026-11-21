const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { app, BrowserWindow } = require('electron')

const [url, profile, evidence] = process.argv.slice(2)
app.setPath('userData', profile)
const output = { passed: false, frames: [], operations: [] }
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))

app.whenReady().then(async () => {
  let window
  try {
    window = new BrowserWindow({ show: false, width: 1180, height: 720, webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, offscreen: true,
    } })
    await window.loadURL(url)
    window.webContents.debugger.attach('1.3')
    await window.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true })
    const read = code => window.webContents.executeJavaScript(code)
    const until = async condition => {
      for (let attempt = 0; attempt < 180; attempt++) {
        if (await read(`Boolean(${condition})`)) return
        await delay(30)
      }
      throw new Error('Actual FileSurface condition unavailable: ' + condition)
    }
    const scope = '[data-reading-preview]'
    const page = `document.querySelector(${JSON.stringify(scope + ' [aria-label="Record pages"] output')})?.textContent`
    const press = async (selector, label) => {
      const target = await read(`(() => {
        const element = document.querySelector(${JSON.stringify(scope + ' ' + selector)});
        if (!element) return null;
        element.scrollIntoView({block:'nearest'}); const rect = element.getBoundingClientRect();
        return {x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, width: rect.width, height: rect.height};
      })()`)
      assert.ok(target?.width && target.height, label)
      for (const type of ['mousePressed', 'mouseReleased'])
        await window.webContents.debugger.sendCommand('Input.dispatchMouseEvent', { type, x: target.x, y: target.y, button: 'left', clickCount: 1 })
      output.operations.push({ action: 'click', label, target })
    }
    const named = async label => {
      const selector = await read(`(() => {
        const element = [...document.querySelectorAll(${JSON.stringify(scope + ' button')})].find(button =>
          button.getClientRects().length && (button.getAttribute('aria-label') === ${JSON.stringify(label)} || button.textContent === ${JSON.stringify(label)}));
        if (!element) return null;
        element.dataset.readingCaptureTarget = 'original'; return '[data-reading-capture-target="original"]';
      })()`)
      assert.ok(selector, label)
      await press(selector, label)
      await read('delete document.querySelector("[data-reading-capture-target=original]")?.dataset.readingCaptureTarget')
    }
    const snapshot = async name => {
      await read('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
      await fs.writeFile(path.join(evidence, name + '.png'), (await window.webContents.capturePage()).toPNG())
      output.frames.push(name + '.png')
    }
    const branch = '.structured-preview__record:last-child .json-children > .json-entry > summary'
    const lastRecord = '.structured-preview__record:last-child'
    const branchOpen = `document.querySelector(${JSON.stringify(scope + ' ' + branch)})?.parentElement.open`
    await until('window.structuredReading && document.querySelector("[data-reading-preview] .monaco-editor")')
    await named('Preview')
    await until(`${page} === '1 / 2'`)
    await named('Next record page')
    await until(`${page} === '2 / 2'`)
    await press(branch, 'Expand the original branch on line 60')
    await until(`${branchOpen} && document.querySelector("[data-reading-preview]").innerText.includes("Before parsing")`)
    await named('Table')
    await until('document.querySelector("[data-reading-preview] table")')
    assert.equal(await read(page), '2 / 2')
    await snapshot('table-page-2')
    await read('window.structuredReading.edit()')
    await until('window.structuredReading.ready() && document.querySelector("[data-reading-preview]").innerText.includes("Reading structured data")')
    assert.equal(await read('Boolean(document.querySelector("[data-reading-preview] table"))'), false)
    await snapshot('reading-same-draft')
    await read('window.structuredReading.release()')
    await until(`${page} === '2 / 2' && document.querySelector("[data-reading-preview] table")`)
    await named('Tree')
    await until(`${branchOpen} && document.querySelector("[data-reading-preview]").innerText.includes("Confirmed after parsing")`)
    assert.equal(await read(page), '2 / 2')
    await read(`document.querySelector(${JSON.stringify(scope + ' ' + lastRecord)}).scrollIntoView({block:'end'})`)
    await snapshot('tree-page-2-expanded')
    window.setContentSize(900, 630)
    await until('innerWidth === 900')
    assert.equal(await read('window.structuredReading.theme("dark").applied'), true)
    await read(`document.querySelector(${JSON.stringify(scope + ' ' + lastRecord)}).scrollIntoView({block:'end'})`)
    await snapshot('tree-page-2-narrow')
    output.facts = await read('window.structuredReading.facts()')
    assert.equal(output.facts.writes, 0)
    assert.ok(output.facts.originalRegions && output.facts.originalRevision && output.facts.dirty && output.facts.draftMatches)
    output.passed = true
  } catch (error) {
    output.error = { message: error.message, stack: error.stack }
    if (window) await fs.writeFile(path.join(evidence, 'failed.png'), (await window.webContents.capturePage()).toPNG())
  } finally {
    await fs.writeFile(path.join(evidence, 'renderer.json'), JSON.stringify(output, null, 2) + '\n')
    app.exit(output.passed ? 0 : 1)
  }
})
