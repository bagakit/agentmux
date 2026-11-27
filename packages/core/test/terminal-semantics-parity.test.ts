import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { beforeAll, expect, it } from 'vitest'
import { activateTerminalUnicodeWidth, applyTerminalCheckpoint, TERMINAL_PARSER_OPTIONS } from '@agentmux/terminal-semantics'
import conformance from '@agentmux/terminal-semantics/conformance.json' with { type: 'json' }
import type { Terminal as Xterm } from '@xterm/headless'
import { AgentTerminalScreen } from '../src/agent-terminal-screen.js'
import type { AgentMuxTerminalCheckpoint } from '../src/types.js'

// Resolve the actual Desktop ESM distribution independently of Core's headless dependency.
const desktop = createRequire(new URL('../../../apps/desktop/package.json', import.meta.url))
const desktopModule = desktop.resolve('@xterm/xterm/lib/xterm.mjs')
const { Terminal: DesktopTerminal } = await import(/* @vite-ignore */ desktopModule) as { Terminal: typeof Xterm }
const encode = (text: string) => new TextEncoder().encode(text)
const csi = '\x1b['
const save = '\x1b7'
const restore = '\x1b8'

function browserTerminal(cols: number, rows: number) {
  const terminal = new DesktopTerminal({ ...TERMINAL_PARSER_OPTIONS, cols, rows })
  expect(activateTerminalUnicodeWidth(terminal)).toBe('11')
  return terminal
}

function viewport(terminal: Xterm) {
  const buffer = terminal.buffer.active
  return {
    cols: terminal.cols,
    rows: terminal.rows,
    cursor: { row: buffer.cursorY, column: buffer.cursorX },
    lines: Array.from({ length: terminal.rows }, (_, row) => {
      const line = buffer.getLine(buffer.baseY + row)!
      return {
        text: line.translateToString(true),
        wrapped: line.isWrapped,
        cells: Array.from({ length: terminal.cols }, (_, column) => {
          const cell = line.getCell(column)!
          return { chars: cell.getChars(), dim: Boolean(cell.isDim()) }
        })
      }
    })
  }
}

// Width and the active buffer are parser facts outside the public Core observation.
function coreParser(screen: AgentTerminalScreen) {
  return (screen as unknown as { terminal: Xterm }).terminal
}

function cellLayout(terminal: Xterm) {
  const buffer = terminal.buffer.active
  return {
    buffer: buffer.type,
    rows: Array.from({ length: terminal.rows }, (_, row) => {
      const line = buffer.getLine(buffer.baseY + row)!
      return {
        wrapped: line.isWrapped,
        widths: Array.from({ length: terminal.cols }, (_, column) => line.getCell(column)!.getWidth())
      }
    })
  }
}

async function coreWrite(screen: AgentTerminalScreen, bytes: Uint8Array) {
  const startByte = screen.throughByte
  await screen.write({ startByte, endByte: startByte + bytes.length, dataBytes: bytes })
}

function browserWrite(terminal: Xterm, data: Uint8Array) {
  return new Promise<void>(resolve => terminal.write(data, resolve))
}

beforeAll(() => {
  expect(conformance).toMatchObject({
    schema: 'agentmux.terminal-conformance.v1', encoding: 'base64', coordinates: 'zero-based'
  })
  expect(conformance.vectors.map(vector => vector.id).sort()).toEqual([
    'adjacent-wide-then-rejected', 'normal-origin', 'off-wide-then-combine', 'original-51',
    'overwrite-wide-trailer', 'reverse-origin', 'saved-wrap', 'switch-without-restore', 'unicode11-width'
  ])
  const original = conformance.vectors.find(vector => vector.id === 'original-51')!
  const bytes = Buffer.from(original.steps[0]!.output, 'base64')
  expect(bytes).toHaveLength(51)
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(
    '1bbb0f554e66b92b9b7b51d4c5237d59df3fcaca2f443be964259107f0ec4040'
  )
})

