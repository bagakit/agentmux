import { describe, expect, it } from 'vitest'
import { createBrowserPageDispatch } from '@agentmux/browser/page'
import type { BrowserPageTransport } from '@agentmux/browser/page'
import { nativeInputDouble } from './browser-native-input-double.js'

/**
 * 派发层的判据：**够不着的东西必须说出来**，以及三类 ref 失败各自说到下一步为止。
 *
 * 这里用假的 CDP 对端，与真机那条（browser-drive-e2e.test.ts）分工明确：真机证"这套代码在真
 * 页面上能闭环"，这条证"说不清的时候它有没有说出来"。后者在真机上几乎无法构造——要让
 * `Target.setAutoAttach` 在真 Electron 上失败，得先找到一个不支持它的 target。
 */

/** 一个只回答 AX 树的假对端。页面语义不是这条要判的东西，所以给最小的一份。 */
function fakeSession(overrides: Partial<{
  frameDiscoveryFailure: string | null
  nodes: unknown[]
}> = {}): BrowserPageTransport {
  const nodes = overrides.nodes ?? [
    {
      nodeId: '1',
      backendDOMNodeId: 11,
      role: { value: 'button' },
      name: { value: 'Submit' },
      childIds: []
    }
  ]
  const native = nativeInputDouble()
  return {
    sendCommand: async (method: string, params?: Record<string, unknown>) => {
      const answered = native.answer(method, params)
      if (answered !== undefined) return answered
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 }
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main-document', loaderId: 'loader-main' } } }
      if (method === 'Accessibility.getFullAXTree') return { nodes }
      if (method === 'Runtime.evaluate') return { result: { value: '[]' } }
      if (method === 'DOM.resolveNode') return { object: { objectId: 'obj-1' } }
      if (method === 'Runtime.callFunctionOn') return { result: { value: null } }
      return {}
    },
    frames: new Map(),
    endedReason: null,
    frameDiscoveryFailure: overrides.frameDiscoveryFailure ?? null,
    observe: () => () => {}
  }
}

/**
 * 建一个只关心页面语义的派发器。
 *
 * ref 账本那一侧在这里给成「没有账本、写了也不留」：本文件判的是**本轮之内**的分派与失败分类，
 * 跨轮认领由 browser-ref-ledger.test.ts 单独判。给一个真账本会让这里的失败断言变成"自愈没成功"，
 * 而那是另一条判据。
 */
function dispatchOn(session: BrowserPageTransport, navigationId = 'nav-1'): ReturnType<typeof createBrowserPageDispatch> {
  return createBrowserPageDispatch({
    session,
    pageInfo: () => ({ url: 'https://example.invalid/', title: 'Example', navigationId }),
    gotoUrl: async () => {},
    captureScreenshot: async () => ({}),
    readLedger: async () => null,
    writeLedger: async () => {},
    note: () => {}
  })
}

/** 同上，但 `pageInfo` 由调用方给——导航相关的几条要在中途换身份。 */
function dispatchWith(
  session: BrowserPageTransport,
  pageInfo: () => { url: string; title: string; navigationId: string },
  gotoUrl: () => Promise<void> = async () => {}
): ReturnType<typeof createBrowserPageDispatch> {
  return createBrowserPageDispatch({
    session,
    pageInfo,
    gotoUrl,
    captureScreenshot: async () => ({}),
    readLedger: async () => null,
    writeLedger: async () => {},
    note: () => {}
  })
}

describe('Browser command guidance', () => {
  it('points an unsupported page function to the public amux Browser command', async () => {
    const dispatch = dispatchOn(fakeSession())
    await expect(dispatch('newPage', [])).rejects.toThrow('use gotoUrl() here, and `amux browser open` to get another page.')
  })
})

