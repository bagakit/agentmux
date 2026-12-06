import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { healRef, ledgerFromSnapshot } from '@agentmux/browser/page'
import { BrowserRefLedgerStore, BrowserRefLedgerUnavailableError, MAX_TRACKED_BROWSERS } from '@agentmux/browser/operations'
import { createBrowserPageDispatch } from '@agentmux/browser/page'
import { BrowserLocalRecoveryFailure } from '../src/main/browser-local-recovery.js'
import { nativeInputDouble } from './browser-native-input-double.js'
import type { BrowserCdpSession } from '../src/main/browser-cdp-session.js'
import type { BrowserPageSnapshot } from '../src/main/../shared/contracts.js'

/**
 * ref 账本的判据，三件事：**跨重启还认得出、认错了要说、认不出不许乱认**。
 *
 * 为什么这条测试必须存在，而不是靠「ref 解不开就报错」兜底：ref 是按走查顺序现编的，每张快照都从
 * `@e1` 重新数。所以上一轮的 `@e3` 在这一轮的新快照里**照样存在、照样解得开**——它只是指着另一个
 * 元素。整条路上没有一处报错，Agent 收到的是一次干净的成功。这类静默错点是这份实现要挡的东西，
 * 也是这些断言真正在守的东西。
 */

function node(ref: string, role: string, name: string, backendNodeId: number): BrowserPageSnapshot['nodes'][number] {
  return { ref, role, name, backendNodeId, depth: 0 }
}

function snapshotOf(
  nodes: BrowserPageSnapshot['nodes'],
  url = 'https://example.invalid/'
): BrowserPageSnapshot {
  return { url, title: 'Example', navigationId: 'nav-1', nodes, missingFrames: [] }
}

