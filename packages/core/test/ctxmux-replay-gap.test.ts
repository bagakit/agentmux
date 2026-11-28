import { describe, expect, it } from 'vitest'
import { classifyReplayGap } from '../src/ctxmux-replay-gap.js'

/**
 * 守的缺陷（#548「高频误报 Earlier scrollback is unavailable：会话健康且可交互」）：
 * adapter 此前只看 `replay.truncated` 就宣布 gap。那个字段是 per-Run 的粘滞标志——daemon 逐出时
 * 置 1 且二进制里没有任何 `replay_truncated = 0`，SDK 也只是原样透传。于是任何逐出过一次的 Run
 * 会永久报缺口，而渲染层一律从 byte 0 attach，那句提示因此永不消失。
 *
 * 每条 it 都写清「把这一支折掉，生产上会怎么坏」，因为这四路各自对着一个不同的真实后果。
 */
describe('classifyReplayGap', () => {
  it('从未逐出过 ⇒ 没有 gap（truncated 是唯一的必要条件）', () => {
    // 折掉这一支（无条件进入区间比较）会让**全新的**、first_available_byte 恒为 0 的 Run
    // 也走进算式；虽然今天 0 <= afterByte 恰好也判 null，但那是巧合而非判据，
    // 且 truncated=false 时 firstAvailableByte 语义上不代表任何丢失。
    expect(classifyReplayGap({
      truncated: false,
      requestedAfterByte: 0,
      firstAvailableByte: 0
    })).toBeNull()
  })

  it('逐出过，但请求游标在保留区之内 ⇒ 没有 gap（这一路正是 #548）', () => {
    // SDK 的收流循环从 max(afterByte, first_available_byte) 开始并要求连续到最新，所以
    // afterByte=8192 >= firstAvailable=4096 时，要的字节一个不少。
    // 把这条判反（或删掉这个比较）就退回 #548：健康会话永久显示「Earlier scrollback is
    // unavailable」、多发一次强制 TUI 重绘、且 screen-evidence 对可交互会话直接抛 OUTPUT_GAP。
    expect(classifyReplayGap({
      truncated: true,
      requestedAfterByte: 8192,
      firstAvailableByte: 4096
    })).toBeNull()
  })

  it('逐出过，请求游标正好等于保留区起点 ⇒ 没有 gap（边界必须含在「够」的一侧）', () => {
    // 把 `>=` 收窄成 `>` 就漏掉这一格：请求 4096、保留自 4096 起，缺的字节数是 0，
    // 但会被报成缺口。恰好等于是最常见的一格——调用方通常拿上次的 firstAvailableByte
    // 当下次的游标（renderer 的 `cursor = result.gap.firstAvailableByte` 就是这么写的），
    // 于是「补读一次」会永远再报一次缺口，形成永不收敛的提示。
    expect(classifyReplayGap({
      truncated: true,
      requestedAfterByte: 4096,
      firstAvailableByte: 4096
    })).toBeNull()
  })

  it('逐出过且请求游标落在保留区之前 ⇒ 报出真实缺失区间', () => {
    // 这是唯一该报的一路：从 0 要，但 daemon 只留到 4096 起——[0, 4096) 永远拿不回来。
    // 折掉它（永远返回 null）会让真的丢了历史的会话一声不响：用户看到一屏排版错乱的
    // TUI 而没有任何解释，且 finishTerminalReplayRecovery 不再补那次重绘。
    expect(classifyReplayGap({
      truncated: true,
      requestedAfterByte: 0,
      firstAvailableByte: 4096
    })).toEqual({ requestedAfterByte: 0, firstAvailableByte: 4096 })
  })
})
