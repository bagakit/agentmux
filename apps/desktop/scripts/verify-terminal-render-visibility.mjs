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
  const palettes = await exercisePalettes()
  const synchronizedTheme = await exerciseTheme('synchronized')
  const reentrantTheme = await exerciseTheme('reentrant')
  const focusFrames = await exerciseFocusFrames()
  const wideLink = await exerciseWideLink()
  const links = [await exerciseLink('resize'), await exerciseLink('mouseleave')]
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
    return { palettes, synchronizedTheme, reentrantTheme, focusFrames, wideLink, links, resized, wheels, gestures, samples, hidden, revealed, hiddenAgain, finalRows, replies, queued, afterQueue, pending, released, previous, widths }
  } finally {
    terminal.dispose()
  }
}

async function exerciseTheme(mode) {
  const terminal = new Terminal({ cols: 20, rows: 3, renderRowsEnabled: false, theme: { foreground: '#ffffff', background: '#000000' } })
  const light = { foreground: '#000000', background: '#ffffff' }
  const write = bytes => new Promise(done => terminal.write(bytes, done))
  const settle = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
  terminal.open(document.body)
  const rows = terminal.element.querySelector('.xterm-rows')
  const viewport = terminal.element.querySelector('.xterm-scrollable-element')
  const frame = () => ({
    text: rows.firstElementChild.textContent.trim(),
    foreground: getComputedStyle(rows.querySelector('span')).color,
    background: getComputedStyle(viewport).backgroundColor,
    outer: getComputedStyle(terminal.element).backgroundColor
  })
  try {
    await write('before')
    const paints = []
    if (mode === 'reentrant') {
      // This subscriber is the only producer of the second frame. Extra writes
      // or a manual refresh would conceal a lost viewport change.
      const frames = []
      await new Promise(done => {
        terminal.onRender(() => {
          paints.push(frame())
          if (paints.length === 1) {
            terminal.options.theme = light
            frames.push(frame())
            done()
          }
        })
        terminal.options.renderRowsEnabled = true
      })
      for (let i = 0; i < 4; i++) {
        await new Promise(done => requestAnimationFrame(done))
        frames.push(frame())
      }
      return { paints, frames }
    }
    terminal.options.renderRowsEnabled = true
    await settle()
    const before = frame()
    terminal.onRender(() => paints.push(frame()))
    terminal.options.renderRowsEnabled = false
    terminal.options.theme = light
    await write('\x1b[?2026h\rafter ')
    terminal.options.renderRowsEnabled = true
    const immediate = frame()
    await settle()
    const held = frame()
    const pendingPaints = paints.length
    await write('\x1b[?2026l')
    await settle()
    return { before, immediate, held, pendingPaints, first: paints[0], settled: frame() }
  } finally {
    terminal.dispose()
  }
}