describe('够不着的 frame 要浮现，不能被读成「这页没有 iframe」', () => {
  it('子 frame 自动 attach 失败时，快照在 missingFrames 里说出来', async () => {
    const dispatch = dispatchOn(fakeSession({ frameDiscoveryFailure: 'not supported on this target' }))

    const snapshot = (await dispatch('snapshot', [])) as {
      nodes: unknown[]
      missingFrames: { frameId: string; reason: string }[]
    }

    // 先证扫描面非空：快照本身是空的话，下面那条会在一个没有意义的对象上生效。
    expect(snapshot.nodes.length, '快照是空的——这条在对空气生效').toBeGreaterThan(0)
    // `missingFrames` 只在**尝试过**某个 frame 时才写入，而 attach 没建起来就一个 frame 都不会被
    // 枚举。两者一叠，Agent 读到的是"这页没有 iframe"——一张有洞的地图声称自己是完整的。
    expect(snapshot.missingFrames, '够不着跨域 iframe 却一声不响').not.toHaveLength(0)
    expect(snapshot.missingFrames[0]!.reason, '没说清是我们够不着，也没说这意味着什么')
      .toMatch(/not supported on this target/)
  })

  it('反向的一半：attach 正常时不许凭空报缺失', async () => {
    // 少了这条，一个"永远往 missingFrames 里塞一条"的实现会让上面那条全绿——
    // 而那等于每张快照都自称有洞，Agent 从此不敢相信任何一张。
    const dispatch = dispatchOn(fakeSession({ frameDiscoveryFailure: null }))

    const snapshot = (await dispatch('snapshot', [])) as { missingFrames: unknown[] }

    expect(snapshot.missingFrames, 'attach 好好的却报缺失——狼来了').toHaveLength(0)
  })
})

describe('三类 ref 失败各自说到下一步为止', () => {
  it('不认识的 ref：说清它不在快照里，让人去重取', async () => {
    const dispatch = dispatchOn(fakeSession())
    await dispatch('snapshot', [])

    await expect(dispatch('click', ['@e9999'])).rejects.toThrow(/snapshot/i)
  })

  it('页面导航过了：整张快照作废，不是某一个 ref 的问题', async () => {
    // 这一条是最危险的那种：页面换了之后，旧 ref 的 backendNodeId 往往**仍然解得开**——
    // 假对端这里就照样返回 objectId。若不判 navigationId，Agent 会在新页面上点中一个毫不相干的
    // 节点，而收到的是"成功"。
    let navigationId = 'nav-1'
    const session = fakeSession()
    const dispatch = dispatchWith(session, () => ({ url: 'https://example.invalid/', title: 'Example', navigationId }))
    const snapshot = (await dispatch('snapshot', [])) as { nodes: { ref: string }[] }
    const ref = snapshot.nodes.find((node) => node.ref !== '')!.ref

    // 同一个 ref，导航之前解得开。先证这一点，否则下面的红可能只是因为这个 ref 本来就是坏的。
    await expect(dispatch('click', [ref])).resolves.not.toThrow()

    navigationId = 'nav-2'
    await expect(dispatch('click', [ref])).rejects.toThrow(/navigat/i)
  })

  it('两类失败不是同一句话', async () => {
    // 折并成一句，Agent 就分不清"该重取快照"与"我把手拼错了"——而这两件事的下一步完全不同。
    let navigationId = 'nav-1'
    const session = fakeSession()
    const dispatch = dispatchWith(session, () => ({ url: 'https://example.invalid/', title: 'Example', navigationId }))
    const snapshot = (await dispatch('snapshot', [])) as { nodes: { ref: string }[] }
    const ref = snapshot.nodes.find((node) => node.ref !== '')!.ref

    const unknown = await dispatch('click', ['@e9999']).catch((error: Error) => error.message)
    navigationId = 'nav-2'
    const stale = await dispatch('click', [ref]).catch((error: Error) => error.message)

    expect(unknown, '不认识的 ref 被放行了').toEqual(expect.any(String))
    expect(stale, '陈旧快照被放行了').toEqual(expect.any(String))
    expect(stale, '两类失败被折并成同一句话').not.toBe(unknown)
  })
})