async function temporaryLedgerStore() {
  const directory = await mkdtemp(join(tmpdir(), 'agentmux-ref-dispatch-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  return new BrowserRefLedgerStore(join(directory, 'l.json'))
}

describe('账本记的是内容身份，不是 backendNodeId', () => {
  it('重启之后 backendNodeId 全变了，ref 仍然认得回来', () => {
    // 这才是「跨重启」的实质：重启之后 CDP 会重新编号，旧的 backendNodeId 一个都不作数。
    const before = snapshotOf([node('@e1', 'button', 'Save', 11), node('@e2', 'link', 'Docs', 12)])
    const ledger = ledgerFromSnapshot(before)
    expect(ledger.entries, '账本是空的——下面几条都在对空气生效').not.toHaveLength(0)

    const after = snapshotOf([node('@e1', 'link', 'Docs', 88), node('@e2', 'button', 'Save', 99)])
    const healed = healRef(ledger, '@e1', after)

    expect(healed.healed, `没认出来：${healed.healed ? '' : healed.reason}`).toBe(true)
    // 顺序都换了，所以这条同时证明它认的是内容不是位置——按位置认会拿到 Docs。
    expect(healed.healed && healed.node.name, '认成了另一个元素').toBe('Save')
    expect(healed.healed && healed.node.backendNodeId, '拿的还是旧编号——那个解不开').toBe(99)
  })

  it('认出来了也要说这次是自愈的，以及它可能认错', () => {
    // 静默自愈比不自愈更糟：Agent 收到一次干净的成功，而它作用在什么上其实没人知道。
    const ledger = ledgerFromSnapshot(snapshotOf([node('@e1', 'button', 'Save', 11)]))
    const healed = healRef(ledger, '@e1', snapshotOf([node('@e1', 'button', 'Save', 99)]))

    expect(healed.healed).toBe(true)
    expect(healed.healed && healed.note, '自愈了却没说——上层无从判断要不要信这次结果')
      .toMatch(/different element that looks the same/)
  })

  it('同名元素有好几个时按第几个认，不是见到第一个就算', () => {
    // 分页那种「一排全是 Next」的页面，认第一个等于每次都点回第一页。
    const before = snapshotOf([
      node('@e1', 'button', 'Next', 11),
      node('@e2', 'button', 'Next', 12),
      node('@e3', 'button', 'Next', 13)
    ])
    const ledger = ledgerFromSnapshot(before)
    const after = snapshotOf([
      node('@e1', 'button', 'Next', 71),
      node('@e2', 'button', 'Next', 72),
      node('@e3', 'button', 'Next', 73)
    ])

    const healed = healRef(ledger, '@e2', after)

    expect(healed.healed && healed.node.backendNodeId, '同名元素认错了第几个').toBe(72)
  })

  it('第几个那一个没了、只能退而求其次时，把这一点也说出来', () => {
    const ledger = ledgerFromSnapshot(snapshotOf([
      node('@e1', 'button', 'Next', 11),
      node('@e2', 'button', 'Next', 12)
    ]))
    // 只剩一个 Next 了：#2 不存在，退回 #1。这次匹配比记账时更弱，不说等于谎报同等可信。
    const healed = healRef(ledger, '@e2', snapshotOf([node('@e1', 'button', 'Next', 71)]))

    expect(healed.healed).toBe(true)
    expect(healed.healed && healed.note, '降级匹配没被说出来，跟精确命中长得一模一样')
      .toMatch(/#2 match is gone/)
  })

  it('序号没了、剩下好几个长得一样的时候，一个都不认，什么也不做', () => {
    // 一排三个 Next，记的是第 3 个；现在只剩两个。哪个都可能是它，也都可能不是。
    const ledger = ledgerFromSnapshot(snapshotOf([
      node('@e1', 'button', 'Next', 11),
      node('@e2', 'button', 'Next', 12),
      node('@e3', 'button', 'Next', 13)
    ]))
    const healed = healRef(ledger, '@e3', snapshotOf([node('@e1', 'button', 'Next', 71), node('@e2', 'button', 'Next', 72)]))

    expect(healed.healed, '在好几个同名元素里随手挑了一个').toBe(false)
    expect(!healed.healed && healed.reason).toMatch(/2 others look the same, so nothing was done/)
  })

  it('地址变了就是真作废，不许在另一个页面上按名字乱认', () => {
    // 两个页面各有一个「Save」是极常见的。跨页面认名字，就是在另一个页面上点了一个同名按钮。
    const ledger = ledgerFromSnapshot(snapshotOf([node('@e1', 'button', 'Save', 11)]))
    const healed = healRef(ledger, '@e1', snapshotOf([node('@e1', 'button', 'Save', 99)], 'https://other.invalid/'))

    expect(healed.healed, '换了页面还照样认——这一点会点中另一个页面的同名按钮').toBe(false)
    expect(!healed.healed && healed.reason).toMatch(/other\.invalid/)
  })

  it('页面上真没有对得上的东西，就明说没有', () => {
    const ledger = ledgerFromSnapshot(snapshotOf([node('@e1', 'button', 'Save', 11)]))
    const healed = healRef(ledger, '@e1', snapshotOf([node('@e1', 'button', 'Cancel', 99)]))

    expect(healed.healed, '硬认了一个不相干的元素').toBe(false)
    expect(!healed.healed && healed.reason).toMatch(/Take a new snapshot/)
  })

  it('解不回 DOM 的节点（地标、纯文本）不许被当成匹配结果', () => {
    // 它们的 backendNodeId 是 0，认给 Agent 就是一个永远失败的把手。
    const ledger = ledgerFromSnapshot(snapshotOf([node('@e1', 'button', 'Save', 11)]))
    const healed = healRef(ledger, '@e1', snapshotOf([node('', 'button', 'Save', 0)]))

    expect(healed.healed, '认了一个解不回 DOM 的节点').toBe(false)
  })
})

describe('账本落盘：重启之后读得回来，读坏了不许把应用挡住', () => {
  let root = ''
  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'agentmux-ref-ledger-')) })
  afterEach(async () => { await rm(root, { recursive: true, force: true }) })

  function storePath(): string { return join(root, 'browser-ref-ledger.json') }

  it('写了再用一个全新的 store 读——这才是「跨重启」', async () => {
    const ledger = ledgerFromSnapshot(snapshotOf([node('@e1', 'button', 'Save', 11)]))
    await new BrowserRefLedgerStore(storePath()).write('b1', ledger)

    // 同一个实例读会命中它自己的内存缓存，那证明不了任何事。
    const reloaded = await new BrowserRefLedgerStore(storePath()).read('b1')

    expect(reloaded, '重启之后账本没了').toEqual(ledger)
  })

  it('别的 Browser 的账本不会被这一次写覆盖掉', async () => {
    const store = new BrowserRefLedgerStore(storePath())
    await store.write('b1', ledgerFromSnapshot(snapshotOf([node('@e1', 'button', 'A', 1)])))
    await store.write('b2', ledgerFromSnapshot(snapshotOf([node('@e1', 'button', 'B', 2)])))

    const fresh = new BrowserRefLedgerStore(storePath())
    expect((await fresh.read('b1'))?.entries[0]?.name, 'b2 的写把 b1 冲掉了').toBe('A')
    expect((await fresh.read('b2'))?.entries[0]?.name).toBe('B')
  })

  it('写入前失败时保留本轮观察和历史身份，下一轮的同序号不能接管本轮 ref', async () => {
    const directory = join(root, 'store'), backup = join(root, 'backup'), path = join(directory, 'refs.json')
    const store = new BrowserRefLedgerStore(path)
    const earlier = ledgerFromSnapshot(snapshotOf([node('@e7', 'button', 'Save', 11)]))
    await store.write('b1', earlier)
    const warnings: string[] = [], notes: string[] = []
    const program = (name: string) => createBrowserPageDispatch({
      session: fakeSession(() => axTree({ id: 92, role: 'button', name })),
      pageInfo: () => ({ url: earlier.url, title: 'Example', navigationId: 'nav-1' }),
      gotoUrl: async () => {}, captureScreenshot: async () => ({}),
      readLedger: () => store.read('b1'), writeLedger: ledger => store.write('b1', ledger),
      ledgerWarning: text => warnings.push(text), note: text => notes.push(text)
    })
    await rename(directory, backup)
    await writeFile(directory, 'storage temporarily unavailable')
    const first = program('Save')
    const text = await first('snapshotText', []) as string
    const local = text.match(/@e\d+/)?.[0]
    expect(local).toBeDefined()
    await expect(first('click', [local])).resolves.toBeUndefined()
    await expect(first('click', ['@e8'])).rejects.toThrow(/snapshot/)
    const hit = await first('waitForElement', ['Save', 0]) as BrowserPageSnapshot
    const latest = hit.nodes[0]!.ref
    expect(latest).not.toBe(local)
    await expect(first('click', [local])).rejects.toThrow(/snapshot/)
    await expect(first('click', [latest])).resolves.toBeUndefined()
    expect(notes).toEqual([])
    await first('click', ['@e7'])
    expect(notes).toEqual([expect.stringMatching(/appearance, not identity/)])
    expect(warnings).toEqual(Array(2).fill(expect.stringMatching(/not replaced.*retry snapshot/i)))

    await rm(directory)
    await rename(backup, directory)
    expect(await new BrowserRefLedgerStore(path).read('b1')).toEqual(earlier)
    const second = program('Cancel')
    const fresh = await second('snapshot', []) as BrowserPageSnapshot
    expect(fresh.nodes[0]).toMatchObject({ ref: '@e8', name: 'Cancel' })
    for (const stale of [local, latest]) await expect(second('click', [stale])).rejects.toThrow(/snapshot/)
    await expect(second('click', ['@e8'])).resolves.toBeUndefined()
    expect(await new BrowserRefLedgerStore(path).read('b1')).toEqual(ledgerFromSnapshot(fresh))
  })

  it('增量写入未确认时沿用原程序的历史身份，重试对比本轮实际交付的增量', async () => {
    const store = new BrowserRefLedgerStore(storePath())
    const earlier = ledgerFromSnapshot(snapshotOf([node('@e7', 'button', 'Save', 11)]))
    await store.write('b1', earlier)
    let label = 'Cancel'
    const readLedger = vi.fn(() => store.read('b1')), warning = vi.fn(), note = vi.fn()
    const writeLedger = vi.fn((ledger: typeof earlier) => store.write('b1', ledger))
    const dispatch = createBrowserPageDispatch({
      session: fakeSession(() => axTree({ id: 92, role: 'button', name: 'Save' }, { id: 93, role: 'button', name: label })),
      pageInfo: () => ({ url: earlier.url, title: 'Example', navigationId: 'nav-1' }),
      gotoUrl: async () => {}, captureScreenshot: async () => ({}),
      readLedger, writeLedger, ledgerWarning: warning, note
    })
    const first = await dispatch('snapshot', []) as BrowserPageSnapshot
    writeLedger.mockRejectedValueOnce(new BrowserRefLedgerUnavailableError('unknown'))
    label = 'Review'
    const delta = await dispatch('snapshot', [{ changes: true }]) as BrowserPageSnapshot
    expect(delta.nodes).toMatchObject([{ name: 'Review' }])
    expect(warning).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/unknown.*retry snapshot/i))
    await expect(dispatch('click', [delta.nodes[0]!.ref])).resolves.toBeUndefined()
    await expect(dispatch('click', [first.nodes[0]!.ref])).rejects.toThrow(/superseded/)
    await expect(dispatch('click', ['@e7'])).resolves.toBeUndefined()
    expect(note).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/appearance, not identity/))
    expect(readLedger).toHaveBeenCalledTimes(1)
    await expect(dispatch('snapshot', [{ changes: true }])).resolves.toMatchObject({ nodes: [], changes: { kind: 'delta' } })
    expect((await new BrowserRefLedgerStore(storePath()).read('b1'))?.entries).toEqual([])
  })

  it.each(['首次读取', '写入前复核'])('历史账本在%s时不可读，保留本程序的 ref，文件恢复后原派发器可继续读写', async phase => {
    const saved = new BrowserRefLedgerStore(storePath())
    const earlier = ledgerFromSnapshot(snapshotOf([node('@e7', 'button', 'Save', 11)]))
    await saved.write('b1', earlier)
    await saved.write('b2', earlier)
    const original = await readFile(storePath())
    const damaged = '{ this is not json'
    if (phase === '首次读取') await writeFile(storePath(), damaged)
    else await rm(storePath())

    const store = new BrowserRefLedgerStore(storePath())
    const warnings: string[] = [], notes: string[] = []
    let firstWrite = true
    const dispatch = createBrowserPageDispatch({
      session: fakeSession(() => axTree({ id: 92, role: 'button', name: 'Save' })),
      pageInfo: () => ({ url: earlier.url, title: 'Example', navigationId: 'nav-1' }),
      gotoUrl: async () => {}, captureScreenshot: async () => ({}),
      readLedger: () => store.read('b1'),
      writeLedger: async ledger => {
        if (phase === '写入前复核' && firstWrite) await writeFile(storePath(), damaged)
        firstWrite = false
        await store.write('b1', ledger)
      },
      ledgerWarning: message => warnings.push(message), note: message => notes.push(message)
    })
    const local = await dispatch('snapshot', []) as BrowserPageSnapshot
    expect(local.nodes).toMatchObject([{ name: 'Save', backendNodeId: 92 }])
    expect(warnings).toEqual([expect.stringMatching(/ledger.*retry snapshot/i)])
    await expect(store.read('b1')).rejects.toBeInstanceOf(BrowserRefLedgerUnavailableError)
    await dispatch('click', [local.nodes[0]!.ref])
    await expect(dispatch('click', ['@e7'])).rejects.toBeInstanceOf(BrowserRefLedgerUnavailableError)
    expect(notes).toEqual([])
    expect(await readFile(storePath(), 'utf8')).toBe(damaged)

    await writeFile(storePath(), original)
    await dispatch('click', ['@e7'])
    expect(notes).toEqual([expect.stringMatching(/appearance, not identity/)])
    const recovered = await dispatch('snapshot', []) as BrowserPageSnapshot
    expect(recovered.nodes[0]!.ref).not.toBe(local.nodes[0]!.ref)
    const reopened = new BrowserRefLedgerStore(storePath())
    expect(await reopened.read('b1')).toEqual(ledgerFromSnapshot(recovered))
    expect(await reopened.read('b2')).toEqual(earlier)
  })

  it('落盘的是内容身份，不是 backendNodeId——记了它就是在诱使下一轮拿它去解', async () => {
    await new BrowserRefLedgerStore(storePath()).write(
      'b1',
      ledgerFromSnapshot(snapshotOf([node('@e1', 'button', 'Save', 4242)]))
    )

    const raw = await readFile(storePath(), 'utf8')
    expect(raw, '账本里出现了 backendNodeId——它跨不过一次会话，记下来只会被当真').not.toMatch(/4242/)
    expect(raw, '内容身份没落盘').toMatch(/Save/)
  })

  it('裁剪按「最近写过」来，不按「第一次出现」——否则删掉的正是最常用的那个', async () => {
    // 这条判的是 write 里那个 `delete all[browserId]`。少了它，反复被驱动的 Browser 永远停在它
    // 第一次出现的位置，而裁剪从头砍——于是**唯一一个还在用的**账本被当成最老的删掉，其余早就
    // 没人碰的反而留着。表现出来是"用着用着跨轮 ref 突然不认了"，只在开过很多 Browser 之后才复现。
    //
    // 场景要卡在**恰好刚满**上：多写几个 cold 的话，hot 会被裁掉、下一次 write 又把它当新键插回
    // 队尾，不重排的实现反而自愈，判据就恒真了（实测过两种写法都绿）。所以写满 cap - 1 个 cold，
    // 让 hot 始终在册，再写最后一个把它挤出去——只有"重写不挪位"才会挑中 hot。
    const store = new BrowserRefLedgerStore(storePath())
    const hot = ledgerFromSnapshot(snapshotOf([node('@e1', 'button', 'Hot', 1)]))
    await store.write('hot', hot)
    for (let i = 0; i < MAX_TRACKED_BROWSERS - 1; i += 1) {
      await store.write(`cold-${i}`, ledgerFromSnapshot(snapshotOf([node('@e1', 'button', `C${i}`, 1)])))
    }
    // 此刻共 cap 个键，hot 排在最前。重写它一次：重排的实现把它挪到队尾，不重排的原地不动。
    await store.write('hot', hot)
    // 再加一个，触发一次恰好删一个的裁剪。
    await store.write('tipping', ledgerFromSnapshot(snapshotOf([node('@e1', 'button', 'T', 1)])))

    const fresh = new BrowserRefLedgerStore(storePath())
    expect(await fresh.read('hot'), '刚刚写过的账本被当成最老的裁掉了').toEqual(hot)
    // 反向的一半：裁剪得真的发生过，否则上面那条在一个"从不裁剪"的实现上也绿。
    expect(await fresh.read('cold-0'), '一个都没裁——上限形同虚设').toBeNull()
  })
})