// Count stylesheet writes and attached CSS rules, including work that bypasses onRender.
// Keep the same reader and change its palette through both the host and the PTY.
async function exercisePalettes() {
  const host = document.body.appendChild(document.createElement('div'))
  const terminals = []
  const settle = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
  const write = (terminal, bytes) => new Promise(done => terminal.write(bytes, done))
  const rules = () => [...host.querySelectorAll('style')].reduce((sum, node) => sum + node.sheet.cssRules.length, 0)
  let writes = 0, codeUnits = 0
  const observe = records => {
    for (const record of records) {
      if (record.target.nodeName !== 'STYLE') continue
      for (const node of record.addedNodes) {
        writes++
        codeUnits += node.textContent.length
      }
    }
  }
  const observer = new MutationObserver(observe)
  observer.observe(host, { subtree: true, childList: true })
  const cost = () => {
    observe(observer.takeRecords())
    const result = { writes, codeUnits, rules: rules() }
    writes = codeUnits = 0
    return result
  }
  try {
    for (let i = 0; i < 29; i++) {
      const terminal = new Terminal({ cols: 20, rows: 3, renderRowsEnabled: false })
      terminals.push(terminal)
      terminal.open(host)
    }
    const opened = cost()
    const batch = bytes => Promise.all(terminals.map(t => write(t, bytes)))
    await batch('text')
    const plain = cost()
    const current = terminals[0]
    const replies = []
    current.onData(data => replies.push(data))
    await batch('\x1b[20h\n\x1b[20l\x1b[6n')
    const modes = cost()
    await batch('\x1b]4;1;#ff785a\x07\x1b[31mfirst')
    const palette = cost()
    const frames = []
    current.onRender(() => {
      const spans = current.element.querySelectorAll('.xterm-rows span')
      const cell = [...spans].find(span => /first|next/.test(span.textContent))
      if (cell) frames.push({ text: cell.textContent.trim(), color: getComputedStyle(cell).color, size: getComputedStyle(cell).fontSize })
    })
    current.options.renderRowsEnabled = true
    await settle()
    const revealed = cost()
    const first = frames[0]
    frames.length = 0
    current.options.renderRowsEnabled = false
    current.options.theme = { red: '#ff0000', scrollbarSliderBackground: '#123456' }
    current.options.fontSize = 18
    await write(current, '\x1b]4;1;#55cc99\x07\x1b]4;1;?\x07\rnext \x1b[6n')
    await settle()
    const hidden = { ...cost(), frames: frames.length }
    current.options.renderRowsEnabled = true
    await settle()
    const returned = cost()
    const next = frames[0]
    // A different terminal must never recolor the original viewport's scrollbar.
    const peer = terminals[1]
    peer.options.theme = { scrollbarSliderBackground: '#446688' }
    peer.options.renderRowsEnabled = true
    await settle()
    const sliders = [current, peer].map(t => getComputedStyle(t.element.querySelector('.xterm-vertical .xterm-slider')).backgroundColor)
    const display = getComputedStyle(current.element.querySelector('.xterm-rows span')).display
    for (const terminal of terminals) terminal.dispose()
    return { count: terminals.length, opened, plain, modes, palette, revealed, first, hidden, returned, next, replies, sliders, display, remaining: rules() }
  } finally {
    observer.disconnect()
    host.remove()
  }
}

function checkPalettes(sample) {
  assert.equal(sample.count, 29)
  for (const phase of ['opened', 'plain', 'modes', 'palette']) {
    assert.deepEqual(sample[phase], { writes: 0, codeUnits: 0, rules: 0 }, phase + ' must not build hidden stylesheets')
  }
  assert.ok(sample.revealed.rules > 0 && sample.revealed.codeUnits > 0)
  assert.equal(sample.revealed.writes, 1, 'only the visible terminal needs a palette')
  assert.deepEqual(sample.first, { text: 'first', color: 'rgb(255, 120, 90)', size: '15px' })
  assert.deepEqual(sample.hidden, { writes: 0, codeUnits: 0, rules: sample.revealed.rules, frames: 0 })
  assert.equal(sample.returned.writes, 1, 'coalesce changes before the first visible frame')
  assert.equal(sample.returned.rules, sample.revealed.rules)
  assert.deepEqual(sample.next, { text: 'next', color: 'rgb(85, 204, 153)', size: '18px' })
  assert.deepEqual(sample.replies, ['\x1b[2;1R', '\x1b]4;1;rgb:5555/cccc/9999\x1b\\', '\x1b[2;6R'])
  assert.deepEqual(sample.sliders, ['rgb(18, 52, 86)', 'rgb(68, 102, 136)'])
  assert.equal(sample.display, 'inline-block')
  assert.equal(sample.remaining, 0)
}

