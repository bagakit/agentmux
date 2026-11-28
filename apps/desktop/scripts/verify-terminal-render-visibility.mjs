import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)
const viteRequire = createRequire(require.resolve('vite/package.json'))
const { build } = await import(pathToFileURL(viteRequire.resolve('esbuild')))
const packageDirectory = resolve(process.env.AGENTMUX_TERMINAL_RENDER_TEST_PACKAGE ??
  dirname(require.resolve('@xterm/xterm/package.json')))
const scratch = await mkdtemp(join(tmpdir(), 'amux-terminal-render-'))

async function exercise() {
  const resized = await exerciseReturn({ hidden: true, resize: true })
  const wheels = []
  for (const options of [{ seed: 30 }, { seed: 0 }, { seed: 30, continued: 200 }]) {
    const visible = await exerciseReturn({ hidden: false, ...options })
    const hidden = await exerciseReturn({ hidden: true, ...options })
    wheels.push({ ...options, visible, hidden })
  }
  const gestures = []
  for (const gesture of ['trackpad', 'touch', 'track']) {
    const reference = await exerciseReturn({ gesture, hidden: false, synchronized: false })
    const visible = await exerciseReturn({ gesture, hidden: false })
    const hidden = await exerciseReturn({ gesture, hidden: true })
    gestures.push({ gesture, reference, visible, hidden })
  }
  const samples = []
  for (const options of [{ lines: 1 }, { lines: 1000 }, { lines: 10000 },
    { lines: 1000, reading: true }, { lines: 12, reading: true, trim: true }]) {
    for (const hidden of [false, true]) samples.push(await exerciseScrollbar({ ...options, hidden }))
  }
  const frame = () => new Promise(done => requestAnimationFrame(done))
  const settle = async () => { await frame(); await frame() }
  const terminal = new Terminal({ cols: 40, rows: 5, renderRowsEnabled: false })
  const replies = []
  let renders = 0
  let parsed = 0
  terminal.onRender(() => renders++)
  terminal.onWriteParsed(() => parsed++)
  terminal.onData(data => replies.push(data))
  terminal.open(document.body)
  const write = bytes => new Promise(done => terminal.write(bytes, done))
  const rows = () => terminal.element.querySelector('.xterm-rows').textContent

  try {
    for (let sequence = 0; sequence < 8; sequence++) {
      await write('batch\r\n')
      await settle()
    }
    await write('latest')
    // Split a cursor-position query over two writes.
    await write(Uint8Array.from([27, 91, 54]))
    await write(Uint8Array.of(110, 27, 91))
    await write(Uint8Array.of(99))
    await settle()
    const hidden = { renders, parsed, buffered: terminal.buffer.active.getLine(terminal.buffer.active.baseY + 4).translateToString(true) }

    terminal.options.renderRowsEnabled = true
    await settle()
    const revealed = { renders, rows: rows() }

    // Hide after scheduling a frame, then parse new output while the host stays measurable.
    terminal.refresh(0, terminal.rows - 1)
    terminal.options.renderRowsEnabled = false
    await write(' output')
    await settle()
    const hiddenAgain = { renders: renders - revealed.renders, rows: rows() }

    terminal.options.renderRowsEnabled = true
    await settle()
    const finalRows = rows()

    // A resize queued by the visible viewport must not run against the hidden buffer.
    const slider = terminal.element.querySelector('.xterm-vertical .xterm-slider')
    const geometry = () => [slider.offsetTop, slider.offsetHeight]
    terminal.resize(40, 6)
    terminal.options.renderRowsEnabled = false
    const queued = geometry()
    await settle()
    const afterQueue = geometry()

    // The backing buffer and explicit navigation advance inside synchronized output.
    // Revealing must still wait for the end marker to update both the rows and the slider.
    await write('\x1b[?2026h' + '\r\nsync'.repeat(16))
    terminal.options.renderRowsEnabled = true
    terminal.scrollToLine(0)
    terminal.scrollToBottom()
    const pending = { top: terminal.buffer.active.viewportY, slider: geometry(), rows: rows() }
    await write('\x1b[?2026l')
    await settle()
    const released = { base: terminal.buffer.active.baseY, slider: geometry(), rows: rows() }
    terminal.scrollLines(-1)
    const previous = terminal.buffer.active.viewportY
    terminal.options.scrollbar = { showScrollbar: true, width: 28 }
    await settle()
    const widths = [slider.parentElement.offsetWidth, slider.offsetWidth]
    return { resized, wheels, gestures, samples, hidden, revealed, hiddenAgain, finalRows, replies, queued, afterQueue, pending, released, previous, widths }
  } finally {
    terminal.dispose()
  }
}