/** 一个只回答 AX 树的假对端；`nodes` 每次现取，用来模拟两轮之间页面重新渲染。 */
function fakeSession(nodes: () => unknown[]): BrowserCdpSession {
  const native = nativeInputDouble()
  return {
    sendCommand: async (method: string, params?: Record<string, unknown>) => {
      const answered = native.answer(method, params)
      if (answered !== undefined) return answered
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main-document', loaderId: 'loader-main' } } }
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 }
      if (method === 'Accessibility.getFullAXTree') return { nodes: nodes() }
      if (method === 'Runtime.evaluate') return { result: { value: '[]' } }
      if (method === 'DOM.resolveNode') return { object: { objectId: 'obj-1' } }
      if (method === 'Runtime.callFunctionOn') return { result: { value: null } }
      return {}
    },
    frames: new Map(),
    endedReason: null,
    frameDiscoveryFailure: null,
    observe: () => () => {},
    detach: () => {}
  } as unknown as BrowserCdpSession
}

/**
 * 一棵最小的 AX 树：一个 generic 根挂着这些叶子。
 *
 * 必须是树不是数组——`captureBrowserPageSnapshot` 从 `nodes[0]` 开始走查，平铺的兄弟节点里只有
 * 第一个会被收进快照。一次假绿就是这么来的：扫描面只有一个节点，而断言看起来还在正常工作。
 */