describe('页面自己抛了，不许读成成功', () => {
  it('CDP 把页面异常放进 exceptionDetails 照常返回，这里必须认出来', async () => {
    // CDP 在"函数抛了"这件事上**不 reject**——它带着 exceptionDetails 正常返回。不看那个字段，
    // 一次抛在页面里的错会变成 `undefined` 的成功值，而 Agent 会接着往下走。
    // （这条是变异测出来的：把那个判断改成恒假，此前 14 条测试照样绿，真机那条也绿。）
    const session = {
      sendCommand: async (method: string) => {
        if (method === 'Accessibility.getFullAXTree') {
          return { nodes: [{ nodeId: '1', backendDOMNodeId: 11, role: { value: 'button' }, name: { value: 'Submit' }, childIds: [] }] }
        }
        if (method === 'Runtime.evaluate') return { result: { value: '[]' } }
        if (method === 'DOM.resolveNode') return { object: { objectId: 'obj-1' } }
        if (method === 'Runtime.callFunctionOn') {
          return { result: { value: undefined }, exceptionDetails: { text: 'TypeError: handler is not a function' } }
        }
        return {}
      },
      frames: new Map(),
      endedReason: null,
      frameDiscoveryFailure: null,
      observe: () => () => {},
      detach: () => {}
    } as unknown as BrowserPageTransport

    const dispatch = dispatchOn(session)
    const snapshot = (await dispatch('snapshot', [])) as { nodes: { ref: string }[] }
    const ref = snapshot.nodes.find((node) => node.ref !== '')!.ref

    await expect(dispatch('click', [ref]), '页面抛的错被读成了成功').rejects.toThrow(/handler is not a function/)
  })

  it('js 逃生口同样不许把页面异常读成返回值', async () => {
    // 与上面那条是**两个出口**，各有各的判断。只守一侧的话，另一侧照样把异常读成值
    // （MEMORY「守卫按出口数不按条件数」）。
    const session = {
      sendCommand: async (method: string) => {
        if (method === 'Runtime.evaluate') {
          return { result: { value: undefined }, exceptionDetails: { text: 'ReferenceError: nope is not defined' } }
        }
        return {}
      },
      frames: new Map(),
      endedReason: null,
      frameDiscoveryFailure: null,
      observe: () => () => {},
      detach: () => {}
    } as unknown as BrowserPageTransport

    await expect(dispatchOn(session)('js', ['nope()'])).rejects.toThrow(/nope is not defined/)
  })
})