// Observation points belong to the vector. The parser writes before each observation are free
// to use a different partition, including across the vector's earlier observation points.
it.each(conformance.vectors)('preserves the same grid at every byte split for $id', async ({ size, steps }) => {
  let input = Buffer.alloc(0)
  expect(steps.length).toBeGreaterThan(0)
  const observationCuts: number[] = []
  for (const step of steps) {
    expect(step.cells.length).toBeGreaterThan(0)
    expect(step.output.length).toBeGreaterThan(0)
    input = Buffer.concat([input, Buffer.from(step.output, 'base64')])
    observationCuts.push(input.length)
    const partitions = [
      [input.length],
      observationCuts,
      Array.from(input, (_, index) => index + 1),
      ...Array.from({ length: input.length - 1 }, (_, index) => [index + 1, input.length])
    ]
    let expectedGrid: ReturnType<typeof viewport> | undefined
    let expectedLayout: ReturnType<typeof cellLayout> | undefined
    for (const cuts of partitions) {
      const screen = new AgentTerminalScreen(size.cols, size.rows)
      const terminal = browserTerminal(size.cols, size.rows)
      try {
        let cursor = 0
        for (const cut of cuts) {
          const data = input.subarray(cursor, cut)
          await Promise.all([coreWrite(screen, data), browserWrite(terminal, data)])
          cursor = cut
        }
        const grid = viewport(terminal)
        const layout = cellLayout(terminal)
        expect(grid.cursor, cuts.join(',')).toEqual(step.cursor)
        expect(layout.buffer).toBe(step.buffer)
        for (const { row, column, chars, width } of step.cells) {
          expect(grid.lines[row]!.cells[column]!.chars).toBe(chars)
          expect(layout.rows[row]!.widths[column]).toBe(width)
        }
        expectedGrid ??= grid
        expectedLayout ??= layout
        expect(grid, cuts.join(',')).toEqual(expectedGrid)
        expect(layout, cuts.join(',')).toEqual(expectedLayout)
        expect(screen.snapshot(), cuts.join(',')).toEqual(expectedGrid)
        expect(cellLayout(coreParser(screen)), cuts.join(',')).toEqual(expectedLayout)
        if (step === steps.at(-1) && step.buffer === 'alternate') {
          const leave = encode(csi + '?47l')
          await Promise.all([coreWrite(screen, leave), browserWrite(terminal, leave)])
          const normal = viewport(terminal)
          expect(terminal.buffer.active.type).toBe('normal')
          expect(normal.lines.every(line => line.text === '')).toBe(true)
          expect(screen.snapshot()).toEqual(normal)
          expect(cellLayout(coreParser(screen))).toEqual(cellLayout(terminal))
        }
      } finally {
        screen.dispose()
        terminal.dispose()
      }
    }
  }
}, 20_000)