async function exerciseWideLink() {
  const terminal = new Terminal({ cols: 40, rows: 10 })
  terminal.open(document.body)
  const screen = terminal.element.querySelector('.xterm-screen')
  const rows = screen.querySelector('.xterm-rows')
  const settle = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
  const read = () => {
    const spans = Array.from(rows.querySelectorAll('span'))
    return {
      top: terminal.buffer.active.viewportY, selection: terminal.getSelection(),
      underlined: spans.filter(node => node.style.textDecoration.includes('underline')).map(node => node.textContent).join(''),
      color: getComputedStyle(spans.find(node => node.textContent.includes('Y'))).color
    }
  }
  const changed = new Set()
  const observer = new MutationObserver(events => {
    for (const event of events) changed.add(Array.from(rows.children).indexOf(event.target))
  })
  try {
    terminal.registerLinkProvider({
      provideLinks(line, callback) {
        callback(line <= 2 ? [{ text: '界xYZ', activate() {},
          range: { start: { x: 2, y: 1 }, end: { x: 2, y: 2 } } }] : undefined)
      }
    })
    await new Promise(done => terminal.write('\x1b[38;2;255;120;90mp界x\r\nYZ!\x1b[0m\r\n' + 'other\r\n'.repeat(12), done))
    terminal.scrollToTop()
    terminal.select(1, 0, 2)
    await settle()
    const before = read()
    observer.observe(rows, { childList: true, subtree: true })
    const rect = screen.getBoundingClientRect()
    screen.dispatchEvent(new MouseEvent('mousemove', {
      bubbles: true, clientX: rect.left + rect.width / terminal.cols * 1.5, clientY: rect.top + 4
    }))
    await settle()
    observer.disconnect()
    const hovered = read()
    terminal.scrollLines(1)
    await settle()
    const clipped = read()
    screen.dispatchEvent(new MouseEvent('mouseleave'))
    await settle()
    return { before, hovered, clipped, left: read(), changed: [...changed] }
  } finally {
    observer.disconnect()
    terminal.dispose()
  }
}

async function exerciseLink(trigger) {
  const terminal = new Terminal({ cols: 40, rows: 10 })
  terminal.open(document.body)
  const screen = terminal.element.querySelector('.xterm-screen')
  const rows = screen.querySelector('.xterm-rows')
  const write = data => new Promise(done => terminal.write(data, done))
  const settle = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
  const first = () => rows.firstElementChild.textContent.trim()
  const underline = () => Array.from(rows.querySelectorAll('span'))
    .filter(node => node.style.textDecoration.includes('underline')).map(node => node.textContent).join('')
  const pointer = (type, dx = 4) => {
    const rect = screen.getBoundingClientRect()
    screen.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, clientX: rect.left + dx, clientY: rect.top + 4 }))
  }
  const events = []
  terminal.registerLinkProvider({
    provideLinks(line, callback) {
      callback(line === 1 && terminal.buffer.active.getLine(0)?.translateToString(true) === 'seed+' ? [{
        range: { start: { x: 1, y: 1 }, end: { x: 4, y: 1 } }, text: 'seed',
        hover: () => events.push('hover'), leave: () => events.push('leave'),
        activate: (_, text) => events.push('activate ' + text)
      }] : undefined)
    }
  })
  let replacements = 0
  const observer = new MutationObserver(records => { replacements += records.length })
  try {
    await write('seed+')
    await settle()
    pointer('mousemove')
    await settle()
    const hovered = underline()
    pointer('mousedown')
    pointer('mouseup')
    pointer('mouseleave')
    await settle()
    const left = underline()
    pointer('mousemove', 14)
    await settle()
    const again = underline()
    terminal.options.renderRowsEnabled = false
    observer.observe(rows, { childList: true, subtree: true })
    await write('\x1b[?2026h\rnewX')
    if (trigger === 'resize') {
      terminal.resize(41, 10)
      terminal.resize(41, 9)
    } else pointer('mouseleave')
    await settle()
    const hidden = first()
    terminal.options.renderRowsEnabled = true
    await settle()
    const pending = first()
    observer.disconnect()
    await write('\x1b[?2026l')
    await settle()
    return { trigger, events, hovered, left, again, hidden, pending, replacements, released: first(),
      rowCount: rows.childElementCount, underline: underline() }
  } finally {
    observer.disconnect()
    terminal.dispose()
  }
}

