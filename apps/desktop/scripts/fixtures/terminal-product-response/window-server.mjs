import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { stats } from './response-window.mjs'
import { markerBits } from './marker.mjs'

const pattern = key => markerBits(key.charCodeAt(0)).join('')

// Local packaged regression. Use the conservative upper endpoint of each
// original marker, not an aggregate across workloads or a capture callback.
export const screenBudgetMs = { p95: 50, p99: 100 }

export function verifyScreenBudget(runs, bursts) {
  assert.equal(runs.length, bursts.length, 'Missing screen workload')
  for (const [index, { label, samples }] of runs.entries()) {
    assert.deepEqual(samples.map(s => s.key), [...bursts[index]], label + ' changed keyboard workload')
    const upper = stats(samples.map(({ key, windowServerMsBound: bound }) => {
      assert.ok(bound?.length === 2 && Number.isFinite(bound[0]) && Number.isFinite(bound[1]) &&
        bound[0] >= 0 && bound[0] <= bound[1], label + ' missing or invalid display time for ' + key)
      return bound[1]
    }))
    for (const [quantile, limit] of Object.entries(screenBudgetMs)) {
      if (upper[quantile] <= limit) continue
      // A retained marker may first be sampled alongside a later one.
      // Preserve the failure, but identify gaps spanning the entire key.
      const late = samples.filter(s => s.windowServerMsBound[1] > limit)
      const gaps = late.filter(({ windowServerFrameGapMs: gap, windowServerMsBound: [lower] }) =>
        !Number.isFinite(gap) || gap >= lower)
      assert.fail(label + ' WindowServer ' + quantile + ' upper ' + upper[quantile] +
        ' ms exceeds ' + limit + ' ms for ' + late.map(s => s.key).join(', ') +
        (gaps.length ? '. No confirmed frame between dispatch and match for ' + gaps.map(s => s.key).join(', ') : ''))
    }
  }
}

export async function buildScreenProbe(root) {
  assert.equal(process.platform, 'darwin', 'WindowServer timestamps require macOS')
  const binary = join(root, 'screen-markers')
  await promisify(execFile)('/usr/bin/xcrun', ['swiftc', '-O', '-parse-as-library',
    join(import.meta.dirname, 'window-server.swift'), '-o', binary])
  return binary
}

// Serialized into the verified private Main. Anchor to the exact window
// already activated for this run, never to whichever app is frontmost.
function windowTarget({ BrowserWindow, screen }, activation) {
  const win = BrowserWindow.fromId(activation.windowId)
  if (process.pid !== activation.pid || win?.webContents.id !== activation.contentsId ||
      !win.isFocused() || !win.isVisible()) throw new Error('Private foreground window changed')
  const bounds = win.getContentBounds()
  return { pid: process.pid, window: Number(win.getMediaSourceId().split(':')[1]),
    display: screen.getDisplayMatching(bounds).id, bounds, zoom: win.webContents.getZoomFactor() }
}

export function markerArea(target, box) {
  const { bounds, zoom, pid, window, display } = target
  const width = markerBits(0).length * 2 * box.width / box.cols
  assert.ok(window > 0 && box.cols >= markerBits(0).length * 2 &&
    box.x >= 0 && box.y >= 0 && box.width > 0 && box.height > 0 &&
    Math.abs(bounds.width - box.viewportWidth * zoom) <= 1 &&
    Math.abs(bounds.height - box.viewportHeight * zoom) <= 1 &&
    box.x + width <= box.viewportWidth && box.y + box.height <= box.viewportHeight,
  'Unconfirmed window geometry for terminal markers')
  return { pid, window, display, x: bounds.x + box.x * zoom, y: bounds.y + box.y * zoom,
    width: width * zoom, height: box.height * zoom }
}

