const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { app, BrowserWindow } = require('electron')

const [url, temporary, evidence, motion] = process.argv.slice(2)
app.setPath('userData', path.join(temporary, 'user-data'))
app.setPath('sessionData', path.join(temporary, 'session-data'))
if (motion === 'reduce') app.commandLine.appendSwitch('force-prefers-reduced-motion')
app.whenReady().then(async () => {
  const window = new BrowserWindow({ width: 980, height: 800, show: false, useContentSize: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } })
  const errors = []
  window.webContents.on('console-message', event => {
    if (event.level === 'error') errors.push(event.message)
  })
  window.webContents.on('did-fail-load', (_event, _code, description, failingUrl) => errors.push(`${description}: ${failingUrl}`))
  const read = code => window.webContents.executeJavaScript(typeof code === 'function' ? `(${code})()` : code)
  const settle = () => read(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  const until = async predicate => {
    const deadline = Date.now() + 15000
    while (!await read(predicate)) {
      assert.ok(Date.now() < deadline, 'Expected UI state: ' + predicate)
      await new Promise(done => setTimeout(done, 25))
    }
    await settle()
  }
  const open = selector => read(`document.querySelector(${JSON.stringify(selector)}).click()`)
  const frames = []
  const frame = async name => {
    await settle()
    await fs.writeFile(path.join(evidence, name), (await window.webContents.capturePage()).toPNG())
    frames.push(name)
  }
  try {
    await window.loadURL(url)
    await until(() => Boolean(document.querySelector('[data-native-record-id="reply-two"] .log-turn__text p')))
    await read(() => document.fonts.ready)
    await read(() => {
      for (const id of ['hidden-record', 'rich-record']) {
        const record = document.querySelector(`[data-native-record-id="${id}"]`)
        if (record) record.hidden = true
      }
    })
    const before = await read(() => window.contextPreview.reads.length)
    assert.ok(before > 0)
    assert.equal(await read(() => matchMedia('(prefers-reduced-motion: reduce)').matches), motion === 'reduce')
    if (motion === 'reduce') {
      window.setContentSize(390, 700)
      await read(() => window.contextPreview.theme('light'))
    }
    await open('[data-native-record-id="short-answer"] details.md-details > summary')
    await until(() => Boolean(document.querySelector('[data-native-record-id="short-answer"] details.md-details[open]')))
    await open('.composer__context')
    await until(() => Boolean(document.querySelector('.context-loaded-prose__toggle')))
    assert.equal(await read(() => document.querySelectorAll('.context-loaded-prose__row').length), 0)
    if (motion !== 'reduce') await frame('wide-token-details.png')
    await open('.context-loaded-prose__toggle')
    const animation = await read(() => {
      const results = document.querySelector('.context-loaded-prose__results')
      const enter = results?.getAnimations()[0]
      if (!enter) return null
      enter.pause()
      const duration = Number(enter.effect.getComputedTiming().duration)
      enter.currentTime = duration / 4
      return { duration, opacity: Number(getComputedStyle(results).opacity), transform: getComputedStyle(results).transform }
    })
    if (motion === 'reduce') assert.equal(animation, null)
    else {
      assert.ok(animation && animation.duration > 0 && animation.opacity > 0 && animation.opacity < 1)
      await frame('wide-loaded-transition.png')
      await read(() => document.querySelector('.context-loaded-prose__results').getAnimations()[0].finish())
    }
    await until(() => document.querySelectorAll('.context-loaded-prose__row').length === 3)
    assert.match(await read(() => document.querySelector('.context-loaded-prose__row').textContent), /Ready for review\. Both archived labels/)
    assert.equal(await read(() => {
      const card = document.querySelector('.composer__context-card').getBoundingClientRect()
      return card.left >= 0 && card.right <= innerWidth + 1 && card.top >= 0 && card.bottom <= innerHeight + 1
    }), true, 'Context detail fits the visible window')
    await frame(motion === 'reduce' ? 'narrow-reduced-light.png' : 'wide-loaded-dark.png')
    if (motion !== 'reduce') {
      window.setContentSize(400, 680)
      await settle()
      await frame('narrow-loaded-dark.png')
    }
    await open('.context-loaded-prose__row')
    await until(() => Boolean(document.activeElement.closest('[data-native-record-id="short-answer"]')))
    await frame(motion === 'reduce' ? 'narrow-reduced-located.png' : 'narrow-located.png')
    assert.equal(await read(() => window.contextPreview.reads.length), before)
    assert.deepEqual(await read(() => window.contextPreview.controls), [])
    assert.equal(await read(() => window.contextPreview.draft()), 'Please include the verification output in the handoff.')
    let rich
    if (motion === 'normal') {
      await read(() => {
        const record = document.querySelector('[data-native-record-id="rich-record"]')
        if (!record) throw Error('The rich original record is missing')
        record.hidden = false
        record.querySelector('[data-conversation-body-presented="false"] button')?.click()
      })
      await until(() => Boolean(document.querySelector('[data-native-record-id="rich-record"] pre code')))
      await open('.composer__context')
      await until(() => Boolean(document.querySelector('.context-loaded-prose__toggle')))
      rich = await read(() => {
        const record = document.querySelector('[data-native-record-id="rich-record"]')
        const control = document.querySelector('.context-loaded-prose__toggle')
        const started = performance.now()
        control.click()
        const synchronousMs = performance.now() - started
        return new Promise(resolve => requestAnimationFrame(() => resolve({
          innerMarkup: record.querySelectorAll('strong, em').length,
          codeLength: record.querySelector('pre code').textContent.length,
          synchronousMs,
          firstFrameMs: performance.now() - started,
          firstResult: document.querySelector('.context-loaded-prose__row')?.textContent
        })))
      })
      assert.ok(rich.innerMarkup >= 700 && rich.codeLength > 20000, JSON.stringify(rich))
      assert.match(rich.firstResult, /Implementation appendix with representative validation code/)
      assert.equal(await read(() => window.contextPreview.reads.length), before)
      await open('.context-loaded-prose__toggle')
      assert.equal(await read(() => document.querySelectorAll('.context-loaded-prose__row').length), 0)
    }
    await fs.writeFile(path.join(evidence, motion + '.json'), JSON.stringify({ passed: true, frames, before, motion, animation, rich }) + '\n')
  } catch (error) {
    const details = await read(() => document.getElementById('root')?.innerText).catch(() => '')
    await fs.writeFile(path.join(evidence, motion + '-error.txt'), String(error.stack) + '\n' + errors.join('\n') + '\n' + details)
    throw error
  } finally { window.destroy() }
}).then(() => app.exit(0), error => { console.error(error); app.exit(1) })