async function exerciseReturn({ hidden, seed = 30, resize = false, gesture = 'wheel', synchronized = !resize, continued = 0 }) {
  const host = document.body.appendChild(document.createElement('div'))
  const terminal = new Terminal({ cols: 40, rows: 10, scrollback: 5000 })
  terminal.open(host)
  const settle = async () => {
    for (let i = 0; i < 4; i++) await new Promise(done => requestAnimationFrame(done))
  }
  const write = bytes => new Promise(done => terminal.write(bytes, done))
  const top = () => terminal.buffer.active.viewportY
  try {
    if (seed) await write('seed\r\n'.repeat(seed))
    await settle()
    terminal.options.renderRowsEnabled = !hidden
    if (resize) {
      host.style.display = 'none'
      await settle()
    }
    await write('data\r\n'.repeat(500) + (synchronized ? '\x1b[?2026hnow' : 'now'))
    if (resize) terminal.resize(40, 4)
    const base = terminal.buffer.active.baseY
    const before = top()
    host.style.display = ''
    terminal.options.renderRowsEnabled = true
    const revealed = top()
    if (gesture !== 'wheel') terminal.scrollToBottom()
    else if (!resize) terminal.scrollToLine(base)
    await settle()
    const settled = top()
    if (continued) await write('continued\r\n'.repeat(continued))
    const origin = top()
    const slider = host.querySelector('.xterm-vertical .xterm-slider')
    const frozen = slider.style.cssText
    const screen = host.querySelector('.xterm-screen')
    let consumed = 0
    const init = { bubbles: true, cancelable: true }
    if (gesture === 'touch') {
      const touch = new Event('-xterm-gesturechange', init)
      touch.translationY = 90
      screen.dispatchEvent(touch)
    } else if (gesture === 'track') {
      const track = slider.parentElement
      const rect = track.getBoundingClientRect()
      track.dispatchEvent(new PointerEvent('pointerdown', { ...init, button: 0, buttons: 1,
        clientX: rect.left + 3, clientY: rect.top + rect.height / 2, pointerId: 1 }))
      document.dispatchEvent(new PointerEvent('pointerup', { ...init, button: 0, buttons: 0, pointerId: 1 }))
    } else {
      const small = gesture === 'trackpad'
      for (let i = 0; i < (small ? 50 : 1); i++) {
        const wheel = new WheelEvent('wheel', { ...init, deltaY: small ? -2 : -100 })
        screen.dispatchEvent(wheel)
        if (wheel.defaultPrevented) consumed++
      }
    }
    const moved = top()
    const sliderHeld = slider.style.cssText === frozen
    if (synchronized) await write('\x1b[?2026l')
    await settle()
    return { base, before, revealed, settled, origin, consumed, moved, after: top(), sliderHeld }
  } finally {
    terminal.dispose()
    host.remove()
  }
}

