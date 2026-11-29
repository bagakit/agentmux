import { Terminal } from '@xterm/xterm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  TERMINAL_OSC_CLIPBOARD_MAX_PAYLOAD,
  terminalOscClipboardWrite
} from '../src/shared/terminal-osc-clipboard.js'
import { installTerminalOscHandlers } from '../src/renderer/src/lib/terminal-capability-replies.js'

/** base64 一个 UTF-8 字符串，构造测试载荷用。 */
function body(text: string, selection = 'c'): string {
  const bytes = new TextEncoder().encode(text)
  let latin1 = ''
  for (const byte of bytes) latin1 += String.fromCharCode(byte)
  return `${selection};${btoa(latin1)}`
}

describe('OSC 52 往剪贴板写的载荷解析', () => {
  it('解出 base64 里的文本', () => {
    expect(terminalOscClipboardWrite(body('hello'))).toEqual({ text: 'hello' })
  })

  it('非 ASCII 按 UTF-8 解，而不是每字符一字节', () => {
    // 这一条钉住 atob 之后必须再解一次 UTF-8。少了那一步，'中' 会变成两个乱码字符——
    // 而不是抛错，所以只测 ASCII 的话这个 bug 会静默活下来。
    expect(terminalOscClipboardWrite(body('中文 🎉'))).toEqual({ text: '中文 🎉' })
  })

  it('读请求解不出文本，因此写不了剪贴板', () => {
    // `?` 不在 base64 字母表里，所以它和坏帧走同一个出口。这一条只钉「读请求确实到不了剪贴板」，
    // 不声称有一道专门挡它的门——实测加过那道门，删掉它 14 条全绿，它不可能改变结果。
    // 真正防外泄的性质在下面「52 不许回送任何字节」那条守卫里。
    expect(terminalOscClipboardWrite('c;?')).toBeNull()
    expect(terminalOscClipboardWrite('s;?')).toBeNull()
  })

  it('只接系统剪贴板与默认选区，不接 X11 primary', () => {
    expect(terminalOscClipboardWrite(body('x', 'c'))).toEqual({ text: 'x' })
    expect(terminalOscClipboardWrite(body('x', 's'))).toEqual({ text: 'x' })
    expect(terminalOscClipboardWrite(body('x', ''))).toEqual({ text: 'x' })
    // p = primary（选中即粘贴）。mac 上没有对应物，写它等于偷偷改系统剪贴板。
    expect(terminalOscClipboardWrite(body('x', 'p'))).toBeNull()
    expect(terminalOscClipboardWrite(body('x', 'pc'))).toBeNull()
  })

  it('空载荷不算写——静默清掉用户剪贴板是不可逆的', () => {
    expect(terminalOscClipboardWrite('c;')).toBeNull()
  })

  it('纯空白载荷同样不算写——空帧不许静默清空剪贴板（判据三）', () => {
    // `body === ''` 那道门只挡「分号后什么都没有」的 `c;`。但一个跑飞或重放的进程可以发
    // `c;<空白>`：body 非空（全是空白字符），却在 decodeBase64Text 里被 replace(/\s+/g,'') 压成
    // ''。若不在那里再挡一次，atob('') 得到空串，函数会返回 { text: '' }——等于用空串覆盖系统
    // 剪贴板，用户刚复制的东西不可逆地丢失。
    // 覆盖整个空白家族而不是单个样本（单样本是本仓库记录过的盲点）：空格、Tab、\n、\r\n、混合。
    for (const whitespace of ['   ', '\t\t', '\n\n', '\r\n', ' \t\r\n ']) {
      const result = terminalOscClipboardWrite(`c;${whitespace}`)
      // 关键区分：安全的结果是「完全不写」（null），不是「写一个空串」（{ text: '' }）。
      // 后者才是数据丢失，所以两种结局必须分开钉死——只判其一会放过另一种。
      expect(result, `c;<${JSON.stringify(whitespace)}> 必须完全不写剪贴板`).toBeNull()
      expect(result, `c;<${JSON.stringify(whitespace)}> 绝不能是写空串`).not.toEqual({ text: '' })
    }
  })

  it('坏 base64 给 null，而不是把原始字节当文本', () => {
    // 这三种都能骗过一个只判「非空」的实现。
    expect(terminalOscClipboardWrite('c;not base64!!')).toBeNull()
    expect(terminalOscClipboardWrite('c;aGVsbG8')).toBeNull() // 长度不是 4 的倍数
    expect(terminalOscClipboardWrite('c;////')).toBeNull() // 合法 base64，但解出来不是合法 UTF-8
  })

  it('没有分号的载荷不认——那不是 OSC 52 的形状', () => {
    expect(terminalOscClipboardWrite('aGVsbG8=')).toBeNull()
  })

  it('长载荷里内嵌的空白不影响解析', () => {
    const encoded = body('hello').slice(2)
    expect(terminalOscClipboardWrite(`c;${encoded.slice(0, 4)}\n${encoded.slice(4)}`))
      .toEqual({ text: 'hello' })
  })

  it('体积上限就是 128KiB 整帧，不是别的数——这个值本身有人守', () => {
    // 直接钉住字面量。若只用 MAX 去构造样本，样本会跟着常量一起漂：实测把上限改成 256KiB，那样的
    // 测试 15 条全绿（越界样本自己也变大了，照旧越界）。这是「期望值不能由被测对象算出」的形状。
    expect(TERMINAL_OSC_CLIPBOARD_MAX_PAYLOAD).toBe(131072)
  })

  it('超过体积上限直接拒，不进 base64 解码', () => {
    // 载荷必须是**合法 base64 且长度 %4===0**，否则拒它的是字母表/补齐那两道门，不是体积上限——
    // 实测用 `'A'.repeat(MAX+1)`（长度 %4===1）时，把整道体积上限删掉 15 条照旧全绿。
    // 'QUJD' 是 'ABC' 的 base64，重复它得到的仍是合法 base64。长度写死 131072（= 上一条钉住的
    // 128KiB），不用 MAX 算：用 MAX 算的话上限被改大时样本一起变大，这条会假绿。
    const huge = 'QUJD'.repeat(32768) // 131072 字符
    expect(huge.length).toBe(131072)
    // 上限量的是**整帧**（选区 + `;` + base64），所以 `c;` 这两个字符也算：这个载荷本身恰好等于上限，
    // 加上前缀就越界。这一条同时钉住"量整帧"这个口径——若改成只量 body，它就不再越界，本条会红。
    expect(terminalOscClipboardWrite(`c;${huge}`)).toBeNull()
  })

  it('恰好落在上限上的整帧要过——边界是 > 而不是 >=', () => {
    // 需要一个 `data.length` **恰好等于** 131072 的合法帧。直接拼 base64 凑不出来：整帧 131072 时
    // body 是 131070，而 131070 % 4 === 2，不可能是合法 base64。解法是利用实现会先剥空白这一点，
    // 用两个换行把长度补齐：compact 后仍是 131068 个 base64 字符（%4===0）。
    const frame = `c;${'QUJD'.repeat(32767)}\n\n`
    expect(frame.length).toBe(131072) // 恰好等于上限
    // `>` 让它过，`>=` 会拒它。实测把实现改成 `>=` 时本条红，这是这条断言存在的唯一理由。
    expect(terminalOscClipboardWrite(frame)).toEqual({ text: 'ABC'.repeat(32767) })
  })
})