// A focus redraw must not consume the pending viewport notification for just
// the cursor row. Sample the actual DOM inside the public callback before settling.
async function exerciseFocusFrames() {
  const terminal = new Terminal({ cols: 40, rows: 10 })
  terminal.open(document.body)
  const write = data => new Promise(done => terminal.write(data, done))
  const settle = async () => {
    for (let i = 0; i < 4; i++) await new Promise(done => requestAnimationFrame(done))
  }
  const text = () => terminal.element.querySelector('.xterm-rows').textContent.trim()
  const samples = []
  try {
    for (const event of ['focus', 'blur']) {
      await write('\x1b[2J\x1b[HnewX')
      await settle()
      terminal.options.renderRowsEnabled = false
      await write('\rFRESH\r\nsecond')
      await settle()
      const hidden = text()
      const frames = []
      const subscription = terminal.onRender(({ start, end }) => frames.push({ start, end, text: text() }))
      terminal.options.renderRowsEnabled = true
      terminal.textarea.dispatchEvent(new FocusEvent(event))
      const immediate = frames.length
      await settle()
      subscription.dispose()
      samples.push({ event, hidden, immediate, frames, settled: text() })
    }
    return samples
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
  const rows = terminal.element.querySelector('.xterm-rows')
  const overlay = terminal.element.querySelector('.xterm-selection')
  const caret = () => {
    const { left, top, width, height } = terminal.textarea.style
    return { left, top, width, height }
  }
  const painted = () => ({
    first: rows.firstElementChild.textContent.trim(),
    selection: Array.from(overlay.children, node => node.style.cssText),
    caret: caret()
  })
  const read = () => ({
    top: top(), base: terminal.buffer.active.baseY, selection: terminal.getSelection(),
    range: terminal.getSelectionPosition(), slider: geometry(),
    painted: painted()
  })
  // Selection redraws can update DOM rows without emitting onRender. Count actual
  // replacements, including attempts to clear an already empty overlay.
  const work = { rows: 0, selection: 0, caret: 0 }
  let measuring = false, styles = 0
  for (const node of [...rows.children, overlay]) {
    const replace = node.replaceChildren
    node.replaceChildren = function (...children) {
      if (measuring) work[node === overlay ? 'selection' : 'rows']++
      return replace.apply(this, children)
    }
  }
  const observer = new MutationObserver(events => {
    for (const event of events) {
      if (event.target === slider) styles++
      else work.caret++
    }
  })
  try {
    await write(Array.from({ length: 15 }, (_, i) => 'seed-' + i + '\r\n').join(''))
    if (reading) {
      terminal.scrollToLine(3)
      terminal.select(0, trim ? 4 : 3, 6)
    }
    await settle()
    const before = read()
    // The selection state changes immediately, but its frame is still queued at hide.
    if (trim) terminal.select(0, 3, 6)
    terminal.options.renderRowsEnabled = !hidden
    measuring = true
    for (const node of [slider, terminal.textarea]) observer.observe(node, { attributes: true, attributeFilter: ['style'] })
    await write('load\r\n'.repeat(lines) + 'last')
    await settle()
    measuring = false
    observer.disconnect()
    const buffered = { base: terminal.buffer.active.baseY, top: top(), selection: terminal.getSelection() }
    let firstPaint
    const reveal = terminal.onRender(() => { firstPaint ??= painted() })
    terminal.options.renderRowsEnabled = true
    const firstSlider = geometry()
    await settle()
    reveal.dispose()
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
    let synchronized
    if (trim && hidden) {
      // Switching buffers invalidates the whole screen. The last frame must stay
      // intact until a visible renderer can commit the current buffer.
      terminal.options.renderRowsEnabled = true
      await write('\x1b[2J\x1b[Hseed')
      await settle()
      const seed = painted().first
      const buffers = []
      terminal.buffer.onBufferChange(buffer => buffers.push(buffer.type))
      terminal.options.renderRowsEnabled = false
      measuring = true
      await write('\x1b[?1049hTUI\x1b[?1049l'.repeat(4))
      await settle()
      measuring = false
      const hiddenFrame = painted().first
      // Exercise direct DOM callbacks outside the normal row refresh path. A hidden
      // Electron window has no OS focus, so dispatch focus events at the real textarea.
      await write('\x1b[?1004h')
      const focusReports = []
      terminal.onData(data => focusReports.push(data))
      terminal.select(0, top(), 4)
      terminal.options.renderRowsEnabled = true
      terminal.textarea.dispatchEvent(new FocusEvent('focus'))
      await settle()
      const initialSelection = painted().selection
      terminal.resize(43, 10)
      await settle()
      const selected = painted().selection
      terminal.options.renderRowsEnabled = false
      measuring = true
      terminal.textarea.dispatchEvent(new FocusEvent('blur'))
      terminal.resize(41, 10)
      await settle()
      measuring = false
      await write('\x1b[?2026h\rnewX')
      terminal.clearSelection()
      terminal.options.renderRowsEnabled = true
      await settle()
      const revealed = painted()
      terminal.textarea.dispatchEvent(new FocusEvent('focus'))
      const focused = painted().first
      await settle()
      const held = painted().selection
      const pending = painted().first
      const row = () => rows.firstElementChild.innerHTML
      let firstRow
      const frame = terminal.onRender(() => { firstRow ??= row() })
      await write('\x1b[?2026l')
      await settle()
      frame.dispose()
      terminal.refresh(0, terminal.rows - 1)
      await settle()
      const released = painted()
      const refreshed = row()
      terminal.resize(42, 10)
      await settle()
      synchronized = { seed, buffers, hiddenFrame, focusReports, initialSelection, selected, revealed, focused, pending, held,
        released, firstRow, refreshed, resized: painted().selection, text: terminal.getSelection() }
    }
    return { lines, hidden, reading, trim, styles, work, before, buffered, firstSlider, firstPaint, returned, previous, tail, synchronized,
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
    assert.ok(visible.work.rows > 0 && visible.work.selection > 0, 'visible scrolling must exercise row and selection painting')
    if (!visible.reading) assert.ok(visible.work.caret > 0, 'following output must move the visible IME anchor')
    assert.deepEqual(hidden.work, { rows: 0, selection: 0, caret: 0 }, 'hidden output must not repaint rows, selections or the IME anchor')
    assert.deepEqual(hidden.buffered, visible.buffered)
    assert.deepEqual(hidden.firstPaint, visible.returned.painted, 'first frame must restore selection and IME geometry')
    assert.deepEqual(hidden.returned, visible.returned)
    assert.deepEqual(hidden.firstSlider, visible.returned.slider, 'synchronize before the first gesture')
    const { before, returned, lines, reading, trim, previous, tail, navigation } = hidden
    assert.equal(returned.base, trim ? 16 : before.base + lines)
    assert.equal(returned.top, reading ? (trim ? 1 : 3) : returned.base)
    assert.equal(previous, returned.top - 1)
    assert.equal(tail, returned.base)
    if (reading) {
      assert.equal(returned.painted.first, 'seed-3')
      assert.ok(returned.painted.selection.length > 0)
      if (trim) {
        assert.notDeepEqual(before.painted.selection, returned.painted.selection)
        const { seed, buffers, hiddenFrame, focusReports, initialSelection, selected, revealed, focused, pending, held,
          released, firstRow, refreshed, resized, text } = hidden.synchronized
        assert.deepEqual(buffers, Array(4).fill(['alternate', 'normal']).flat())
        assert.equal(seed, 'seed')
        assert.equal(hiddenFrame, seed, 'buffer activation must preserve the last painted rows')
        assert.deepEqual(focusReports, ['\x1b[I', '\x1b[O', '\x1b[I'])
        assert.ok(initialSelection.length > 0 && selected.length > 0)
        assert.notDeepEqual(initialSelection, selected, 'visible resize must reproject the current selection')
        assert.deepEqual(revealed.selection, selected, 'selection painting must wait for synchronized output')
        assert.equal(revealed.first, seed)
        assert.equal(focused, seed, 'focus must not reveal a synchronized frame early')
        assert.equal(pending, seed, 'scheduled focus painting must wait for synchronized output')
        assert.deepEqual(held, selected, 'focus must not clear the previous selection early')
        assert.equal(released.first, 'newX')
        assert.deepEqual(released.selection, [])
        assert.ok(refreshed)
        assert.equal(firstRow, refreshed, 'the first frame must already have cleared selected cell styles')
        assert.equal(text, '')
        assert.deepEqual(resized, [], 'resize must not resurrect cleared selection overlays')
      }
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
  for (const entry of ['xterm.mjs', 'xterm.js', 'source']) {
    const contents = [
      'import { Terminal } from ' + JSON.stringify(join(packageDirectory, entry === 'source' ? 'src/browser/public/Terminal.ts' : 'lib/' + entry)),
      'import ' + JSON.stringify(join(packageDirectory, 'css', 'xterm.css')),
      exercisePalettes.toString(), exerciseTheme.toString(), exerciseFocusFrames.toString(), exerciseWideLink.toString(), exerciseLink.toString(), exerciseReturn.toString(), exerciseScrollbar.toString(),
      'window.exercise = ' + exercise.toString()
    ].join('\n')
    await build({
      stdin: { contents, resolveDir: packageDirectory },
      tsconfigRaw: { compilerOptions: { experimentalDecorators: true, useDefineForClassFields: false } },
      outfile: join(scratch, 'bundle.js'), platform: 'browser', bundle: true, logLevel: 'silent'
    })
    const env = Object.fromEntries(Object.entries(process.env)
      .filter(([key]) => ['PATH', 'HOME', 'TMPDIR', 'USER', 'LOGNAME', 'LANG', 'DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR'].includes(key)))
    const result = JSON.parse(execFileSync(require('electron'), [join(scratch, 'main.cjs')], {
      // Includes Electron startup and teardown plus all independent frame sequences.
      cwd: scratch, env, encoding: 'utf8', timeout: 45_000
    }))
    console.log(JSON.stringify({ entry, ...result }))
    checkPalettes(result.palettes)
    const black = 'rgb(0, 0, 0)', white = 'rgb(255, 255, 255)'
    const dark = { text: 'before', foreground: white, background: black, outer: black }
    const light = { text: 'after', foreground: black, background: white, outer: white }
    assert.deepEqual(result.synchronizedTheme, {
      before: dark, immediate: dark, held: dark, pendingPaints: 0, first: light, settled: light
    }, 'the text and both colors must switch together at the first released frame')
    const recolored = { ...light, text: 'before' }
    assert.deepEqual(result.reentrantTheme, {
      paints: [dark, recolored], frames: [dark, recolored, recolored, recolored, recolored]
    }, 'a theme change in onRender must publish its own complete frame without further input')
    checkScrollbars(result.samples)
    const { before, hovered, clipped, left, changed } = result.wideLink
    assert.deepEqual(before, { top: 0, selection: '界', color: 'rgb(255, 120, 90)', underlined: '' })
    assert.deepEqual(hovered, { ...before, underlined: '界xYZ' })
    assert.deepEqual(changed, [0, 1], 'hover must only replace rows within the link')
    assert.deepEqual(clipped, { ...before, top: 1, underlined: 'YZ' })
    assert.deepEqual(left, { ...before, top: 1 })
    assert.deepEqual(result.links.map(link => link.trigger), ['resize', 'mouseleave'])
    for (const link of result.links) {
      assert.deepEqual(link.events, ['hover', 'activate seed', 'leave', 'hover', 'leave'])
      assert.deepEqual([link.hovered, link.left, link.again], ['seed', '', 'seed'], 'only the live link cells must be underlined')
      assert.equal(link.replacements, 0, link.trigger + ' must not redraw the hidden link')
      assert.equal(link.rowCount, link.trigger === 'resize' ? 9 : 10)
      assert.deepEqual([link.hidden, link.pending, link.released, link.underline], ['seed+', 'seed+', 'newX+', ''])
    }
    assert.deepEqual(result.focusFrames.map(s => s.event), ['focus', 'blur'])
    for (const sample of result.focusFrames) {
      assert.equal(sample.hidden, 'newX')
      assert.deepEqual(sample.frames, [{ start: 0, end: 9, text: 'FRESHsecond' }],
        sample.event + ' must publish the complete restored viewport')
      assert.equal(sample.immediate, 0, sample.event + ' must join the pending frame')
      assert.equal(sample.settled, 'FRESHsecond')
    }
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