describe('CDP 逃生口必须把协议结果交回 Agent', () => {
  it('原样转发 method/params，并返回 sendCommand 的成功结果', async () => {
    const calls: { method: string; params: Record<string, unknown> }[] = []
    const result = { result: { value: 4 }, metadata: { source: 'cdp' } }
    const session = {
      sendCommand: async (method: string, params: Record<string, unknown>) => {
        calls.push({ method, params })
        return result
      },
      frames: new Map(),
      endedReason: null,
      frameDiscoveryFailure: null,
      observe: () => () => {},
      detach: () => {}
    } as unknown as BrowserPageTransport

    await expect(dispatchOn(session)('cdp', ['Runtime.evaluate', { expression: '2 + 2' }]))
      .resolves.toBe(result)
    expect(calls).toEqual([{ method: 'Runtime.evaluate', params: { expression: '2 + 2' } }])
  })

  it('协议异常继续浮现，不被逃生口吞掉', async () => {
    const session = {
      sendCommand: async () => { throw new Error('Target closed') },
      frames: new Map(),
      endedReason: null,
      frameDiscoveryFailure: null,
      observe: () => () => {},
      detach: () => {}
    } as unknown as BrowserPageTransport

    await expect(dispatchOn(session)('cdp', ['Page.reload', {}]))
      .rejects.toThrow('Target closed')
  })

  it('越出当前页面的命令在发出前就被拒，带类型码和应改用的能力', async () => {
    const calls: string[] = []
    const session = {
      sendCommand: async (method: string) => { calls.push(method); return {} },
      frames: new Map(), endedReason: null, frameDiscoveryFailure: null, observe: () => () => {}, detach: () => {}
    } as unknown as BrowserPageTransport
    for (const method of ['Network.getAllCookies', 'Storage.clearDataForOrigin', 'Target.createTarget', 'Security.setIgnoreCertificateErrors']) {
      const failure = await dispatchOn(session)('cdp', [method, {}]).catch((error: unknown) => error) as { fact?: unknown; message?: string }
      expect(failure.fact, method).toEqual({ kind: 'cdp-scope', effects: 'not-dispatched' })
      expect(failure.message, method).toMatch(/Nothing was sent\./)
    }
    expect(calls, 'a refused command must never reach the page').toEqual([])
  })

  it('checks the original action authority after native preparation and releases a denied input', async () => {
    const calls: string[] = []
    let navigationId = 'original'
    const dispatch = createBrowserPageDispatch({
      session: { frames: new Map(), endedReason: null, frameDiscoveryFailure: null,
        sendCommand: async (method: string) => { calls.push(method); return {} },
        observe: () => () => {}, detach: async () => {} } as unknown as BrowserPageTransport,
      pageInfo: () => ({ url: 'https://example.invalid/', title: 'form', navigationId }),
      gotoUrl: async () => { calls.push('navigate') }, captureScreenshot: async () => ({}),
      readLedger: async () => null, writeLedger: async () => {}, note: () => {},
      beginNativeInput: async () => {
        calls.push('prepared')
        return { input: command => command(), end: () => { calls.push('released') } }
      }
    })
    const beforeAction = () => { if (calls.includes('prepared')) throw new Error('Control returned to the user') }
    for (const method of ['Input.dispatchMouseEvent', 'Input.dispatchKeyEvent']) {
      calls.length = 0
      await expect(dispatch('cdp', [method], { beforeAction })).rejects.toThrow('Control returned to the user')
      expect(calls).toEqual(['prepared', 'released'])
    }
    await expect(dispatch('gotoUrl', ['https://example.invalid/next'], { beforeAction })).rejects.toThrow('Control returned to the user')
    expect(calls).not.toContain('navigate')
    calls.length = 0
    await expect(dispatch('cdp', ['Input.insertText'], { beforeAction: () => { navigationId = 'replacement' } }))
      .rejects.toThrow('original document changed')
    expect(calls).toEqual(['prepared', 'released'])
    await dispatch('cdp', ['Runtime.evaluate', { expression: '1' }])
    expect(calls.at(-1)).toBe('Runtime.evaluate')
  })

  it('经 cdp 发的原生输入走 Main 的派发回执，不会被当成人工接管', async () => {
    const order: string[] = []
    const session = {
      sendCommand: async (method: string) => { order.push(`send:${method}`); return {} },
      frames: new Map(), endedReason: null, frameDiscoveryFailure: null, observe: () => () => {}, detach: () => {}
    } as unknown as BrowserPageTransport
    const dispatch = createBrowserPageDispatch({
      session, pageInfo: () => ({ url: 'https://example.test/', title: 't', navigationId: 'nav-1' }),
      gotoUrl: async () => {}, captureScreenshot: async () => ({}),
      readLedger: async () => null, writeLedger: async () => {}, note: () => {},
      beginNativeInput: async () => ({
        input: async <T,>(command: () => Promise<T>) => { order.push('receipt:open'); try { return await command() } finally { order.push('receipt:close') } },
        end: () => { order.push('end') }
      })
    })
    await dispatch('cdp', ['Input.dispatchMouseEvent', { type: 'mouseMoved', x: 1, y: 1 }])
    await dispatch('cdp', ['Runtime.evaluate', { expression: '1' }])
    expect(order).toEqual(['receipt:open', 'send:Input.dispatchMouseEvent', 'receipt:close', 'end', 'send:Runtime.evaluate'])
  })
})