function axTree(...leaves: { id: number; role: string; name: string }[]): unknown[] {
  return [
    { nodeId: 'root', role: { value: 'generic' }, name: { value: '' }, childIds: leaves.map((leaf) => String(leaf.id)) },
    ...leaves.map((leaf) => axNode(leaf.id, leaf.role, leaf.name))
  ]
}

function axNode(backendDOMNodeId: number, role: string, name: string): unknown {
  return { nodeId: String(backendDOMNodeId), backendDOMNodeId, role: { value: role }, name: { value: name }, childIds: [] }
}

describe('派发层：上一轮的 ref 走账本，不许撞进这一轮的新编号', () => {
  it('第二轮拿第一轮的 ref 来点，解的是账本认回来的那个元素，并留下自愈说明', async () => {
    // 这条是整个 T-011 的核心判据。两轮之间元素顺序换了，于是「按编号解」和「按内容认」会指向
    // **不同的元素**——少了这个差异，一个完全没实现账本的版本也能让这条全绿。
    const store = await temporaryLedgerStore()
    const first = axTree({ id: 11, role: 'button', name: 'Save' }, { id: 12, role: 'button', name: 'Cancel' })
    const second = axTree({ id: 91, role: 'button', name: 'Cancel' }, { id: 92, role: 'button', name: 'Save' })

    let resolved: number | null = null
    const native = nativeInputDouble()
    const sessionFor = (nodes: unknown[]): BrowserCdpSession => ({
      ...fakeSession(() => nodes),
      sendCommand: async (method: string, params?: Record<string, unknown>) => {
        const answered = native.answer(method, params)
        if (answered !== undefined) return answered
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main-document', loaderId: 'loader-main' } } }
        if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 }
        if (method === 'Accessibility.getFullAXTree') return { nodes }
        if (method === 'Runtime.evaluate') return { result: { value: '[]' } }
        if (method === 'DOM.resolveNode') {
          // The ref's own resolution; the native click's isolated-world lookups carry an executionContextId.
          if (params?.executionContextId === undefined) resolved = params?.backendNodeId as number
          return { object: { objectId: 'obj-1' } }
        }
        if (method === 'Runtime.callFunctionOn') return { result: { value: null } }
        return {}
      }
    }) as unknown as BrowserCdpSession

    const notes: string[] = []
    const contextFor = (nodes: unknown[]): Parameters<typeof createBrowserPageDispatch>[0] => ({
      session: sessionFor(nodes),
      pageInfo: () => ({ url: 'https://example.invalid/', title: 'Example', navigationId: 'nav-1' }),
      gotoUrl: async () => {},
      captureScreenshot: async () => ({}),
      readLedger: async () => await store.read('b1'),
      writeLedger: async (ledger) => { await store.write('b1', ledger) },
      note: (text) => notes.push(text)
    })

    // 第一轮：取快照，账本落盘。
    const runOne = createBrowserPageDispatch(contextFor(first))
    const snapshot = (await runOne('snapshot', [])) as { nodes: { ref: string; name: string }[] }
    const saveRef = snapshot.nodes.find((candidate) => candidate.name === 'Save')!.ref

    // 第二轮是一个全新的派发器（新的一次 browser run），它对第一轮一无所知。
    const runTwo = createBrowserPageDispatch(contextFor(second))
    await runTwo('click', [saveRef])

    expect(resolved, 'Save 的新 backendNodeId 是 92——解到别的就是按编号撞上的').toBe(92)
    expect(notes, '自愈了却没说——Agent 会把一次按外观的匹配当成干净的成功').not.toHaveLength(0)
    expect(notes[0], '说明里没提这次匹配可能认错').toMatch(/looks the same/)
  })

  it('认不回来时抛的是「没派发的定位变化」，复核过的恢复和程序自己的 catch 都能据此判安全', async () => {
    // 认不回来就什么都没点。这个事实要挂在 error 上（kind + effects），不能只是一句话：
    // 复核过的恢复只认 locator-changed + not-dispatched，裸 Error 会被当成「不知道做没做」。
    const store = await temporaryLedgerStore()
    const first = axTree({ id: 11, role: 'button', name: 'Next' }, { id: 12, role: 'button', name: 'Next' }, { id: 13, role: 'button', name: 'Next' })
    const second = axTree({ id: 71, role: 'button', name: 'Next' }, { id: 72, role: 'button', name: 'Next' })
    const contextFor = (nodes: unknown[]): Parameters<typeof createBrowserPageDispatch>[0] => ({
      session: { ...fakeSession(() => nodes), sendCommand: async (method: string) => method === 'Accessibility.getFullAXTree' ? { nodes }
        : method === 'Page.getFrameTree' ? { frameTree: { frame: { id: 'main-document', loaderId: 'loader-main' } } }
        : method === 'Runtime.evaluate' ? { result: { value: '[]' } } : {} } as unknown as BrowserCdpSession,
      pageInfo: () => ({ url: 'https://example.invalid/', title: 'Example', navigationId: 'nav-1' }),
      gotoUrl: async () => {}, captureScreenshot: async () => ({}),
      readLedger: async () => await store.read('b1'), writeLedger: async (ledger) => { await store.write('b1', ledger) }, note: () => {}
    })
    const snapshot = (await createBrowserPageDispatch(contextFor(first))('snapshot', [])) as { nodes: { ref: string }[] }
    const third = snapshot.nodes[2]!.ref
    const failure = await createBrowserPageDispatch(contextFor(second))('click', [third]).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(BrowserLocalRecoveryFailure)
    expect((failure as BrowserLocalRecoveryFailure).fact).toEqual({ kind: 'locator-changed', effects: 'not-dispatched' })
    expect((failure as Error).message).toMatch(/2 others look the same, so nothing was done/)
  })

  it('本轮自己发出的 ref 不走账本，也不该留下自愈说明', async () => {
    // 反向的一半。少了它，一个「每次都走自愈」的实现会让上面那条全绿——而那等于每次操作都
    // 附一句"可能认错了"，狼来了喊多了就没人信。
    const store = await temporaryLedgerStore()
    const nodes = axTree({ id: 11, role: 'button', name: 'Save' })
    const notes: string[] = []
    const dispatch = createBrowserPageDispatch({
      session: fakeSession(() => nodes),
      pageInfo: () => ({ url: 'https://example.invalid/', title: 'Example', navigationId: 'nav-1' }),
      gotoUrl: async () => {},
      captureScreenshot: async () => ({}),
      readLedger: async () => await store.read('b1'),
      writeLedger: async (ledger) => { await store.write('b1', ledger) },
      note: (text) => notes.push(text)
    })

    const snapshot = (await dispatch('snapshot', [])) as { nodes: { ref: string }[] }
    await dispatch('click', [snapshot.nodes.find((candidate) => candidate.ref !== '')!.ref])

    expect(notes, '本轮刚发出的 ref 也报自愈——狼来了').toHaveLength(0)
  })

  it('账本里也没有的 ref，明说没有，不许在新快照里撞一个同号的出来', async () => {
    const store = await temporaryLedgerStore()
    await store.write('b1', ledgerFromSnapshot(snapshotOf([node('@e1', 'button', 'Save', 11)])))
    const dispatch = createBrowserPageDispatch({
      session: fakeSession(() => axTree({ id: 91, role: 'button', name: 'Save' })),
      pageInfo: () => ({ url: 'https://example.invalid/', title: 'Example', navigationId: 'nav-1' }),
      gotoUrl: async () => {},
      captureScreenshot: async () => ({}),
      readLedger: async () => await store.read('b1'),
      writeLedger: async (ledger) => { await store.write('b1', ledger) },
      note: () => {}
    })

    // `@e9` 在新快照里不存在；但即便存在，它也不该被当成那个 ref——账本里没有就是没有。
    await expect(dispatch('click', ['@e9'])).rejects.toThrow(/snapshot/i)
  })
})

