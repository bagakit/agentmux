import { appendFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import type { AgentMuxRunAttachment } from '@agentmux/core'
import { planTerminalRepair } from '../src/renderer/src/lib/terminal-repair'
import {
  TerminalLiveOutputQueue,
  composeTerminalLiveOutputWrite,
  terminalLiveOutputChunk,
  TERMINAL_LIVE_OUTPUT_BACKLOG_BYTES,
  TERMINAL_LIVE_OUTPUT_BATCH_BYTES,
  type TerminalLiveItem,
  type TerminalLiveOutputChunk
} from '@agentmux/client-ui/terminal/live-output'

// ---------------------------------------------------------------------------
// live 输出队列的上界。
//
// 缺陷形状：attach 之后 renderer 的 accept 无条件 push 进 liveOutputQueue，而那个队列**无界**。
// 有界保护只存在于 attach 前的启动缓冲（MAX_PENDING_OUTPUT_EVENTS / _BYTES），进入 live 后就没了。
// 生产者也不可能被拖慢——acknowledger 是纯记账（只校验 cursor ≤ latestOutputBytes），core 全仓无
// pause/resume/credit 调用。
//
// 于是失败模式不是丢字节、也不是硬冻，而是 renderer 堆随「已产出 − 已 parse」近似线性上涨：agent
// `cat` 一个 50MB 文件是几十 MB 尖峰，`yes` 跑几秒能产出数百 MB，够 GC 抖动乃至 OOM。而 scrollback
// 只有 5000 行——这几十上百 MB parse 完立刻被挤出缓冲，纯属为马上滚没的行做无用功。
//
// 所以判据不是「一个字节都不许丢」（那要求 daemon 支持 pause/resume，vendored 二进制换不得），而是
// 「保留量有界、cursor 不倒退、省略如实说出来」。
// ---------------------------------------------------------------------------

function chunk(startByte: number, size: number): TerminalLiveOutputChunk {
  return { dataBytes: new TextEncoder().encode('x'.repeat(size)), startByte, endByte: startByte + size }
}

function totalBytes(chunks: readonly TerminalLiveOutputChunk[]): number {
  return chunks.reduce((sum, item) => sum + (item.endByte - item.startByte), 0)
}

it('retains only unsettled live views across a covering cut, duplicate and delayed snapshots within the same budget', () => {
  const snapshot = (latestOutputBytes: number, resizeRevision: number) =>
    ({ run: { latestOutputBytes }, resizeRevision, terminal: { type: 'basic-vt' } } as AgentMuxRunAttachment)
  const newer = snapshot(14, 2)
  const earlier = snapshot(8, 1)
  const geometry = { size: { cols: 132, rows: 45 }, throughByte: 10, resizeRevision: 2 }
  const pending = chunk(10, 4)
  for (const mode of ['preserve-live', 'replace-covered'] as const) {
    const queue = new TerminalLiveOutputQueue(5)
    queue.admit(chunk(4, 4))
    expect(queue.take().batch).toHaveLength(1) // write still in flight
    queue.admit(geometry)
    queue.admit(pending)
    for (const seed of [earlier, newer, earlier, newer]) queue.admitSnapshot(seed, mode)
    expect(queue.byteLength).toBe(mode === 'preserve-live' ? 4 : 0)
    expect(queue.take().snapshot?.snapshot).toBe(newer)
    if (mode === 'preserve-live') {
      expect(queue.take().resize).toBe(geometry)
      expect(queue.take().batch[0]).toBe(pending)
    }
    expect(queue.length).toBe(0)
    queue.admit(pending)
    queue.admitSnapshot(newer, mode)
    expect(queue.admit(chunk(14, 3))).toBe(mode === 'preserve-live' ? 4 : 0)
    expect(queue.byteLength).toBe(3)
    expect(queue.take().snapshot?.snapshot).toBe(newer)
    expect(queue.take().batch).toEqual([chunk(14, 3)])
  }
})

it('trims duplicate source bytes before projecting only query ends in the selected live interval', () => {
  const raw = chunkOf(10, 'ABCDxyz')
  const marked = { ...raw, queryEndBytes: [11, 13, 14] }
  const original = raw.dataBytes.slice()
  const queue = new TerminalLiveOutputQueue()
  queue.admit(marked)
  const first = queue.take(3).batch
  expect(composeTerminalLiveOutputWrite(first, 11).dataBytes).toEqual(Uint8Array.of(66, 24))
  const remaining = queue.take().batch
  expect(composeTerminalLiveOutputWrite(remaining, 13, 14).dataBytes).toEqual(Uint8Array.of(24))
  const suffix = composeTerminalLiveOutputWrite([marked, marked], 14)
  expect(suffix.dataBytes.buffer).toBe(raw.dataBytes.buffer)
  expect(suffix.dataBytes).toEqual(new TextEncoder().encode('xyz'))
  expect(suffix).toMatchObject({ cursor: 17, gap: false })
  expect(raw.dataBytes).toEqual(original)
})

it('projects mixed edits in original half-open intervals, including every queue and repair split', () => {
  const start = 10
  const raw = chunkOf(start, 'A\x1b\\n\x07B\x1b\\cZ')
  const marked = { ...raw, queryEndBytes: [14, 19], cancelBytes: [11, 14, 16] }
  const displayed = ['A', '\x18\x1b', '\\', '\x18', '\x18', 'B', '\x18\x1b', '\\', '\x18', 'Z']
  const original = raw.dataBytes.slice()
  for (let cut = 1; cut < displayed.length; cut++) {
    const queue = new TerminalLiveOutputQueue()
    queue.admit(marked)
    const first = composeTerminalLiveOutputWrite(queue.take(cut).batch, start)
    expect(first.cursor).toBe(start + cut)
    expect(queue.byteLength).toBe(displayed.length - cut)
    const rest = composeTerminalLiveOutputWrite([...queue.take().batch, marked], first.cursor)
    expect(rest.cursor).toBe(raw.endByte)
    expect(Buffer.concat([first.dataBytes, rest.dataBytes]).toString()).toBe(displayed.join(''))

    queue.admit(marked)
    const spans = planTerminalRepair(queue, start, raw.endByte)
    const parts = [...spans([chunkOf(start, '.'.repeat(cut)), chunkOf(start + cut, '.'.repeat(displayed.length - cut))], start)]
    expect(parts.flatMap(group => group.parts.map(part => [part.endByte, new TextDecoder().decode(part.dataBytes)]))).toEqual([
      [start + cut, displayed.slice(0, cut).join('')], [raw.endByte, displayed.slice(cut).join('')]
    ])
  }
  expect(raw.dataBytes).toEqual(original)
})

it.each([16, 16384])('borrows the unmarked overlap suffix without walking %i preceding string edits', count => {
  const raw = chunkOf(0, '\x07'.repeat(count) + 'tail\x1b\\')
  let reads = 0
  const cancelBytes = new Proxy([...Array.from({ length: count }, (_, i) => i), count + 4], {
    get(target, key, receiver) {
      if (key !== 'length') reads++
      return Reflect.get(target, key, receiver)
    }
  })
  const marked = { ...raw, queryEndBytes: [], cancelBytes }
  const suffix = composeTerminalLiveOutputWrite([marked, marked], count, count + 4)
  expect(suffix.dataBytes.buffer).toBe(raw.dataBytes.buffer)
  expect(new TextDecoder().decode(suffix.dataBytes)).toBe('tail')
  expect(reads).toBeLessThan(24)
  const last = composeTerminalLiveOutputWrite([marked], suffix.cursor)
  expect(last.dataBytes).toEqual(Uint8Array.of(24, 27, 92))
  expect(last.cursor).toBe(raw.endByte)
})

it('uses the same original completion positions across a repair cut without marking history', () => {
  const queue = new TerminalLiveOutputQueue()
  queue.admit({ ...chunkOf(0, 'ABCDEFG'), queryEndBytes: [2, 4, 6] })
  const spans = planTerminalRepair(queue, 2, 7)
  const parts = [...spans([chunkOf(0, 'abcd'), chunkOf(4, 'efg')], 0)]
  expect(parts.map(group => Boolean(group.live))).toEqual([false, true])
  expect(parts.map(group => group.parts.map(part => new TextDecoder().decode(part.dataBytes)))).toEqual([
    ['ab'], ['C\x18', 'E\x18G']
  ])
})

it('orders late overlapping live ranges across a resize and keeps the failed prefix historical', () => {
  const queue = new TerminalLiveOutputQueue()
  queue.admit(chunkOf(8, 'IJK'))
  queue.admit(chunkOf(3, 'DEFGHI'))
  queue.admit(chunkOf(8, 'IJK'))
  const spans = planTerminalRepair(queue, 5, 12)
  const first = [...spans([chunkOf(0, 'abcdefg')], 0)]
  const second = [...spans([chunkOf(7, 'hijkl')], 7)]
  expect([...first, ...second].map(group => [!!group.live, Buffer.concat(group.parts.map(part => part.dataBytes)).toString()])).toEqual([
    [false, 'abcde'], [true, 'FG'], [true, 'HIJK'], [false, 'l']
  ])
})

it('leaves a gap at the head of the next parser batch while joining contiguous bytes', () => {
  const pending = new TerminalLiveOutputQueue()
  const before = [chunk(0, 2), chunk(2, 3)]
  const after = [chunk(7, 1), chunk(8, 4)]
  for (const part of [...before, ...after]) pending.admit(part)
  expect(pending.take().batch).toEqual(before)
  expect(pending.byteLength).toBe(5)
  expect(pending.take().batch).toEqual(after)
  expect(pending.length).toBe(0)
})

/** 把一串块逐个喂进去，模拟真实的逐事件入队。 */
function admitAll(
  sizes: readonly number[],
  maxBytes: number
): { queue: TerminalLiveOutputChunk[]; droppedBytes: number } {
  const pending = new TerminalLiveOutputQueue(maxBytes)
  let droppedBytes = 0
  let nextByte = 0
  for (const size of sizes) {
    droppedBytes += pending.admit(chunk(nextByte, size))
    nextByte += size
  }
  return { queue: [...pending] as TerminalLiveOutputChunk[], droppedBytes }
}

describe('live 输出积压的上界', () => {
  it.each([512, 16_384])('keeps %i short packets within the copy and parser budgets', count => {
    const size = 51
    const original = Uint8Array.from({ length: count * size }, (_, i) => i % 251)
    const queue = new TerminalLiveOutputQueue()
    let dropped = 0, peak = 0, cursor = 0
    const copied = vi.spyOn(Uint8Array.prototype, 'set')
    const copiedBytes = () => copied.mock.calls.reduce((sum, [data]) => sum + data.length, 0)
    try {
      for (let startByte = 0; startByte < original.length; startByte += size) {
        const endByte = startByte + size
        dropped += queue.admit({ startByte, endByte, dataBytes: original.slice(startByte, endByte), queryEndBytes: [] })
        peak = Math.max(peak, queue.length)
      }
      expect({ dropped, retained: queue.byteLength, peak }).toEqual({
        dropped: 0, retained: original.length, peak: Math.min(count, 4096)
      })
      const packed = copiedBytes()
      expect(packed).toBeLessThanOrEqual(count <= 4096 ? 0 : original.length)
      for (const item of queue) {
        if ('dataBytes' in item && item.dataBytes.length > size) expect(item.dataBytes.length).toBeLessThanOrEqual(TERMINAL_LIVE_OUTPUT_BATCH_BYTES)
      }
      while (queue.length) {
        const write = composeTerminalLiveOutputWrite(queue.take().batch, cursor)
        expect(write.gap).toBe(false)
        expect(write.dataBytes.length).toBeLessThanOrEqual(TERMINAL_LIVE_OUTPUT_BATCH_BYTES)
        expect(Buffer.compare(write.dataBytes, original.subarray(cursor, write.cursor))).toBe(0)
        cursor = write.cursor
        expect(queue.byteLength).toBe(original.length - cursor)
      }
      expect(cursor).toBe(original.length)
      expect(copiedBytes() - packed).toBeLessThanOrEqual(original.length)
    } finally { copied.mockRestore() }
  })

  it('never repacks preserved live bytes or evicts a whole packed batch for a small byte overflow', () => {
    const count = 8193, limit = count + 7
    const original = Uint8Array.from({ length: count + 16 }, (_, i) => i % 251)
    const queue = new TerminalLiveOutputQueue(limit)
    const snapshot = { run: { latestOutputBytes: count }, resizeRevision: 1, terminal: { type: 'basic-vt' } } as AgentMuxRunAttachment
    let copiedBytes = 0
    const copied = vi.spyOn(Uint8Array.prototype, 'set')
    try {
      for (let i = 0; i < count; i++) {
        queue.admit({ startByte: i, endByte: i + 1, dataBytes: original.slice(i, i + 1), queryEndBytes: [] })
        if (i === 4096 || i === 7000) queue.admitSnapshot(snapshot, 'preserve-live')
      }
      copiedBytes = copied.mock.calls.reduce((sum, [data]) => sum + data.length, 0)
    } finally { copied.mockRestore() }
    expect(copiedBytes).toBeLessThanOrEqual(count)
    expect(queue.admit({ startByte: count, endByte: original.length, dataBytes: original.slice(count), queryEndBytes: [] })).toBe(9)
    expect(queue.byteLength).toBe(limit)
    expect(queue.take().snapshot?.snapshot).toBe(snapshot)
    const suffix = composeTerminalLiveOutputWrite(queue.take().batch, 9)
    expect(suffix).toMatchObject({ cursor: original.length, gap: false })
    expect(Buffer.compare(suffix.dataBytes, original.subarray(9))).toBe(0)
    expect(queue.length).toBe(0)
  })

  it('keeps the byte limit when the 4097th packet also crosses that limit', () => {
    const queue = new TerminalLiveOutputQueue(4096)
    for (let i = 0; i < 4096; i++) queue.admit({ ...chunk(i, 1), queryEndBytes: [] })
    expect(queue.admit({ ...chunk(4096, 1), queryEndBytes: [] })).toBe(1)
    expect(queue.byteLength).toBe(4096)
    expect(queue.take().batch[0]?.startByte).toBe(1)
  })

  it('respects original boundaries and Native ownership when looking for a safe run under pressure', () => {
    const plain = (startByte: number, profile: 'native_dsr_da' | 'xterm_sixel_identity' = 'native_dsr_da') =>
      terminalLiveOutputChunk({
        dataBytes: Uint8Array.of(startByte),
        evidence: { source: 'terminal-output', observedAt: 1, outputByteRange: { startByte, endByte: startByte + 1 } },
        terminalReplies: { profile, queryEndBytes: [] }
      })
    const barrier: TerminalLiveItem[] = [
      plain(0), { size: { cols: 81, rows: 24 }, throughByte: 1, resizeRevision: 1 }, plain(1),
      plain(3), plain(3), plain(4, 'xterm_sixel_identity'), plain(5),
      { ...plain(6), queryEndBytes: [7] }, plain(7), { ...plain(8), cancelBytes: [8] }, plain(9),
      chunk(10, 1), plain(11), { ...chunk(12, 1), unclassifiedNativeReplies: 'native_dsr_da' }, plain(13),
      { type: 'snapshot', snapshot: { terminal: { type: 'unknown' } } as AgentMuxRunAttachment }, plain(14),
      { ...chunk(15, 1), queryEndBytes: [] }, chunk(16, 1), { ...chunk(17, 1), queryEndBytes: [] },
      { ...chunk(18, 1), queryEndBytes: [], unclassifiedNativeReplies: 'native_dsr_da' }
    ]
    const queue = new TerminalLiveOutputQueue()
    for (const item of barrier) queue.admit(item)
    for (let i = 0; i < 4098 - barrier.length; i++) queue.admit(plain(20 + i))
    const retained = [...queue]
    expect(queue.length).toBeLessThanOrEqual(4096 + 1) // snapshot has a separate bound
    for (const [index, item] of barrier.entries()) expect(retained[index]).toBe(item)
    expect(retained[barrier.length]).toMatchObject({ startByte: 20, queryEndBytes: [] })
  })

  it('does not rescan the backlog on each overflow with no mergeable neighbours', () => {
    const queue = new TerminalLiveOutputQueue()
    const count = 8192
    let reads = 0, dropped = 0
    for (let i = 0; i < count; i++) {
      dropped += queue.admit({
        dataBytes: Uint8Array.of(i), queryEndBytes: [],
        get startByte() { reads++; return i * 2 },
        get endByte() { reads++; return i * 2 + 1 }
      })
    }
    expect(reads).toBeLessThanOrEqual(count * 10)
    expect(queue.length).toBe(4096)
    expect(dropped).toBe(count - queue.byteLength)
    expect([...queue].at(-1)).toMatchObject({ endByte: count * 2 - 1 })
  })

  it('积压不超过上限——退回无界 push 时这条红', () => {
    const { queue } = admitAll(Array.from({ length: 40 }, () => 100), 1_000)
    // 先证队列真的非空（否则「0 ≤ 上限」是在空队列上恒真）。
    expect(queue.length).toBeGreaterThan(0)
    expect(totalBytes(queue)).toBeLessThanOrEqual(1_000)
  })

  it('丢的是队头，留下的是最新的字节——丢队尾会让终端停在过去', () => {
    // 队尾是用户正在看的那一屏。判据钉「最后一块还在」，而不只是「数量变少了」：把 shift 改成 pop
    // 时数量照旧减少，这条才认得出。
    const { queue } = admitAll([400, 400, 400, 400], 1_000)
    expect(queue.at(-1)).toMatchObject({ startByte: 1_200, endByte: 1_600 })
    expect(queue.some((item) => item.startByte === 0)).toBe(false)
  })

  it('留下的那截内部连续——这是「恰好一条省略告示」的来源', () => {
    // drain 是按「这一块的 startByte 对不上 cursor」返回缺口信号的。只要留下的部分内部连续，无论
    // 丢了多少次、多少块，都只有队头那一处不连续，也就只触发一次重绘请求。若改成从中间挖掉一段，
    // 这条会红，而用户会看到一屏里散落多个缺口状态。
    const { queue } = admitAll(Array.from({ length: 30 }, () => 200), 1_000)
    for (let index = 1; index < queue.length; index += 1) {
      expect(queue[index]!.startByte, '第 ' + index + ' 块与前一块之间出现了空洞').toBe(
        queue[index - 1]!.endByte
      )
    }
  })

  it('永不清空：至少留住刚收到的那一块', () => {
    // 上限比单块还小的极端情形。清空等于这一刻的终端什么都不显示，且 cursor 再也追不上产出。
    const pending = new TerminalLiveOutputQueue(100)
    pending.admit(chunk(0, 5_000))
    expect([...pending]).toEqual([chunk(0, 5_000)])
  })

  it('没超上限时一块都不丢——不许平时就悄悄扔字节', () => {
    // 反向那一侧。若实现无条件丢队头（或上限写成 0），上面几条仍绿而用户在**正常**输出下就开始
    // 看到省略告示。
    const { queue, droppedBytes } = admitAll([100, 100, 100], 1_000)
    expect(droppedBytes).toBe(0)
    expect(queue).toHaveLength(3)
    expect(totalBytes(queue)).toBe(300)
  })

  it('丢了多少字节如实报出来——调用方要靠它判断该不该说省略', () => {
    const { droppedBytes } = admitAll([600, 600, 600], 1_000)
    expect(droppedBytes).toBeGreaterThan(0)
  })

  it('bounds ordinary item count while preserving its required geometry and the newest raw byte', () => {
    const queue = new TerminalLiveOutputQueue()
    const geometry = {size:{cols:132,rows:45},throughByte:0,resizeRevision:1}
    queue.admit(geometry)
    for(let i=0;i<5000;i++) queue.admit(chunk(i,1))
    const retained=[...queue]
    expect(retained).toHaveLength(4096)
    expect(retained[0]).toEqual(geometry)
    expect(retained.at(-1)).toEqual(chunk(4999,1))
    expect(retained[1]).toEqual(chunk(905,1))
  })

  it('默认上限是个真数字，且远大于一屏、远小于会抖动的量级', () => {
    // 不钉死具体值（那会让调参变成改测试），只钉它落在合理区间：小于 256KiB 会在正常输出下就截断，
    // 大于 32MiB 就回到了本缺陷要治的那个量级。
    expect(TERMINAL_LIVE_OUTPUT_BACKLOG_BYTES).toBeGreaterThan(256 * 1024)
    expect(TERMINAL_LIVE_OUTPUT_BACKLOG_BYTES).toBeLessThan(32 * 1024 * 1024)
  })

  it('裁剪不破坏取批：取出的前缀仍是原顺序', () => {
    // 两个纯函数要能串起来用。admit 之后 take 出来的第一块必须就是队头，否则终端会乱序。
    const { queue } = admitAll(Array.from({ length: 20 }, () => 300), 2_000)
    const pending = new TerminalLiveOutputQueue()
    queue.forEach(item => pending.admit(item))
    const taken = pending.take(700)
    expect(taken.batch[0]).toEqual(queue[0])
    const all = [...taken.batch, ...pending] as TerminalLiveOutputChunk[]
    expect(Buffer.concat(all.map(item => item.dataBytes))).toEqual(Buffer.concat(queue.map(item => item.dataBytes)))
    expect(all[0]!.startByte).toBe(queue[0]!.startByte)
    expect(all.at(-1)!.endByte).toBe(queue.at(-1)!.endByte)
    for (let i = 1; i < all.length; i++) expect(all[i]!.startByte).toBe(all[i - 1]!.endByte)
    expect(totalBytes(taken.batch)).toBe(700)
  })
})

// ---------------------------------------------------------------------------
// 重叠三分。
//
// 队列里的块与「已经写进 xterm 的字节」（cursor）可以有三种关系，各要不同处理：
// 整块已有 / **部分**已有 / 真的缺了一段。中间那一支此前不存在，于是落进了「起点对不上就报缺」
// 的分支：明明一个字节没少，终端上却多出一条 earlier bytes are unavailable，而且 cursor 之前
// 那截被**重写一遍**（屏幕上出现重复内容）。
//
// 这种块在回放交接处必然产生：attach 后 cursor 被设成回放的末字节，随后 attach 前缓冲的 pending
// 事件才被补送——它们的起点就在那之前。CLI 侧（core 的 session-output-follow）一直是三分的，
// 两边只有一边对就是不对称。
// ---------------------------------------------------------------------------

function chunkOf(startByte: number, data: string): TerminalLiveOutputChunk {
  return { dataBytes: new TextEncoder().encode(data), startByte, endByte: startByte + Buffer.byteLength(data, 'utf8') }
}

describe('已写过的字节不重写，没缺的段不报缺', () => {
  it('部分重叠只写 cursor 之后那截，且不发告示', () => {
    // 回放写到第 6 字节；补送上来的那块从 0 开始、盖过 6。
    const composed = composeTerminalLiveOutputWrite([chunkOf(0, 'abcdefGHI')], 6)
    expect(new TextDecoder().decode(composed.dataBytes), 'cursor 之前的字节被重写了一遍').toBe('GHI')
    expect(composed.gap, '没缺字节却报了缺').toBe(false)
    expect(composed.cursor).toBe(9)
  })

  it('整块已有则整块跳过，且 cursor 不倒退', () => {
    const composed = composeTerminalLiveOutputWrite([chunkOf(0, 'abcdef')], 6)
    expect(new TextDecoder().decode(composed.dataBytes)).toBe('')
    expect(composed.cursor).toBe(6)
  })

  it('真缺一段只返回一次结构化缺口信号，数据本身保持干净', () => {
    // 队头起点在 cursor 之后 = 中间那段真的没有了，必须说。
    const composed = composeTerminalLiveOutputWrite([chunkOf(10, 'xyz'), chunkOf(13, 'w')], 6)
    expect(new TextDecoder().decode(composed.dataBytes)).toBe('xyzw')
    expect(composed.gap).toBe(true)
    expect(composed.cursor).toBe(14)
  })

  it('按字节裁剪，不是按字符——非 ASCII 输出上按字符切会错位', () => {
    // '中' 是 3 字节。cursor 停在 3 时正确结果是 '文'，按 String.slice(3) 会得到空串。
    const composed = composeTerminalLiveOutputWrite([chunkOf(0, '中文')], 3)
    expect(new TextDecoder().decode(composed.dataBytes)).toBe('文')
    expect(composed.cursor).toBe(6)
  })

  it('keeps an overlap suffix beginning inside UTF-8 as the original continuation bytes', () => {
    const composed = composeTerminalLiveOutputWrite([chunkOf(0, '中文')], 1)
    expect(composed.dataBytes).toEqual(new TextEncoder().encode('中文').subarray(1))
    expect(composed.dataBytes[0]).toBe(0xb8)
    expect(composed.cursor).toBe(6)
    expect(composed.gap).toBe(false)
  })

  it('一批里三种关系混在一起时各按各的处理', () => {
    const composed = composeTerminalLiveOutputWrite(
      [chunkOf(0, 'aaa'), chunkOf(3, 'bbCC'), chunkOf(20, 'zz')],
      5
    )
    // 第一块整块已有；第二块部分已有（写 'CC'，不报缺）；第三块真缺一段（报缺）。
    expect(new TextDecoder().decode(composed.dataBytes)).toBe('CCzz')
    expect(composed.gap).toBe(true)
    expect(composed.cursor).toBe(22)
  })

  it('缺口信号不会把诊断文字或控制字节写进 xterm', () => {
    const composed = composeTerminalLiveOutputWrite([chunkOf(10, 'xyz')], 6)
    expect(new TextDecoder().decode(composed.dataBytes)).toBe('xyz')
    expect(new TextDecoder().decode(composed.dataBytes)).not.toContain('Output sequence gap')
    expect(new TextDecoder().decode(composed.dataBytes)).not.toContain(String.fromCharCode(27))
    expect(composed.gap).toBe(true)
  })
})

it('does not allocate merge payloads for repeated single original live spans', () => {
  const backing = new Uint8Array(65540), original = backing.subarray(2, 65538)
  original.fill(0x78)
  const before = original.slice(), copied = vi.spyOn(Uint8Array.prototype, 'set')
  let reused = true, copiedBytes = 0
  try {
    for (let index = 0; index < 128; index++) {
      const startByte = index * original.byteLength
      const result = composeTerminalLiveOutputWrite([{ dataBytes: original, startByte, endByte: startByte + original.byteLength }], startByte)
      reused &&= result.dataBytes === original
      expect(result.cursor).toBe(startByte + original.byteLength)
      expect(result.gap).toBe(false)
    }
    copiedBytes = copied.mock.calls.reduce((sum, [data]) => sum + data.length, 0)
  } finally { copied.mockRestore() }
  const sample = { writes: 128, bytesPerWrite: original.byteLength, copiedBytes, reused }
  if (process.env.AGENTMUX_TERMINAL_COPY_SAMPLE) appendFileSync(process.env.AGENTMUX_TERMINAL_COPY_SAMPLE, JSON.stringify(sample) + '\n')
  expect(copiedBytes, 'Single source spans must not allocate a merged payload').toBe(0)
  expect(reused).toBe(true)
  expect(original).toEqual(before)
})

it('reuses the exact original overlap suffix while still merging distinct live spans', () => {
  const source = chunkOf(0, 'abcdefGHI')
  const suffix = composeTerminalLiveOutputWrite([chunkOf(0, 'abc'), source, chunkOf(0, 'abc')], 6)
  expect(suffix.dataBytes.buffer).toBe(source.dataBytes.buffer)
  expect(suffix.dataBytes.byteOffset).toBe(source.dataBytes.byteOffset + 6)
  expect(new TextDecoder().decode(suffix.dataBytes)).toBe('GHI')
  expect(suffix).toMatchObject({ cursor: 9, gap: false })
  const next = chunkOf(9, 'JK')
  const merged = composeTerminalLiveOutputWrite([source, next], 6)
  expect(new TextDecoder().decode(merged.dataBytes)).toBe('GHIJK')
  expect(merged.dataBytes.buffer).not.toBe(source.dataBytes.buffer)
  expect(merged.dataBytes.buffer).not.toBe(next.dataBytes.buffer)
  expect(new TextDecoder().decode(source.dataBytes)).toBe('abcdefGHI')
  expect(merged).toMatchObject({ cursor: 11, gap: false })
})
