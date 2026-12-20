const { app, BrowserWindow, contentTracing } = require('electron')
const assert = require('node:assert/strict')
const { join } = require('node:path')
const { readFile } = require('node:fs/promises')
const temporary = process.argv[2]
for (const key of ['logs', 'userData', 'sessionData', 'crashDumps']) app.setPath(key, temporary)
app.setActivationPolicy?.('prohibited')

app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false, useContentSize: true, width: 1000, height: 800,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } })
  const read = fn => window.webContents.executeJavaScript(`(${fn.toString()})()`)
  const settle = () => read(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  async function measure(name) {
    await window.loadFile(join(temporary, name + '.html'))
    await settle()
    const result = []
    await contentTracing.startRecording({ included_categories: [
      'devtools.timeline', 'blink', 'disabled-by-default-devtools.timeline.invalidationTracking'
    ] })
    for (const [width, height] of [[1000, 721], [1000, 720], [1000, 716], [960, 716], [900, 716], [900, 723], [1000, 800]]) {
      window.setContentSize(width, height)
      await settle()
      const state = await read(() => {
        const probe = document.querySelector('.probe')
        const style = getComputedStyle(probe)
        return {
          size: [innerWidth, innerHeight], width: style.width, height: style.height, color: style.color,
          padding: style.padding, margin: style.marginLeft, image: style.backgroundImage, animation: style.animationName,
          content: getComputedStyle(probe, '::before').content, inherited: getComputedStyle(probe.firstElementChild).padding,
          columns: getComputedStyle(document.querySelector('.host-edit-grid')).gridTemplateColumns.split(' ').length
        }
      })
      assert.deepEqual(state.size, [width, height])
      if (width === 900 && height === 716) {
        const size = await read(async () => {
          const image = new Image()
          image.src = getComputedStyle(document.querySelector('.probe')).backgroundImage.slice(5, -2)
          await image.decode()
          return image.naturalWidth
        })
        assert.equal(size, 2)
      }
      result.push(state)
    }
    const file = await contentTracing.stopRecording(join(temporary, name + '.json'))
    const { traceEvents } = JSON.parse(await readFile(file, 'utf8'))
    const pid = window.webContents.getOSProcessId()
    const resolutions = traceEvents.filter(e => e.pid === pid && e.name === 'StyleResolver::ResolveStyle').length
    console.log(name, { resolutions })
    return { resolutions, result }
  }
  const before = await measure('control')
  const after = await measure('desktop')
  assert.equal(before.result[3].width, '83px')
  assert.equal(before.result[4].width, '47px')
  assert.equal(before.result[4].height, '41px')
  assert.equal(before.result[3].columns, 4)
  assert.equal(before.result[4].columns, 2)
  assert.match(before.result[4].image, /witness-.*\.svg/u)
  assert.deepEqual(after.result, before.result)
  assert.ok(before.resolutions > 2048, 'Control must reproduce whole-document invalidation')
  assert.ok(after.resolutions > 0 && after.resolutions < 128, 'Only relevant elements should resolve')
}).then(() => app.exit(0), error => { console.error(error); app.exit(1) })