// Use xterm's actual dispatch order. An earlier handler sees only unclaimed commands.
function terminalFixture({ respondFromRenderer = true, clipboard = true } = {}) {
  const terminal = new Terminal({ allowProposedApi: true, theme: { foreground: '#ffffff', background: '#282c34' } })
  const unclaimed = vi.fn()
  for (const slot of [10, 11, 52]) terminal.parser.registerOscHandler(slot, data => {
    unclaimed(slot, data)
    return true
  })
  const sendInput = vi.fn()
  const writeClipboard = vi.fn()
  terminal.onData(sendInput)
  let replaying = false
  const handlers = installTerminalOscHandlers(terminal, {
    isReplaying: () => replaying, respondFromRenderer, sendInput, ...(clipboard ? { writeClipboard } : {})
  })
  const write = (command: string) => handlers.write(new TextEncoder().encode(command), true)
  return { terminal, handlers, unclaimed, sendInput, writeClipboard, write,
    replay: (value: boolean) => { replaying = value } }
}

describe('OSC host actions through the production write path', () => {
  let view: ReturnType<typeof terminalFixture>
  afterEach(() => {
    view.handlers.dispose()
    view.terminal.dispose()
    vi.restoreAllMocks()
  })

  const coloredLine = '\x1b[31m' + '条'.repeat(17) + '\x1b[0m\r\n'
  const denseColors = '\x1b[38;5;7mP'.repeat(12)
  it.each([
    ...[8, 1024, 65536].map(size => ({ name: 'bracketed logs', size, readsPerChunk: 2, searchesPerChunk: 3,
      text: '[ok] ' + 'x'.repeat(size - 7) + '\r\n' })),
    ...[1, 21333].map(count => ({ name: 'UTF-8 containing 9D', size: 3 * count, readsPerChunk: 1, searchesPerChunk: 3,
      text: '条'.repeat(count) })),
    ...[1, 1024].map(count => ({ name: 'colored CRLF lines', size: 62 * count, readsPerChunk: 3, searchesPerChunk: 3,
      text: coloredLine.repeat(count) })),
    ...[32, 4096].flatMap(size => ['[INFO] ', 'P '].map(prefix => ({
      name: 'colored ' + prefix + 'logs', size, readsPerChunk: 16, searchesPerChunk: 6,
      text: '\x1b[31m' + prefix + 'x'.repeat(size - 11 - prefix.length) + '\x1b[0m\r\n'
    }))),
    // A search per color change would bounce through indexOf twelve times.
    { name: 'dense CSI', size: 60, readsPerChunk: 60, searchesPerChunk: 5, text: '\x1b[0mP'.repeat(12) },
    // A trailing command must not make framing scan the checked prefix twice.
    { name: 'dense CSI before OSC', size: 130, readsPerChunk: 130, searchesPerChunk: 16, text: denseColors + '\x1b]0;title\x07' },
    { name: 'dense CSI before DCS', size: 130, readsPerChunk: 130, searchesPerChunk: 16, text: denseColors + '\x1bPqtitle\x1b\\' }
  ])('bounds JS byte reads for $name in $size-byte live writes', async ({ text, size, readsPerChunk, searchesPerChunk }) => {
    view = terminalFixture()
    // Neither adjacent ESC belongs to the original typed-array view.
    const raw = new TextEncoder().encode('\x1b' + text + '\x1b').subarray(1, -1)
    expect(raw.length).toBe(size)
    let reads = 0, searches = 0
    // Count framing work only. Native typed-array searches and xterm both receive the real bytes.
    const measured = new Proxy(raw, {
      get(target, key) {
        if (key === 'indexOf') return (byte: number, from?: number) => {
          searches++
          return target.indexOf(byte, from)
        }
        if (typeof key === 'string' && /^\d+$/.test(key)) reads++
        return Reflect.get(target, key)
      }
    })
    const write = view.terminal.write.bind(view.terminal)
    const writes = vi.spyOn(view.terminal, 'write').mockImplementation((data, done) => {
      expect(data).toBe(measured)
      write(raw, done)
    })
    const chunks = 8
    for (let i = 0; i < chunks; i++) await view.handlers.write(measured, true)
    expect(writes).toHaveBeenCalledTimes(chunks)
    expect(reads).toBeLessThanOrEqual(readsPerChunk * chunks)
    expect(searches).toBeLessThanOrEqual(searchesPerChunk * chunks)
    expect(view.sendInput).not.toHaveBeenCalled()
    expect(view.writeClipboard).not.toHaveBeenCalled()
    writes.mockRestore()
    await view.write('\x1b]52;c;QQ==\x07')
    expect(view.writeClipboard.mock.calls).toEqual([['A']])
  })

  it('keeps absolute OSC and DCS boundaries after dense CSI', async () => {
    view = terminalFixture()
    const writes = vi.spyOn(view.terminal, 'write')
    const first = denseColors + '\x1b]52;c;QQ==\x07\x1bP$qm'
    const second = '\x1b\\\x1b]52;c;Qg=='
    await view.write(first + second + '\x07')
    expect(writes.mock.calls.map(([data]) => data)).toEqual([first, second, '\x07'].map(part => new TextEncoder().encode(part)))
    expect(view.writeClipboard.mock.calls).toEqual([['A'], ['B']])
    expect(view.sendInput.mock.calls).toEqual([['\x1bP1$r0m\x1b\\']])
  })

  it('leaves mixed CSI logs at the first non-CSI escape and keeps a trailing ESC across writes', async () => {
    view = terminalFixture()
    await view.write('\x1b[31m[INFO] P\x1b[0m\x1b]52;c;QQ==\x07')
    await view.write('\x1b[31mP\x1b')
    await view.write(']52;c;Qg==\x07')
    await view.write('\x1b[31m[INFO]\x1b\r')
    await view.write(']52;c;Qw==\x07\x1b]52;c;RA==\x07')
    expect(view.writeClipboard.mock.calls).toEqual([['A'], ['B'], ['D']])
    expect(view.sendInput).not.toHaveBeenCalled()
  })

  it('preserves split OSC openers, UTF-8 and CSI across ordinary bracketed output', async () => {
    view = terminalFixture()
    await view.write('[ok] ')
    await view.write('\x1b[31m中\x1b[0m')
    await view.write('\x1b')
    await view.write(']10;?\x07')
    const c1 = new TextEncoder().encode('[ok] \u009d11;?\u009c')
    await view.handlers.write(c1.subarray(0, 6), true) // split the two-byte OSC introducer
    await view.handlers.write(c1.subarray(6), true)
    await view.write('\x1b]52;c;QQ==\x1b')
    expect(view.writeClipboard).not.toHaveBeenCalled()
    await view.write('\\[done]')
    expect(view.writeClipboard.mock.calls).toEqual([['A']])
    expect(view.sendInput.mock.calls).toEqual([
      ['\x1b]10;rgb:ffff/ffff/ffff\x1b\\'],
      ['\x1b]11;rgb:2828/2c2c/3434\x1b\\']
    ])
    const line = view.terminal.buffer.active.getLine(0)!
    expect(line.translateToString(true)).toBe('[ok] 中[ok] [done]')
    expect(line.getCell(5)?.getFgColor()).toBe(1)
  })

  it('does not complete a historical, cancelled or malformed clipboard frame with live output', async () => {
    view = terminalFixture()
    view.replay(true)
    await view.write('\x1b')
    view.replay(false)
    await view.write(']52;c;QQ==\x07')
    await view.write('\x1b]52;c;Qg==')
    await view.write('\x18[ok]\x07')
    await view.write('\x1b]52;c;Qw==\x1b')
    await view.write('[31m[ok]')
    await view.write('\x1b]52;c;')
    await view.write('RA==\x07')
    expect(view.writeClipboard.mock.calls).toEqual([['D']])
    expect(view.sendInput).not.toHaveBeenCalled()
  })

  it('accepts a split C1 opener only when both bytes are live, even without another C2', async () => {
    view = terminalFixture()
    const c1 = new TextEncoder().encode('\u009d52;c;QQ==\x07')
    view.replay(true)
    await view.handlers.write(c1.subarray(0, 1), true)
    view.replay(false)
    await view.handlers.write(c1.subarray(1), true)
    expect(view.writeClipboard).not.toHaveBeenCalled()
    await view.handlers.write(c1.subarray(0, 1), true)
    await view.handlers.write(c1.subarray(1), true)
    expect(view.writeClipboard.mock.calls).toEqual([['A']])
  })

  it('keeps an ESC followed by controls separate from a later valid frame', async () => {
    view = terminalFixture()
    await view.write(coloredLine + '\x1b\r\n')
    await view.write(']52;c;Qg==\x07\x1b]52;c;Qw==\x07')
    expect(view.writeClipboard.mock.calls).toEqual([['C']])
    expect(view.sendInput).not.toHaveBeenCalled()
  })

  it('consumes clipboard requests without returning any bytes to the PTY', async () => {
    view = terminalFixture()
    for (const payload of ['c;?', 's;?', 'p;?', body('written'), 'c;', 'c;garbage!!']) {
      await view.write('\x1b]52;' + payload + '\x07')
    }
    expect(view.writeClipboard.mock.calls).toEqual([['written']])
    expect(view.unclaimed).not.toHaveBeenCalled()
    expect(view.sendInput).not.toHaveBeenCalled()
    await view.write('\x1b]11;?\x07')
    expect(view.sendInput).toHaveBeenCalledOnce()
  })

  it('decodes only complete live commands from the owning writer', async () => {
    view = terminalFixture()
    const frame = '\x1b]52;' + body('clipboard text') + '\x07'
    const decode = vi.spyOn(globalThis, 'atob')
    await new Promise<void>(resolve => view.terminal.write(frame, resolve))
    view.replay(true)
    await view.write(frame)
    expect(view.unclaimed).not.toHaveBeenCalled()
    expect(decode).not.toHaveBeenCalled()
    expect(view.writeClipboard).not.toHaveBeenCalled()
    view.replay(false)
    await view.write(frame)
    expect(decode).toHaveBeenCalledOnce()
    expect(view.writeClipboard).toHaveBeenCalledExactlyOnceWith('clipboard text')
  })

  it('keeps the clipboard when the payload only contains a UTF-8 signature', async () => {
    view = terminalFixture()
    await view.write('\x1b]52;c;77u/\x07' + '\x1b]52;' + body('\ufeff \n') + '\x07')
    expect(view.writeClipboard.mock.calls).toEqual([[' \n']])
    expect(view.sendInput).not.toHaveBeenCalled()
  })

  it('leaves clipboard registration alone without a writer and keeps the palette available', async () => {
    view = terminalFixture({ clipboard: false })
    await view.write('\x1b]52;c;QQ==\x07\x1b]10;?;?\x07')
    expect(view.unclaimed.mock.calls).toEqual([[52, 'c;QQ==']])
    expect(view.sendInput).toHaveBeenCalledTimes(2)
  })

  it('releases all three handlers and abandons an unfinished action on disposal', async () => {
    view = terminalFixture()
    await view.write('\x1b]52;c;QQ==\x1b')
    view.handlers.dispose()
    await new Promise<void>(resolve => view.terminal.write('\\\x1b]10;?\x07\x1b]11;?\x07\x1b]52;c;QQ==\x07', resolve))
    expect(view.unclaimed.mock.calls).toEqual([[10, '?'], [11, '?'], [52, 'c;QQ==']])
    expect(view.writeClipboard).not.toHaveBeenCalled()
  })

  it.each([false, true])('passes color sets through and consumes queries with Renderer ownership %s', async respondFromRenderer => {
    view = terminalFixture({ respondFromRenderer })
    await view.write('\x1b]10;#ff0000\x07\x1b]11;#0000ff\x07\x1b]10;?\x07')
    expect(view.unclaimed.mock.calls).toEqual([[10, '#ff0000'], [11, '#0000ff']])
    expect(view.sendInput).toHaveBeenCalledTimes(respondFromRenderer ? 1 : 0)
  })
})