describe('导航之后旧快照必须被丢掉', () => {
  it('gotoUrl 之后，上一张快照的 ref 不再被拿来解', async () => {
    // 两张页面故意给出相同的 backendNodeId。导航应清掉旧授权，目标仍能接受新引用。
    let navigationId = 'nav-1'
    let axCalls = 0
    // Without native answers every click would fail on a missing box, and the final rejection below
    // would hold for the wrong reason.
    const native = nativeInputDouble()
    const session = {
      sendCommand: async (method: string, params?: Record<string, unknown>) => {
        const answered = native.answer(method, params)
        if (answered !== undefined) return answered
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main-document', loaderId: 'loader-main' } } }
        if (method === 'Page.createIsolatedWorld') return { executionContextId: 1 }
        if (method === 'Accessibility.getFullAXTree') {
          axCalls += 1
          return { nodes: [{ nodeId: '1', backendDOMNodeId: 11, role: { value: 'button' }, name: { value: 'Submit' }, childIds: [] }] }
        }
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
    } as unknown as BrowserPageTransport

    const dispatch = dispatchWith(
      session,
      () => ({ url: 'https://example.invalid/', title: 'Example', navigationId }),
      async () => { navigationId = 'nav-2' }
    )

    const first = (await dispatch('snapshot', [])) as { nodes: { ref: string }[] }
    const ref = first.nodes.find((node) => node.ref !== '')!.ref
    expect(axCalls, '第一张快照没走查').toBe(1)

    await dispatch('gotoUrl', ['https://elsewhere.invalid/'])
    await expect(dispatch('click', [ref])).rejects.toThrow(/no current snapshot/i)
    await expect(dispatch('click', [ref])).rejects.toThrow(/no current snapshot/i)
    expect(axCalls, '无账本可恢复，旧引用不应触发页面走查').toBe(1)
    const next = await dispatch('snapshot', []) as { nodes: { ref: string }[] }
    expect(axCalls).toBe(2)
    await expect(dispatch('click', [ref])).rejects.toThrow(/superseded/)
    expect(native.presses).toHaveLength(0)
    await dispatch('click', [next.nodes[0]!.ref])
    expect(native.presses).toHaveLength(1)
  })
})

/**
 * `elementContext` 派发路径：真的走 `callOn`、真的脱敏、真的把「不是元素」和「ref 解不开」分开。
 *
 * 为什么这条非有不可：`browser-element-context.test.ts` 直接调 builder 和 sanitizer，
 * `browser-run-script-wiring.test.ts` 把整个派发层 mock 掉——两条都碰不到 dispatch 里
 * 302-320 那段接线。于是把 `return sanitizeBrowserElementSelection(raw)` 改成 `return {}`、
 * 或者把 `raw === null` 那句删掉，38 条测试**照样全绿**（实测过）。这条补的正是那个缺口：
 * 它跑真派发器，用假 CDP 对端喂回 `Runtime.callFunctionOn` 的返回。
 *
 * 三件可证伪的事，与设计 SSOT 的约束一一对应：
 *   1. 返回值经过脱敏——白名单外的 `data-*` 被丢掉、`style`/`onclick` 进不来；直接回 raw 会红。
 *   2. `raw === null`（`this` 不是 Element）说的是「换个 ref」，与「ref 根本解不开」是两句话；
 *      折并或漏掉 null 判都会红。
 *   3. 只读：`callOn` 收到的声明里没有事件监听、没有 scrollIntoView。
 */
describe('elementContext 真的走派发层：脱敏、且「不是元素」自成一句', () => {
  /** 一份形状合法、但夹带了该被脱敏丢掉的东西的 element-context 原始返回。 */
  const rawWithForbiddenAttrs = {
    pageTitle: 'Example',
    pageUrl: 'https://example.invalid/',
    tagName: 'button',
    role: 'button',
    accessibleName: 'Go now',
    selector: 'button#go',
    text: 'Go',
    // `id`/`aria-label` 在白名单里留下；`data-k` 与 `onclick` 必须被丢掉——页面能借任意 data-*
    // 和事件属性给 Agent 塞内容。
    attributes: { id: 'go', 'aria-label': 'Go now', 'data-k': 'v', onclick: 'steal()' },
    nearbyText: ['before', 'after'],
    html: '<button id="go">Go</button>',
    rectViewport: { x: 1, y: 2, width: 3, height: 4 },
    rectPage: { x: 1, y: 2, width: 3, height: 4 },
    isFixed: false
  }

  /** 记下 `Runtime.callFunctionOn` 收到的声明，并按需返回一份 raw 或 null。 */
  function elementContextSession(callReturn: unknown): {
    session: BrowserPageTransport
    declarations: string[]
  } {
    const declarations: string[] = []
    const session = {
      sendCommand: async (method: string, params?: { functionDeclaration?: string }) => {
        if (method === 'Accessibility.getFullAXTree') {
          return { nodes: [{ nodeId: '1', backendDOMNodeId: 11, role: { value: 'button' }, name: { value: 'Go' }, childIds: [] }] }
        }
        if (method === 'Runtime.evaluate') return { result: { value: '[]' } }
        if (method === 'DOM.resolveNode') return { object: { objectId: 'obj-1' } }
        if (method === 'Runtime.callFunctionOn') {
          declarations.push(params?.functionDeclaration ?? '')
          return { result: { value: callReturn } }
        }
        return {}
      },
      frames: new Map(),
      endedReason: null,
      frameDiscoveryFailure: null,
      observe: () => () => {},
      detach: () => {}
    } as unknown as BrowserPageTransport
    return { session, declarations }
  }

  it('返回值经过脱敏白名单，且用的是元素上下文那份声明（只读，不碰事件）', async () => {
    const { session, declarations } = elementContextSession(rawWithForbiddenAttrs)
    const dispatch = dispatchOn(session)
    const snapshot = (await dispatch('snapshot', [])) as { nodes: { ref: string }[] }
    const ref = snapshot.nodes.find((node) => node.ref !== '')!.ref

    const context = (await dispatch('elementContext', [ref])) as {
      attributes: Record<string, string>
      accessibleName: string
    }

    // 脱敏真的发生了：白名单里的留下，白名单外的丢掉。直接 `return raw` 会让 data-k / onclick 穿过去。
    expect(context.accessibleName, '脱敏后没保住 accessibleName').toBe('Go now')
    expect(context.attributes['aria-label'], '白名单里的属性被丢了').toBe('Go now')
    expect(context.attributes['data-k'], '任意 data-* 穿过了脱敏白名单——页面可借它给 Agent 塞内容').toBeUndefined()
    expect(context.attributes.onclick, '事件属性穿过了脱敏白名单').toBeUndefined()

    // 用的是元素上下文那份声明：它由 `this` 取目标、且不碰事件这条路（观察类，只读）。
    expect(declarations, '没有走 callFunctionOn——elementContext 没落到派发层').toHaveLength(1)
    expect(declarations[0], '目标不是来自调用方的句柄').toContain('extract(this)')
    for (const forbidden of ['addEventListener', 'dispatchEvent', 'isTrusted', 'scrollIntoView']) {
      expect(declarations[0], `elementContext 声明里出现了 ${forbidden}：它不该碰事件、也不该改页面`).not.toContain(forbidden)
    }
  })

  it('`this` 不是元素时（页面返回 null）说的是「换个 ref」，不是「ref 解不开」', async () => {
    const { session } = elementContextSession(null)
    const dispatch = dispatchOn(session)
    const snapshot = (await dispatch('snapshot', [])) as { nodes: { ref: string }[] }
    const ref = snapshot.nodes.find((node) => node.ref !== '')!.ref

    // ref 解得开（DOM.resolveNode 给了 objectId），但目标不是 Element。这句话必须点名「取一张新快照」
    // 且说清是「没有元素上下文」，而不是复用「ref 不在快照里」那句——两者的下一步不同。
    const message = await dispatch('elementContext', [ref]).catch((error: Error) => error.message)
    expect(message, 'null（不是元素）被读成了成功').toEqual(expect.any(String))
    expect(message, '没说清这个 ref 指的不是一个元素').toMatch(/element context|does not point at an element/i)

    // 反面对照：一个**解不开**的 ref 给的是另一句话（不在快照里）。两句不能是同一句。
    const unknown = await dispatch('elementContext', ['@e9999']).catch((error: Error) => error.message)
    expect(unknown, '不认识的 ref 被放行了').toMatch(/snapshot/i)
    expect(message, '「不是元素」与「ref 解不开」被折并成同一句话').not.toBe(unknown)
  })
})