async function exerciseScrollbar({ lines, hidden, reading = false, trim = false }) {
  const settle = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
  const terminal = new Terminal({ cols: 40, rows: 10, scrollback: trim ? 16 : 20_000 })
  terminal.open(document.body)
  const write = data => new Promise(done => terminal.write(data, done))
  const slider = terminal.element.querySelector('.xterm-vertical .xterm-slider')
  const geometry = () => [slider.offsetTop, slider.offsetHeight]
  const top = () => terminal.buffer.active.viewportY
  const read = () => ({
    top: top(), base: terminal.buffer.active.baseY, selection: terminal.getSelection(),
    range: terminal.getSelectionPosition(), slider: geometry(),
    first: terminal.element.querySelector('.xterm-rows').firstElementChild.textContent.trim()
  })
  let styles = 0
  const observer = new MutationObserver(events => { styles += events.length })
  try {
    await write(Array.from({ length: 15 }, (_, i) => 'seed-' + i + '\r\n').join(''))
    if (reading) {
      terminal.scrollToLine(3)
      terminal.select(0, 3, 6)
    }
    await settle()
    const before = read()
    terminal.options.renderRowsEnabled = !hidden
    // Measure only this terminal's slider. Its fade and unrelated timers are independent.
    observer.observe(slider, { attributes: true, attributeFilter: ['style'] })
    await write('load\r\n'.repeat(lines) + 'last')
    await settle()
    observer.disconnect()
    const buffered = { base: terminal.buffer.active.baseY, top: top(), selection: terminal.getSelection() }
    terminal.options.renderRowsEnabled = true
    const firstSlider = geometry()
    await settle()
    const returned = read()
    terminal.scrollLines(-1)
    const previous = top()
    terminal.scrollToBottom()
    const tail = top()

    // Explicit navigation must work before the stale hidden scrollbar has been reconciled.
    terminal.options.renderRowsEnabled = false
    await write('\r\nmore\r\ntext')
    const base = terminal.buffer.active.baseY
    terminal.scrollLines(-1)
    const relative = top()
    terminal.scrollToLine(base - 2)
    const absolute = top()
    terminal.scrollToTop()
    const start = top()
    terminal.scrollToBottom()
    const bottom = top()
    return { lines, hidden, reading, trim, styles, before, buffered, firstSlider, returned, previous, tail,
      navigation: { base, relative, absolute, start, bottom } }
  } finally {
    observer.disconnect()
    terminal.dispose()
  }
}

function checkScrollbars(samples) {
  assert.equal(samples.length, 10)
  for (let i = 0; i < samples.length; i += 2) {
    const [visible, hidden] = samples.slice(i, i + 2)
    assert.equal(visible.hidden, false)
    assert.equal(hidden.hidden, true)
    assert.ok(visible.styles > 0, 'visible output must update the scrollbar')
    assert.equal(hidden.styles, 0, 'hidden output must leave the scrollbar alone')
    assert.deepEqual(hidden.buffered, visible.buffered)
    assert.deepEqual(hidden.returned, visible.returned)
    assert.deepEqual(hidden.firstSlider, visible.returned.slider, 'synchronize before the first gesture')
    const { before, returned, lines, reading, trim, previous, tail, navigation } = hidden
    assert.equal(returned.base, trim ? 16 : before.base + lines)
    assert.equal(returned.top, reading ? (trim ? 1 : 3) : returned.base)
    assert.equal(previous, returned.top - 1)
    assert.equal(tail, returned.base)
    if (reading) {
      assert.equal(returned.first, 'seed-3')
      assert.equal(returned.selection, 'seed-3')
      assert.equal(returned.range.start.y, returned.top)
    }
    const { base } = navigation
    assert.deepEqual(navigation, { base, relative: base - 1, absolute: base - 2, start: 0, bottom: base })
  }
}

