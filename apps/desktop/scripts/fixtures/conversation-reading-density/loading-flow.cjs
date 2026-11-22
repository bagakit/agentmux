const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const { join } = require('node:path')
const { contentTracing } = require('electron')

module.exports = async function captureLoadingFlow({ window, read, until, frame, temporary }) {
  const pause = milliseconds => new Promise(done => setTimeout(done, milliseconds))
  const canvas = '.activity-feed__reading-light canvas'
  const drawing = `document.querySelector('${canvas}')?.width > 1`
  const caption = '.activity-feed__reading-caption strong'
  const active = () => read('window.readingDensityPreview.visible(true)')
  await read(() => {
    const original = WebGL2RenderingContext.prototype.drawArrays
    window.flowDraws = []
    WebGL2RenderingContext.prototype.drawArrays = function (...args) {
      if (this.canvas.closest('.activity-feed__reading-light')) window.flowDraws.push(performance.now())
      return original.call(this, ...args)
    }
  })
  await until(`document.querySelector('${caption}')?.textContent === 'Reading conversation…'`)
  const before = 'Reading conversation…'
  await until(drawing)
  assert.ok((await read(`document.querySelector('${canvas}').width * document.querySelector('${canvas}').height`)) <= 800_000)
  await frame('flow-intro-dark.png')
  await until(`document.querySelector('.activity-feed__reading-light').getAnimations()
    .every(animation => animation.playState === 'finished')`)
  const wide = await frame('flow-wide-dark.png')
  await pause(950)
  const next = await frame('flow-wide-dark-later.png')
  const pixelsChanged = wide.filter((value, i) => Math.abs(value - next[i]) >= 4).length / wide.length
  assert.ok(pixelsChanged > .02, 'The same loading surface must visibly move')
  assert.equal(await read(`document.querySelector('${caption}').textContent`), before)

  window.setContentSize(420, 720)
  await until(`document.querySelector('${canvas}').getBoundingClientRect().width <= 420`)
  await frame('flow-narrow-dark.png')
  await read("window.readingDensityPreview.appearance('light')")
  await pause(180)
  await frame('flow-narrow-light.png')
  await read('window.readingDensityPreview.visible(false)')
  await until(`!document.querySelector('${canvas}')`)
  const hiddenDraws = await read('window.flowDraws.length')
  await pause(250)
  assert.equal(await read('window.flowDraws.length'), hiddenDraws, 'A retained hidden conversation must stop drawing')
  await active()
  await until(drawing)

  const debuggerSession = window.webContents.debugger
  debuggerSession.attach('1.3')
  try {
    const reduce = value => debuggerSession.sendCommand('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] })
    const tracing = async name => {
      await contentTracing.startRecording({ included_categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline.frame'] })
      const start = await read('({ observed: performance.now(), draws: window.flowDraws.length })')
      await pause(1000)
      const end = await read('({ observed: performance.now(), draws: window.flowDraws.length })')
      const file = await contentTracing.stopRecording(join(temporary, name + '.json'))
      const events = JSON.parse(await fs.readFile(file, 'utf8')).traceEvents
      const render = name => events.filter(event => event.name === name && event.ph === 'X').length
      return { milliseconds: end.observed - start.observed, draws: end.draws - start.draws,
        layout: render('Layout'), style: render('UpdateLayoutTree'), paint: render('Paint') }
    }
    const animated = await tracing('animated')
    assert.ok(animated.draws >= 10 && animated.draws <= Math.ceil(animated.milliseconds * .03) + 2, JSON.stringify(animated))
    await reduce('reduce')
    await until(`!document.querySelector('${canvas}')`)
    await frame('flow-reduced-light.png')
    const still = await tracing('reduced')
    assert.equal(still.draws, 0)
    assert.ok(animated.layout <= still.layout + 2 && animated.style <= still.style + 2, JSON.stringify({ animated, still }))
    await reduce('no-preference')
    await until(drawing)
    await read('window.readingDensityPreview.finishRead()')
    await until(() => document.querySelector('[data-native-record-id="final-reply"] .log-turn__body'))
    assert.equal(await read(`Boolean(document.querySelector('${canvas}'))`), false)
    return { scene: 'actual ActivityView first read', pixelsChanged, animated, still, hiddenDrawsAfterPark: 0, stoppedAfterRead: true }
  } finally {
    debuggerSession.detach()
  }
}