// Each clock observation brackets a native mach_absolute_time() read by
// two private Main timestamps. Never infer the offset from pixel arrival.
export function joinScreenFrames(runs, { seen, frames, skipped, idle, maxWorkMs }, clocks) {
  const lower = Math.max(...clocks.map(c => c.before - c.native))
  const upper = Math.min(...clocks.map(c => c.after - c.native))
  assert.ok(clocks.length >= 2 && Number.isFinite(lower) && Number.isFinite(upper) &&
    lower <= upper && clocks.every((c, i) => c.before <= c.after &&
      (!i || clocks[i - 1].after <= c.before && clocks[i - 1].native <= c.native)), 'WindowServer clock not confirmed')
  assert.ok(Number.isSafeInteger(frames) && frames > 0, 'No WindowServer frames')
  const used = new Set(), byFrame = new Map()
  for (const run of runs) {
    for (const sample of run.samples) {
      const code = parseInt(pattern(sample.key), 2)
      assert.ok(!used.has(code), 'Marker must identify exactly one key')
      used.add(code)
      const { display: stamp, previous, ...sampling } = seen[code] ?? {}
      const valid = Number.isFinite(stamp) && stamp >= clocks[0].native && stamp <= clocks.at(-1).native &&
        sample.dispatchAtMainMs >= clocks[0].before && stamp + lower >= sample.dispatchAtMainMs
      // A delayed callback does not move a WindowServer timestamp. Keep
      // its evidence separate, including when several keys first co-appear.
      if (valid) {
        if (!byFrame.has(stamp)) byFrame.set(stamp, [])
        byFrame.get(stamp).push(sample.key)
      }
      sample.windowServerSampling = valid && Number.isFinite(sampling.callbackMinusDisplayMs) ? sampling : null
      sample.windowServerTimeMs = stamp ?? null
      sample.windowServerFrameGapMs = valid && Number.isFinite(previous) && previous < stamp ? stamp - previous : null
      sample.windowServerMsBound = valid
        ? [lower, upper].map(offset => stamp + offset - sample.dispatchAtMainMs) : null
    }
  }
  const matched = runs.flatMap(r => r.samples).filter(s => s.windowServerMsBound).length
  return { clocks, offsetMs: [lower, upper], frames, skipped, idle, maxWorkMs,
    sharedMatches: [...byFrame.values()].filter(keys => keys.length > 1), matched, requested: used.size }
}

export async function beginScreenProbe({ binary, main, electron, activation, box, keys }) {
  const { pid, windowId, contentsId } = activation
  const expression = '(' + windowTarget + ')(' + electron + ',' + JSON.stringify({ pid, windowId, contentsId }) + ')'
  const area = async () => markerArea(await main.evaluate(expression), box)
  const target = await area()
  const child = spawn(binary, [JSON.stringify({ ...target, patterns: [...keys].map(pattern) })],
    { stdio: ['pipe', 'pipe', 'pipe'] })
  let stderr = ''
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-512) })
  const closed = new Promise(resolve => {
    child.on('error', error => { stderr = error.message })
    child.on('close', resolve)
  })
  child.stdin.on('error', error => { stderr = error.message })
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const read = async () => {
    let timer
    try {
      const { value, done } = await Promise.race([lines.next(), new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('WindowServer probe timed out')), 10000)
      })])
      if (done) { await closed; throw new Error('WindowServer probe ended: ' + stderr) }
      return value
    } finally { clearTimeout(timer) }
  }
  const clocks = []
  const sync = async () => {
    for (let i = 0; i < 3; i++) {
      const before = await main.evaluate('performance.now()')
      child.stdin.write('clock\n')
      const native = Number(await read())
      const after = await main.evaluate('performance.now()')
      clocks.push({ before, native, after })
    }
  }
  const dispose = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await closed
  }
  try {
    assert.equal(await read(), 'ready')
    await sync()
    return {
      dispose,
      async finish(runs, current) {
        assert.deepEqual(current, box, 'Terminal moved during measurement')
        assert.deepEqual(await area(), target, 'Private capture target moved')
        child.stdin.write('finish\n')
        const record = JSON.parse(await read())
        await sync()
        child.stdin.end('close\n')
        assert.equal(await closed, 0, stderr)
        return { target, ...joinScreenFrames(runs, record, clocks) }
      }
    }
  } catch (error) { await dispose(); throw error }
}