describe('自愈过的运行不许报成干净的成功', () => {
  it('runScript 在自愈发生过时把结局降为 indeterminate，并把说明带回去', async () => {
    // 判在 manager 这一层而不是靠派发层的一句日志：`completed` 这一支连个放警告的字段都没有
    // （contracts 的四分类），所以「做了但不确定作用在什么上」只能由结局本身承载。
    vi.resetModules()
    const contents = { debugger: { attach() {}, isAttached: () => false, detach() {}, on() { return this }, off() { return this }, async sendCommand() { return {} } } }
    vi.doMock('../../../packages/browser/src/browser-page-dispatch.ts', () => ({
      createBrowserPageDispatch: (context: { note(text: string): void }) => async () => {
        context.note('@e1 was recovered by matching button "Save" against the page again.')
        return null
      },
      renderBrowserSnapshotText: () => ''
    }))
    vi.doMock('electron', () => ({
      WebContentsView: class {
        readonly webContents = Object.assign(new EventEmitter(), {
          ...contents,
          session: { on() { return this }, removeListener() { return this }, setPermissionCheckHandler() {}, setPermissionRequestHandler() {}, setDevicePermissionHandler() {} },
          navigationHistory: { canGoBack: () => false, canGoForward: () => false },
          setWindowOpenHandler() {}, setZoomFactor() {}, getZoomFactor: () => 1,
          getURL: () => 'https://example.invalid/', getTitle: () => 'Example',
          isLoading: () => false, isLoadingMainFrame: () => false, isDestroyed: () => false,
          // 驱动期间 runScript 会往隔离世界里注一个角标。这里给个空壳：本文件判的是结局降级，
          // 不判角标（那一半在 browser-ownership.test.ts 上真机判）。
          executeJavaScriptInIsolatedWorld: async () => true,
          async loadURL(this: EventEmitter, url: string) {
            this.emit('did-start-navigation', { url, isMainFrame: true, isSameDocument: false })
            this.emit('did-navigate', {}, url)
            this.emit('did-finish-load')
            this.emit('did-stop-loading')
          },
          close() {}
        })
        setVisible() {}
        setBounds() {}
      }
    }))
    const { BrowserViewManager } = await import('../src/main/browser-view-manager.js')
    const manager = new BrowserViewManager(
      { getContentBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }), isDestroyed: () => false, contentView: { addChildView() {}, removeChildView() {} }, webContents: { isDestroyed: () => false, send() {} } } as never,
      { defaultProfileId: () => 'default', resolvePartition: (id: string) => `persist:${id}` },
      await temporaryLedgerStore(),
      // 本文件判的是 ref 账本，应用链接一次都不会走到；给一个什么都不做的宿主而不是真 shell。
      {
      rememberedSchemes: async () => ({}),
      rememberScheme: async () => {},
      openExternal: () => {}
    }
    )
    onTestFinished(() => { manager.dispose() })
    await manager.create('b1', 'https://example.invalid/')

    const report = await manager.runScript('b1', 'await click("@e1"); return "done"')

    expect(report.outcome.kind, '自愈过却报 completed——Agent 无从知道它点的是不是同一个元素')
      .toBe('indeterminate')
    expect(report.outcome.kind === 'indeterminate' ? report.outcome.message : '').toMatch(/recovered/)
    // 返回值照常带回去：程序真算出来了，丢掉它只会逼 Agent 再跑一遍（而重跑正是 indeterminate 要劝阻的）。
    expect(report.result, '把程序的返回值一并丢了').toBe('done')
    vi.doUnmock('../../../packages/browser/src/browser-page-dispatch.ts')
    vi.doUnmock('electron')
  }, 30_000)
})