it('reconstructs the reflowed prefix immediately and preserves its saved mode for the next raw bytes', async () => {
  const original = browserTerminal(8, 5)
  const restored = browserTerminal(4, 5)
  const screen = new AgentTerminalScreen(4, 5)
  // M is at the old right margin. Writing it directly into four columns would overwrite d.
  const prefix = 'abcd' + csi + '1;8HM\r\nQ'
  const suffix = csi + '2;3Hp' + csi + '2;4r' + csi + '?6h' + save + csi + '?6l'
  const restorePrefix = encode('\x1bc' + prefix)
  const seed = encode('\x1bc' + prefix + suffix)
  const checkpoint: AgentMuxTerminalCheckpoint = {
    runId: 'parity-run', throughByte: encode(prefix + suffix).length, resizeRevision: 1,
    size: { cols: 4, rows: 5 }, restoreSize: { cols: 8, rows: 5 },
    resizeAfterRestoreBytes: restorePrefix.length, restoreScrollbackRows: 50,
    historyPolicy: { status: 'observed', scrollbackRows: 100 }
  }
  try {
    await browserWrite(original, encode(prefix))
    original.resize(4, 5)
    await browserWrite(original, encode(suffix))
    await Promise.all([
      screen.restore(checkpoint, seed),
      applyTerminalCheckpoint(restored, checkpoint, seed, {
        scrollbackRows: 100, write: data => browserWrite(restored, data)
      })
    ])
    const expected = viewport(original)
    expect(expected.lines.map(line => line.text)).toEqual(['abcd', '  pM', 'Q', '', ''])
    expect(expected.lines[1]!.wrapped).toBe(true)
    const expectedLayout = cellLayout(original)
    expect(cellLayout(coreParser(screen))).toEqual(expectedLayout)
    expect(cellLayout(restored)).toEqual(expectedLayout)
    expect(screen.snapshot()).toEqual(expected)
    expect(viewport(restored)).toEqual(expected)
    expect(screen.throughByte).toBe(checkpoint.throughByte)
    expect(screen.geometryRevision).toBe(1)

    const tail = encode(restore + csi + '1;1HX')
    await Promise.all([browserWrite(original, tail), browserWrite(restored, tail), coreWrite(screen, tail)])
    const continued = viewport(original)
    expect(continued.lines[1]!.text).toBe('X pM')
    expect(continued.cursor).toEqual({ row: 1, column: 1 })
    const continuedLayout = cellLayout(original)
    expect(cellLayout(coreParser(screen))).toEqual(continuedLayout)
    expect(cellLayout(restored)).toEqual(continuedLayout)
    expect(screen.snapshot()).toEqual(continued)
    expect(viewport(restored)).toEqual(continued)
  } finally {
    screen.dispose()
    restored.dispose()
    original.dispose()
  }
})

it('preserves the visible Unicode anchor in a real checkpoint seed before consuming the original tail', async () => {
  // Seed exported by the private ctxmux PTY at byte 13 of off-wide-then-combine.
  // The last cell is still A. Mode-restoring escapes must precede its repaint.
  const seed = Buffer.from([
    'G2MbW20bW0gbW0obWzNDQRtbSBtbbQ0KG1syOzFIG1ttDQobWzE7NEhBG1tyG1s/NmwbW0gb',
    'W20bNxtbMTszchtbPzZsG1sxOzRIQRtbbRtbPzI1aBs+G1s/MWwbWz8yMDA0bBtbPzdsG1sx',
    'OzRIQRtbPzdoG1tyG1s/NmwbW0gbW20bNxtbMTszchtbPzZsG1sxOzRIQRtbbRtbPzI1aBs+',
    'G1s/MWwbWz8yMDA0bBtbPzdsG1sxOzRIQQ==',
  ].join(''), 'base64')
  const size = { cols: 4, rows: 3 }
  const checkpoint: AgentMuxTerminalCheckpoint = {
    runId: 'unicode-anchor-fixture', throughByte: 13, resizeRevision: 0, size, restoreSize: size,
    restoreScrollbackRows: null, resizeAfterRestoreBytes: 112, historyPolicy: {
      status: 'observed', scrollbackRows: 10_000
    }
  }
  const core = new AgentTerminalScreen(size.cols, size.rows)
  const desktop = browserTerminal(size.cols, size.rows)
  try {
    await Promise.all([
      core.restore(checkpoint, seed),
      applyTerminalCheckpoint(desktop, checkpoint, seed, {
        scrollbackRows: 10_000, write: bytes => browserWrite(desktop, bytes)
      })
    ])
    for (const [tail, expected] of [['', 'A'], ['\u0301', 'A\u0301'], ['B', 'B']]) {
      if (tail) {
        const bytes = encode(tail)
        await Promise.all([coreWrite(core, bytes), browserWrite(desktop, bytes)])
      }
      const grid = core.snapshot()
      expect(grid).toEqual(viewport(desktop))
      expect(grid.cursor).toEqual({ row: 0, column: 4 })
      expect(grid.lines[0]!.cells[2]!.chars).toBe('')
      expect(grid.lines[0]!.cells[3]!.chars).toBe(expected)
      const layout = cellLayout(desktop)
      expect(layout.rows[0]!.widths).toEqual([1, 1, 1, 1])
      expect(cellLayout(coreParser(core))).toEqual(layout)
    }
  } finally {
    desktop.dispose()
    core.dispose()
  }
})