try {
  await writeFile(join(scratch, 'main.cjs'), `
    const { app, BrowserWindow } = require('electron')
    app.setPath('userData', require('node:path').join(__dirname, 'profile'))
    app.disableHardwareAcceleration()
    app.dock?.hide()
    app.whenReady().then(async () => {
      const window = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } })
      await window.loadFile('fixture.html')
      const result = await window.webContents.executeJavaScript('window.exercise()')
      process.stdout.write(JSON.stringify(result))
      app.exit(0)
    }).catch(error => { console.error(error); app.exit(1) })
  `)
  await writeFile(join(scratch, 'fixture.html'), '<!doctype html><link rel="stylesheet" href="bundle.css"><script defer src="bundle.js"></script>')
  for (const entry of ['xterm.mjs', 'xterm.js']) {
    const contents = [
      'import { Terminal } from ' + JSON.stringify(join(packageDirectory, 'lib', entry)),
      'import ' + JSON.stringify(join(packageDirectory, 'css', 'xterm.css')),
      exerciseReturn.toString(), exerciseScrollbar.toString(),
      'window.exercise = ' + exercise.toString()
    ].join('\n')
    await build({
      stdin: { contents, resolveDir: packageDirectory },
      outfile: join(scratch, 'bundle.js'), platform: 'browser', bundle: true, logLevel: 'silent'
    })
    const env = Object.fromEntries(Object.entries(process.env)
      .filter(([key]) => ['PATH', 'HOME', 'TMPDIR', 'USER', 'LOGNAME', 'LANG', 'DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR'].includes(key)))
    const result = JSON.parse(execFileSync(require('electron'), [join(scratch, 'main.cjs')], {
      // Includes Electron startup and teardown plus all independent frame sequences.
      cwd: scratch, env, encoding: 'utf8', timeout: 45_000
    }))
    console.log(JSON.stringify({ entry, ...result }))
    checkScrollbars(result.samples)
    assert.equal(result.resized.base, 527)
    assert.equal(result.wheels.length, 3)
    for (const { continued = 0, visible, hidden } of result.wheels) {
      assert.deepEqual(hidden, visible, 'the first wheel must scroll from the current buffer during synchronized output')
      assert.ok(visible.sliderHeld, 'wheel navigation must wait for the synchronized frame to paint the slider')
      assert.equal(visible.origin, visible.base + continued)
      assert.equal(result.resized.base - result.resized.moved, visible.origin - visible.moved,
        'a queued canvas resize or continued output must not change the first wheel distance')
    }
    assert.equal(result.gestures.length, 3)
    for (const { gesture, reference, visible, hidden } of result.gestures) {
      assert.ok(reference.moved > 0 && reference.moved < reference.base, gesture)
      if (gesture === 'trackpad') assert.equal(reference.consumed, 50)
      for (const sample of [visible, hidden]) {
        assert.deepEqual(sample, { ...reference, sliderHeld: true }, 'preserve ' + gesture + ' during synchronized output')
      }
    }
    for (const sample of [result.resized, ...result.wheels.map(pair => pair.visible)]) {
      const { base, before, revealed, settled, origin, consumed, moved, after } = sample
      assert.deepEqual([before, revealed, settled], [base, base, base], 'reveal must preserve the live tail')
      assert.ok(consumed && moved < origin && moved > 0)
      assert.equal(after, moved)
    }
    assert.equal(result.hidden.buffered, 'latest')
    assert.deepEqual(result.replies, ['\x1b[5;7R', '\x1b[?1;2c'])
    assert.ok(result.hidden.parsed > 0)
    assert.equal(result.hidden.renders, 0, 'hidden writes must not render rows')
    assert.ok(result.revealed.renders > 0)
    assert.match(result.revealed.rows, /latest/)
    assert.equal(result.hiddenAgain.renders, 0, 'hiding must suppress a frame already queued')
    assert.equal(result.hiddenAgain.rows, result.revealed.rows)
    assert.match(result.finalRows, /latest output/)
    assert.deepEqual(result.afterQueue, result.queued)
    assert.deepEqual(result.pending.slider, result.queued)
    assert.equal(result.pending.top, result.released.base)
    assert.doesNotMatch(result.pending.rows, /sync/)
    assert.match(result.released.rows, /sync/)
    assert.notDeepEqual(result.released.slider, result.queued)
    assert.equal(result.previous, result.released.base - 1)
    assert.deepEqual(result.widths, [28, 28], 'a scrollbar width change must update both track and slider')
  }
} finally {
  await rm(scratch, { recursive: true, force: true })
}
