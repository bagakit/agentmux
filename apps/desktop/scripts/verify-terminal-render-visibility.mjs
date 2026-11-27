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
    await write(Uint8Array.of(110))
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
    return { hidden, revealed, hiddenAgain, finalRows: rows(), replies }
  } finally {
    terminal.dispose()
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
      'window.exercise = ' + exercise.toString()
    ].join('\n')
    await build({
      stdin: { contents, resolveDir: packageDirectory },
      outfile: join(scratch, 'bundle.js'), platform: 'browser', bundle: true, logLevel: 'silent'
    })
    const env = Object.fromEntries(Object.entries(process.env)
      .filter(([key]) => ['PATH', 'HOME', 'TMPDIR', 'USER', 'LOGNAME', 'LANG', 'DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR'].includes(key)))
    const result = JSON.parse(execFileSync(require('electron'), [join(scratch, 'main.cjs')], {
      cwd: scratch, env, encoding: 'utf8', timeout: 15_000
    }))
    console.log(JSON.stringify({ entry, ...result }))
    assert.equal(result.hidden.buffered, 'latest')
    assert.deepEqual(result.replies, ['\x1b[5;7R'])
    assert.ok(result.hidden.parsed > 0)
    assert.equal(result.hidden.renders, 0, 'hidden writes must not render rows')
    assert.ok(result.revealed.renders > 0)
    assert.match(result.revealed.rows, /latest/)
    assert.equal(result.hiddenAgain.renders, 0, 'hiding must suppress a frame already queued')
    assert.equal(result.hiddenAgain.rows, result.revealed.rows)
    assert.match(result.finalRows, /latest output/)
  }
} finally {
  await rm(scratch, { recursive: true, force: true })
}
