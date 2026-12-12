import { fixtureEpoch as _tailFixtureEpoch } from "../../../test/fixture-values.mjs"
const { fixturePath: _hygiene_fixturePath } = await vi.hoisted(async () => await import("../scripts/lib/fixture-values.mjs"))
// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Terminal as BrowserTerminal } from '@xterm/xterm'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RuntimeEvent, SessionAttachResult, SessionSnapshot } from '../src/shared/contracts'
import { TerminalView } from '../src/renderer/src/components/TerminalView'
import { AgentMuxClient, AgentMuxMemoryAgentSessionStore, type AgentMuxRunAttachment } from '@agentmux/core'
import { RuntimeController } from '../src/main/runtime-controller'
import { recoverTerminalRetainedOutput, terminalHistoryBoundary, TERMINAL_REPLAY_BATCH_BYTES } from '@agentmux/client-ui/terminal/replay'
import type { SessionReplayResult } from '../src/shared/contracts'
import { TerminalViewportSynchronizer } from '../src/renderer/src/lib/terminal-viewport-sync'

type FixtureTerminal = BrowserTerminal & {
  refresh: ReturnType<typeof vi.fn>
  dispose: ReturnType<typeof vi.fn>
  written: string[]
  writtenBytes: Uint8Array[]
  parsedBytes: Uint8Array[]
}
type FixtureWebgl = {
  disposed: ReturnType<typeof vi.fn>
  loseContext(): void
  contextLossDisposed: ReturnType<typeof vi.fn>
}
const fixture = vi.hoisted(() => ({
  terminals: [] as FixtureTerminal[],
  webgl: [] as FixtureWebgl[],
  receive: null as ((event: RuntimeEvent) => void) | null,
  attach: vi.fn(),
  write: vi.fn(async () => {}),
  replay: vi.fn(),
  detach: vi.fn(),
  resize: vi.fn(),
  unsubscribe: vi.fn(),
  blockFirstWrite: false,
  releaseWrite: null as (() => void) | null,
  reveal: null as (() => void) | null,
  proposedGrid: { cols: 80, rows: 24 },
  historyBoundary: null as string | null,
  observeHistoryBoundary: null as (() => () => void) | null
}))

vi.mock('@xterm/xterm', async () => {
  const { Terminal } = await vi.importActual<typeof import('@xterm/xterm')>('@xterm/xterm')
  return { Terminal: class extends Terminal {
    element: HTMLElement | undefined = undefined
    refresh = vi.fn()
    written: string[] = []
    writtenBytes: Uint8Array[] = []
    parsedBytes: Uint8Array[] = []
    constructor(options: ConstructorParameters<typeof Terminal>[0]) {
      super(options)
      this.dispose = vi.fn(() => super.dispose())
      fixture.terminals.push(this as unknown as FixtureTerminal)
    }
    write(data: string | Uint8Array, callback?: () => void) {
      this.written.push(typeof data === 'string' ? data : new TextDecoder().decode(data))
      this.writtenBytes.push(typeof data === 'string' ? new TextEncoder().encode(data) : data.slice())
      const parsed = typeof data === 'string' ? new TextEncoder().encode(data) : data.slice()
      super.write(data, () => {
        const complete = (): void => { this.parsedBytes.push(parsed); callback?.() }
        if (fixture.blockFirstWrite) {
          fixture.blockFirstWrite = false
          fixture.releaseWrite = complete
        } else complete()
      })
    }
    open(root: HTMLElement) { this.element = document.createElement('div'); root.append(this.element) }
    focus() {}
    onRender = () => ({ dispose() {} })
    onSelectionChange = () => ({ dispose() {} })
    getSelection() { return '' }
    hasSelection() { return false }
    registerLinkProvider() { return { dispose() {} } }
    attachCustomKeyEventHandler() {}
  } }
})
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class {
  activate() {}
  dispose() {}
  fit() {}
  proposeDimensions() { return fixture.proposedGrid }
} }))
vi.mock('@xterm/addon-search', () => ({ SearchAddon: class {
  activate() {}
  dispose() {}
  onDidChangeResults() { return { dispose() {} } }
} }))
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class {
  disposed = vi.fn()
  dispose() { this.disposed() }
  contextLossDisposed = vi.fn()
  private contextLoss: (() => void) | null = null
  constructor() { fixture.webgl.push(this) }
  activate() {}
  onContextLoss(listener: () => void) {
    this.contextLoss = listener
    return { dispose: this.contextLossDisposed }
  }
  loseContext() { this.contextLoss?.() }
} }))
vi.mock('../src/renderer/src/lib/api', () => ({ api: { sessions: {
  attach: fixture.attach,
  write: fixture.write,
  replay: fixture.replay,
  detach: fixture.detach,
  resize: fixture.resize,
  onEvent: (receive: (event: RuntimeEvent) => void) => {
    fixture.receive = receive
    return fixture.unsubscribe
  }
} } }))
vi.mock('../src/renderer/src/store', () => {
  const state = {
    config: null, regionCaretFocus: null,
    sessions: [], tabs: {}, layouts: {}, demands: {}, localHome: '',
    spaceZoneBindings: {}, spatialRequests: {}, scratchTopicSnapshots: {},
    noticeReadReceipts: {},
    clearRegionCaretFocus: vi.fn(), recoverSession: vi.fn(),
    openHttpLink: vi.fn(), openFile: vi.fn(), reportError: vi.fn()
  }
  return { currentCoreSpatialGraph: () => null, useAppStore: Object.assign((select: (value: typeof state) => unknown) => select(state), {
    getState: () => state,
    subscribe: () => () => {},
    setState: (update: Partial<typeof state> | ((value: typeof state) => Partial<typeof state>)) => {
      Object.assign(state, typeof update === 'function' ? update(state) : update)
    }
  }) }
})
vi.mock('../src/renderer/src/components/TerminalContextMenu', () => ({
  TerminalContextMenu: ({ children, historyBoundary, observeHistoryBoundary }: {
    children: ReactNode; historyBoundary: string | null; observeHistoryBoundary(): () => void
  }) => {
    fixture.historyBoundary = historyBoundary
    fixture.observeHistoryBoundary = observeHistoryBoundary
    return children
  }
}))

const session: SessionSnapshot = {
  id: 'session-retained', hostId: 'local', workspacePath: _hygiene_fixturePath("fixture"), label: 'Retained',
  createdAt: _tailFixtureEpoch(0, 0, 1), updatedAt: _tailFixtureEpoch(0, 0, 1), processState: 'running',
  status: { state: 'running', source: 'run-process', observedAt: _tailFixtureEpoch(0, 0, 1) }, latestOutputBytes: 0,
  kind: 'terminal', providerId: null,
  control: { kind: 'terminal', hostId: 'local', runId: 'run-retained', run: { runId: 'run-retained' } }
}
const linkOrigin = { workspaceId: 'workspace', tabGroupId: 'group', tabId: 'tab', regionId: 'region' }
let root: Root | null = null
const controllers: RuntimeController[] = []
const cores: AgentMuxClient[] = []

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  fixture.terminals.length = 0
  fixture.webgl.length = 0
  fixture.receive = null
  fixture.releaseWrite = null
  fixture.reveal = null
  fixture.blockFirstWrite = false
  fixture.proposedGrid = { cols: 80, rows: 24 }
  fixture.historyBoundary = null
  fixture.observeHistoryBoundary = null
  vi.clearAllMocks()
  const original = globalThis.setTimeout
  vi.spyOn(globalThis, 'setTimeout').mockImplementation((callback, delay, ...args) => {
    if (delay === 6_000) fixture.reveal = callback as () => void
    return original(callback, delay, ...args)
  })
  fixture.attach.mockResolvedValue(attachment(replay('before ',0)))
  fixture.detach.mockResolvedValue(undefined)
  fixture.resize.mockImplementation(async (_attachment, cols, rows) => ({ cols, rows }))
  const container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(async () => {
  for (const controller of controllers.splice(0)) controller.resourceSampler.dispose()
  for (const core of cores.splice(0)) await core.dispose()
  await act(async () => root?.unmount())
  root = null
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

vi.mock('@agentmux/client-ui/terminal/live-output', async (original) => {
  const actual = await original<typeof import('@agentmux/client-ui/terminal/live-output')>()
  return { ...actual, TerminalLiveOutputQueue: class extends actual.TerminalLiveOutputQueue { constructor() { super(80) } } }
})

const control = session.control
function controllerFixture(readRunReplay: ReturnType<typeof vi.fn>) {
  const key = JSON.stringify([control.hostId, control.run.runId])
  const client = new AgentMuxClient({ store: new AgentMuxMemoryAgentSessionStore() })
  cores.push(client)
  Object.assign((client as any).kernel, {
    isConnected:()=>true,readOutputRange:async (runId:string,afterByte:number,throughByte:number) =>
      readRunReplay({runId},afterByte,throughByte),
    replay:async (runId:string,afterByte:number) => {
      const result=await readRunReplay({runId},afterByte)
      return {...result,run:{...result.run,pid:42,state:{type:'running'},cols:80,rows:24,latestOutputBytes:result.replay.at(-1)?.endByte ?? afterByte}}
    }
  })
  Object.assign(client, { connected:true,
    resizeTerminal:vi.fn(async (_run,cols,rows)=>({cols,rows})),
    writeTerminalBytes:vi.fn(async()=>({acceptedThroughByte:5})), runtimeIdentity:()=>({instanceId:'owner'}),
    releaseRunAttachment:vi.fn(async()=>{})
  })
  // The actual production method executes; fixture only supplies its established lease and Core.
  const controller = new RuntimeController(new AgentMuxMemoryAgentSessionStore(), async () => { throw Error('The original fixture client is already configured') })
  controllers.push(controller)
  Object.assign(controller, {
    sessionAttachmentOwners: new Map([[key, { control, controlIdentity: '', attachmentIds: new Set(['attachment-retained']) }]]),
    sessionAttachmentLeases: new Map([['attachment-retained', { key, webContentsId: 7 }]]),
    sessionAttachmentTails: new Map(), sessionReplayReads: new Map(), connectedClient: vi.fn(async () => client)
  })
  return { controller,client,key }
}
function replay(data: string | Uint8Array, afterByte: number, firstByte = 0): Pick<AgentMuxRunAttachment, 'replay' | 'gap'> & {run: {runId:string}} {
  const startByte = Math.max(afterByte, firstByte)
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data
  return { run: control.run, gap: afterByte < firstByte ? { requestedAfterByte: afterByte, firstAvailableByte: firstByte } : null,
    replay: startByte < bytes.length ? [{type:'data',runId:control.run.runId,startByte,endByte:bytes.length,data:new TextDecoder().decode(bytes.subarray(startByte)),dataBytes:bytes.subarray(startByte)}] : [] }
}
function attachment(source: SessionReplayResult): SessionAttachResult {
  return {attachmentId:'attachment-retained',currentSize:{cols:80,rows:24},
    session:{...session,latestOutputBytes:source.replay.at(-1)?.endByte ?? 0},
    terminal:{type:'unknown',reason:'origin_unknown'},resizeRevision:0,...source}
}
const initial = Array.from({length:100},(_,i) => `initial-${i}\r\n`).join('')
const tail = Array.from({length:40},(_,i) => `live-${i}\r\n`).join('')
const full = initial + tail
async function mountInitial(data = initial, block = false, overrides: Partial<Parameters<typeof TerminalView>[0]> = {}) {
  fixture.blockFirstWrite = block
  fixture.attach.mockResolvedValue(attachment(replay(data,0)))
  await act(async () => root!.render(createElement(TerminalView,{session,themeId:'graphite',interactiveResize:false,visible:true,autoFocus:false,linkOrigin,...overrides})))
  expect(fixture.terminals).toHaveLength(1)
  if (!block) await waitParsed(data)
  return fixture.terminals[0]!
}
async function waitParsed(expected: string | Uint8Array) {
  const bytes = typeof expected === 'string' ? new TextEncoder().encode(expected) : expected
  expect(bytes.byteLength).toBeGreaterThan(0)
  await act(async () => await vi.waitFor(() => {
    expect(fixture.terminals[0]?.parsedBytes.length).toBeGreaterThan(0)
    expect(Buffer.concat(fixture.terminals[0]!.parsedBytes)).toEqual(Buffer.from(bytes))
  }))
}
async function waitParsedTail(expected: string) {
  expect(expected.length).toBeGreaterThan(0)
  await act(async () => await vi.waitFor(() => {
    expect(fixture.terminals[0]?.parsedBytes.length).toBeGreaterThan(0)
    expect(Buffer.concat(fixture.terminals[0]!.parsedBytes).toString()).toContain(expected)
    expect(Buffer.concat(fixture.terminals[0]!.parsedBytes)).toEqual(Buffer.concat(fixture.terminals[0]!.writtenBytes))
  }))
}
function burst(data: string, startByte: number) {
  expect(fixture.receive).not.toBeNull()
  let cursor=startByte
  for (const line of data.match(/[^\n]*\n/g) ?? []) {
    fixture.receive!({type:'core',hostId:'local',event:{type:'terminal-output',run:control.run,dataBytes:new TextEncoder().encode(line),evidence:{outputByteRange:{startByte:cursor,endByte:cursor+line.length}}}} as RuntimeEvent)
    cursor+=line.length
  }
}

it('suppresses DSR and OSC replies during initial replay and retained backfill, then answers each live query once', async () => {
  const queries = '\x1b[5n\x1b]10;?\x07\r\n'
  const seed = initial + queries
  const retained = seed + queries + tail
  const terminal = await mountInitial(seed)
  expect(fixture.write).not.toHaveBeenCalled()
  terminal.options.theme = { foreground: '#123456' }
  // The bounded live queue drops the oldest queries. Only the retained read restores those bytes.
  fixture.replay.mockResolvedValueOnce(replay(retained, seed.length))
  await act(async () => burst(queries + tail, seed.length))
  await waitParsed(retained)
  expect(fixture.replay).toHaveBeenCalledExactlyOnceWith('attachment-retained', seed.length, retained.indexOf('live-32'))
  expect(fixture.write).not.toHaveBeenCalled()
  await act(async () => burst(queries, retained.length))
  await waitParsed(retained + queries)
  expect(fixture.write.mock.calls).toEqual([
    [control, '\x1b[0n', 'terminal-protocol', expect.anything()],
    [control, '\x1b]10;rgb:1212/3434/5656\x1b\\', 'terminal-protocol', expect.anything()]
  ])
})

it('recovers client live overflow through the actual lease→Core replay seam before parsing live, once, retaining the reading line', async () => {
  const readRunReplay = vi.fn(async (_run,afterByte) => replay(full,afterByte))
  const {controller} = controllerFixture(readRunReplay)
  fixture.replay.mockImplementation((attachmentId,afterByte) => controller.readSessionReplay(7,attachmentId,afterByte))
  const terminal=await mountInitial()
  terminal.scrollToLine(5)
  const reading=terminal.buffer.active.getLine(5)?.translateToString(true)
  await act(async () => burst(tail,initial.length))
  await waitParsed(full)
  expect(readRunReplay).toHaveBeenCalledExactlyOnceWith(control.run,initial.length)
  expect(terminal.written.join('')).toBe(full)
  expect(terminal.buffer.active.viewportY).toBe(5)
  expect(terminal.buffer.active.getLine(5)?.translateToString(true)).toBe(reading)
  expect(document.body.textContent).not.toContain('Earlier scrollback is unavailable')
  expect(Buffer.concat(terminal.parsedBytes)).toEqual(Buffer.from(full))
})

it.each([
  {kind:'UTF-8',head:'中\r\n',split:1,visible:'中'},
  {kind:'ANSI',head:'\x1b[31mANSI-CONTENT\x1b[0m\r\n',split:2,visible:'ANSI-CONTENT'}
])('continues a $kind prefix already parsed before overflow through raw public Core replay', async ({kind,head,split,visible})=>{
  const encoder=new TextEncoder()
  const headBytes=encoder.encode(head)
  const all=encoder.encode(initial+head+tail)
  const readRunReplay=vi.fn(async (_run,afterByte)=>replay(all,afterByte))
  const {controller}=controllerFixture(readRunReplay)
  fixture.replay.mockImplementation((attachmentId,afterByte)=>controller.readSessionReplay(7,attachmentId,afterByte))
  const terminal=await mountInitial()
  const decoder=new TextDecoder()
  const receive=(dataBytes:Uint8Array,startByte:number)=>{
    fixture.receive!({type:'core',hostId:'local',event:{type:'terminal-output',run:control.run,
      dataBytes,
      evidence:{outputByteRange:{startByte,endByte:startByte+dataBytes.byteLength}}}} as RuntimeEvent)
  }
  await act(async()=>receive(headBytes.subarray(0,split),initial.length))
  await waitParsed(all.subarray(0, initial.length+split))
  // The parser consumed a real prefix without a completed character/control sequence.
  expect(terminal.buffer.normal.getLine(100)?.translateToString(true)).toBe('')
  expect(terminal.writtenBytes.at(-1)).toEqual(headBytes.subarray(0,split))
  await act(async()=>{
    receive(headBytes.subarray(split),initial.length+split)
    burst(tail,initial.length+headBytes.byteLength)
  })
  await waitParsed(all)
  expect(readRunReplay).toHaveBeenCalledExactlyOnceWith(control.run,initial.length+split)
  if(kind==='UTF-8') {
    // Core replay starts inside the character. Its independent semantic decoder cannot
    // reconstruct the original prefix; xterm's existing raw parser can continue it.
    expect(replay(all,initial.length+split).replay[0]?.data).toMatch(/^\ufffd/)
  }
  expect(terminal.buffer.normal.getLine(100)?.translateToString(true)).toBe(visible)
  if(kind==='ANSI') {
    const cell=terminal.buffer.normal.getLine(100)?.getCell(0)
    expect(cell?.isFgPalette()).toBeTruthy()
    expect(cell?.getFgColor()).toBe(1)
  }
  expect(Buffer.concat(terminal.writtenBytes)).toEqual(Buffer.from(all))
  expect(document.body.textContent).not.toContain('could not be read')
  expect(document.body.textContent).not.toContain('History gap')
})

it('recovers a startup prefix omitted while replay was pending without advancing past missing bytes first', async () => {
  const startup = Array.from({length:300},(_,i) => `startup-${i}\r\n`).join('')
  const all=initial+startup
  const readRunReplay = vi.fn(async (_run,afterByte) => replay(all,afterByte))
  const {controller} = controllerFixture(readRunReplay)
  fixture.replay.mockImplementation((attachmentId,afterByte) => controller.readSessionReplay(7,attachmentId,afterByte))
  const terminal=await mountInitial(initial,true)
  await act(async () => await vi.waitFor(() => expect(fixture.releaseWrite).not.toBeNull()))
  await act(async () => burst(startup,initial.length))
  expect(terminal.parsedBytes).toEqual([])
  await act(async () => fixture.releaseWrite!())
  await waitParsed(all)
  expect(readRunReplay).toHaveBeenCalledExactlyOnceWith(control.run,initial.length)
  expect(terminal.written.join('')).toBe(all)
})

it('applies a dropped startup owner resize before replay parses alternate rows and columns on the real synchronizer', async () => {
  const alternate='\x1b[?1049h\x1b[40;100HWIDE-CONTENT'
  // Each NUL is a real byte event without changing the screen. This overflows the startup
  // event bound, including the resize and alternate-screen prefix that preceded the tail.
  const padding='\0'.repeat(300)
  const all=initial+alternate+padding
  const ownerSize=vi.spyOn(TerminalViewportSynchronizer.prototype,'acceptOwnerSize')
  const gridAtRead=vi.fn()
  const readRunReplay=vi.fn(async (_run,afterByte)=>{
    const terminal=fixture.terminals[0]!
    gridAtRead({cols:terminal.cols,rows:terminal.rows})
    return replay(all,afterByte)
  })
  const {controller}=controllerFixture(readRunReplay)
  fixture.replay.mockImplementation((attachmentId,afterByte)=>controller.readSessionReplay(7,attachmentId,afterByte))
  const terminal=await mountInitial(initial,true)
  await act(async()=>await vi.waitFor(()=>expect(fixture.releaseWrite).not.toBeNull()))
  expect(ownerSize).toHaveBeenCalledExactlyOnceWith({cols:80,rows:24})
  ownerSize.mockClear()
  fixture.proposedGrid={cols:132,rows:45}
  await act(async()=>{
    fixture.receive!({type:'core',hostId:'local',event:{type:'terminal-resized',run:control.run,cols:132,rows:45,throughByte:initial.length,resizeRevision:1}} as RuntimeEvent)
    let cursor=initial.length
    for(const data of [alternate,...padding]) {
      fixture.receive!({type:'core',hostId:'local',event:{type:'terminal-output',run:control.run,dataBytes:new TextEncoder().encode(data),evidence:{outputByteRange:{startByte:cursor,endByte:cursor+data.length}}}} as RuntimeEvent)
      cursor+=data.length
    }
  })
  expect(ownerSize).not.toHaveBeenCalled()
  await act(async()=>fixture.releaseWrite!())
  await waitParsed(all)
  expect(ownerSize).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({cols:132,rows:45}))
  expect(terminal.buffer.active.type).toBe('alternate')
  expect(terminal.buffer.active.getLine(39)?.translateToString(true).slice(99)).toBe('WIDE-CONTENT')
  expect(gridAtRead).toHaveBeenCalledExactlyOnceWith({cols:132,rows:45})
  expect(readRunReplay).toHaveBeenCalledExactlyOnceWith(control.run,initial.length)
  expect(terminal.written.join('')).toBe(all)
})

it('keeps a genuine Runtime gap visible after successful current-screen repaint', async () => {
  const floor=initial.length+tail.indexOf('live-20')
  const readRunReplay = vi.fn(async (_run,afterByte) => replay(full,afterByte,floor))
  const {controller} = controllerFixture(readRunReplay)
  fixture.replay.mockImplementation((attachmentId,afterByte) => controller.readSessionReplay(7,attachmentId,afterByte))
  const terminal=await mountInitial()
  await act(async () => burst(tail,initial.length))
  await waitParsed(initial+tail.slice(tail.indexOf('live-20')))
  expect(terminal.written.join('')).toBe(initial+tail.slice(tail.indexOf('live-20')))
  const fact=document.querySelector('.terminal-service-window .terminal-gap-details')
  expect(fact).not.toBeNull()
  expect(fact?.textContent).toContain('no longer retained')
  expect(document.body.textContent).not.toContain('could not be read')
})

it.each(['backfill', 'retry'])('reads the surviving suffix after a gap-only page during %s', async mode => {
  const expired = initial + 'expired'
  const retained = expired + 'surviving'
  const read = vi.fn()
  if (mode === 'retry') read.mockResolvedValueOnce(replay('', 0))
  read.mockResolvedValueOnce({ run: control.run, replay: [], gap: { requestedAfterByte: initial.length, firstAvailableByte: expired.length } })
    .mockResolvedValueOnce(replay(retained, expired.length))
  const { controller } = controllerFixture(read)
  fixture.replay.mockImplementation((lease, after, through) => controller.readSessionReplay(7, lease, after, through))
  const terminal = await mountInitial()
  await act(async () => burst('fresh\r\n', retained.length))
  await waitParsedTail('fresh\r\n')
  if (mode === 'retry') {
    const retry = [...document.querySelectorAll<HTMLButtonElement>('.terminal-service-window button')]
      .find(button => button.textContent === 'Retry reading history')
    await act(async () => retry!.click())
    expect(document.querySelector('.terminal-history-recovered pre')?.textContent).toBe('surviving')
    expect(terminal.written.join('')).not.toContain('surviving')
  } else {
    expect(terminal.written.join('')).toContain('survivingfresh')
  }
  expect(terminal.written.join('')).not.toContain('expired')
  expect(document.body.textContent).toContain('no longer retained')
  expect(read.mock.calls.slice(-2)).toEqual([[control.run, initial.length, retained.length], [control.run, expired.length, retained.length]])
})

it('times out an optional read, keeps parsing later live bytes, and admits no duplicate pending Core read', async () => {
  let settle!: (value: ReturnType<typeof replay>)=>void
  const readRunReplay=vi.fn(() => new Promise<ReturnType<typeof replay>>(resolve=>{settle=resolve}))
  const {controller}=controllerFixture(readRunReplay)
  fixture.replay.mockImplementation((attachmentId,afterByte) => controller.readSessionReplay(7,attachmentId,afterByte))
  const terminal=await mountInitial()
  await act(async () => burst(tail,initial.length))
  await act(async () => await vi.waitFor(() => expect(readRunReplay).toHaveBeenCalledOnce()))
  // Captured deadline is the recovery timer; it doesn't require faking the xterm parser clock.
  await act(async () => fixture.reveal!())
  await waitParsedTail('live-39\r\n')
  expect(document.body.textContent).toContain('Earlier output may still be available.')
  expect(document.body.textContent).toContain('Live input remains available.')
  expect(document.body.textContent).not.toContain('Runtime reported a history gap')
  const later=tail.replaceAll('live','more')
  await act(async () => burst(later,full.length))
  await waitParsedTail('more-39\r\n')
  expect(readRunReplay).toHaveBeenCalledOnce()
  expect(terminal.written.join('')).toContain('more-39')
  await act(async () => { settle(replay(full,initial.length)); await Promise.resolve() })
})

it('binds replay to the current lease, refuses a different renderer/Run and keeps resize/input independent of pending history', async () => {
  let settle!: (value: ReturnType<typeof replay>)=>void
  const readRunReplay=vi.fn(() => new Promise<ReturnType<typeof replay>>(resolve=>{settle=resolve}))
  const {controller,client}=controllerFixture(readRunReplay)
  const denied=controller.readSessionReplay(8,'attachment-retained',0).catch(error=>error)
  await new Promise(resolve=>setTimeout(resolve,0))
  expect(readRunReplay).not.toHaveBeenCalled()
  expect(await denied).toMatchObject({message:expect.stringContaining('lease')})
  const pending=controller.readSessionReplay(7,'attachment-retained',0)
  await Promise.resolve()
  const busy=controller.readSessionReplay(7,'attachment-retained',100).catch(error=>error)
  await new Promise(resolve=>setTimeout(resolve,0))
  expect(readRunReplay).toHaveBeenCalledOnce()
  expect(await busy).toMatchObject({message:expect.stringContaining('still pending')})
  expect(await controller.resizeSessionAttachment(7,'attachment-retained',90,30)).toEqual({cols:90,rows:30})
  await controller.write(control,'input','user')
  expect(client.writeTerminalBytes).toHaveBeenCalledWith(control.run,'input',undefined)
  expect(client.resizeTerminal).toHaveBeenCalledWith(control.run,90,30)
  expect(readRunReplay).toHaveBeenCalledOnce()
  settle(replay(full,0)); await pending
  readRunReplay.mockResolvedValueOnce({...replay(full,0),run:{runId:'different'}})
  await expect(controller.readSessionReplay(7,'attachment-retained',0)).rejects.toThrow('original Run and Session')
  readRunReplay.mockResolvedValueOnce(replay(full,0))
  await expect(controller.readSessionReplay(7,'attachment-retained',0)).resolves.toMatchObject({gap:null})
})

it('reports actual normal row limits and alternate semantics without inventing Provider history', () => {
  expect(terminalHistoryBoundary({type:'normal',length:5_024},24,5_000)).toContain('5000')
  expect(terminalHistoryBoundary({type:'normal',length:200},24,5_000)).toBeNull()
  expect(terminalHistoryBoundary({type:'alternate',length:24},24,5_000)).toContain('no terminal scrollback')
})

it('shows alternate semantics from the actual parser without transferring alternate output to normal history', async () => {
  const terminal=await mountInitial()
  const normalLength=terminal.buffer.normal.length
  const alternate='\x1b[?1049h'+Array.from({length:40},(_,i)=>`alternate-${i}\r\n`).join('')
  fixture.replay.mockResolvedValue(replay(initial+alternate,initial.length))
  await act(async()=>burst(alternate,initial.length))
  await waitParsed(initial+alternate)
  expect(terminal.buffer.active.type).toBe('alternate')
  expect(terminal.buffer.active.baseY).toBe(0)
  expect(terminal.buffer.normal.length).toBe(normalLength)
  await act(async () => { fixture.observeHistoryBoundary!() })
  expect(fixture.historyBoundary).toContain('full-screen buffer')
  expect(fixture.historyBoundary).toContain('no terminal scrollback')
})

it('lets a replacement pane read while the original lease still has a pending read', async () => {
  let settleOriginal!: (value:ReturnType<typeof replay>)=>void
  let settleReplacement!: (value:ReturnType<typeof replay>)=>void
  const readRunReplay=vi.fn(async()=>replay(full,100))
    .mockImplementationOnce(()=>new Promise(resolve=>{settleOriginal=resolve}))
    .mockImplementationOnce(()=>new Promise(resolve=>{settleReplacement=resolve}))
  const {controller,key}=controllerFixture(readRunReplay)
  const pending=controller.readSessionReplay(7,'attachment-retained',0)
  await Promise.resolve()
  await controller.detachSession(7,'attachment-retained')
  Object.assign(controller,{
    sessionAttachmentOwners:new Map([[key,{control,controlIdentity:'',attachmentIds:new Set(['replacement'])}]]),
    sessionAttachmentLeases:new Map([['replacement',{key,webContentsId:9}]])
  })
  const replacement=controller.readSessionReplay(9,'replacement',100)
  await vi.waitFor(()=>expect(readRunReplay).toHaveBeenCalledTimes(2))
  settleOriginal(replay(full,0)); await pending
  await expect(controller.readSessionReplay(9,'replacement',100)).rejects.toThrow('still pending')
  settleReplacement(replay(full,100))
  await expect(replacement).resolves.toMatchObject({gap:null})
  expect(readRunReplay).toHaveBeenCalledTimes(2)
})

it.each(['complete','partial'])('deduplicates %s overlapping Core replay before parsing later queued output', async (overlap) => {
  const start=overlap==='complete'?0:initial.length-100
  const readRunReplay=vi.fn(async()=>replay(full,start))
  const {controller}=controllerFixture(readRunReplay)
  fixture.replay.mockImplementation((attachmentId,afterByte)=>controller.readSessionReplay(7,attachmentId,afterByte))
  const terminal=await mountInitial()
  await act(async()=>burst(tail,initial.length))
  await waitParsed(full)
  expect(readRunReplay).toHaveBeenCalledExactlyOnceWith(control.run,initial.length)
  expect(terminal.written.join('')).toBe(full)
  expect(Buffer.concat(terminal.parsedBytes)).toEqual(Buffer.from(full))
})

it('parses a retained suffix on the new grid when the Core read spans a queued resize', async () => {
  const initialText = 'original ', before = 'before resize ', after = 'after resize\r\n'
  const throughByte = initialText.length + before.length
  const {controller}=controllerFixture(vi.fn(async(_run,afterByte)=>replay(initialText+before+after,afterByte)))
  fixture.replay.mockImplementation((attachmentId,afterByte)=>controller.readSessionReplay(7,attachmentId,afterByte))
  const terminal=await mountInitial(initialText)
  const writes: Array<{ cols: number; text: string }> = []
  const write = terminal.write.bind(terminal)
  vi.spyOn(terminal, 'write').mockImplementation((bytes, callback) => {
    writes.push({ cols: terminal.cols, text: typeof bytes === 'string' ? bytes : new TextDecoder().decode(bytes) })
    write(bytes, callback)
  })
  await act(async()=>{
    resizeBeforeLive(throughByte)
    burst(after,throughByte)
  })
  await waitParsedTail(after)
  expect(writes).toEqual([{ cols: 80, text: before }, { cols: 132, text: after }])
  expect(Buffer.concat(terminal.parsedBytes)).toEqual(Buffer.from(initialText+before+after))
})

function resizeBeforeLive(throughByte: number) {
  fixture.receive!({ type: 'core', hostId: 'local', event: { type: 'terminal-resized', run: control.run,
    cols: 132, rows: 45, throughByte, resizeRevision: 1 } } as RuntimeEvent)
}

it('finishes a 64 KiB page and its last byte before resizing, then parses the queued live output once', async () => {
  const seed = '\x1b[?1049h'
  // The final H must clamp column 120 to 80 on the old grid. The live move uses the new grid.
  const first = seed + '\x1b[1;120'.padStart(64 * 1024, '\0')
  const retained = first + 'H'
  const live = 'A\x1b[2;120HB\r\n'
  const read = vi.fn(async (_run, after) => replay(retained, after))
    .mockResolvedValueOnce(replay(first, seed.length))
  const { controller } = controllerFixture(read)
  fixture.replay.mockImplementation((lease, after, through) => controller.readSessionReplay(7, lease, after, through))
  const terminal = await mountInitial(seed)
  await act(async () => {
    resizeBeforeLive(retained.length)
    burst(live, retained.length)
  })
  await waitParsedTail(live)
  expect(read.mock.calls).toEqual([[control.run, seed.length, retained.length], [control.run, first.length, retained.length]])
  expect(terminal.buffer.active.getLine(0)?.getCell(79)?.getChars()).toBe('A')
  expect(terminal.buffer.active.getLine(1)?.getCell(119)?.getChars()).toBe('B')
  expect(terminal.written.join('')).toBe(retained + live)
  expect(document.body.textContent).not.toContain('Retry reading history')
})

it.each(['empty', 'failed', 'empty before resize'])('keeps live input and retries only the unread suffix when the second read is %s', async outcome => {
  const resize = outcome === 'empty before resize'
  // Replaying G on the new grid would move to column 120. An uncancelled CSI would swallow the f in fresh.
  const first = initial + 'recovered\r\n' + (resize ? '\x1b[120' : '')
  const missing = resize ? 'G' : 'still missing\r\n'
  const live = 'fresh\r\n'
  const original = first + missing + live
  const read = vi.fn(async (_run, after) => replay(original, after))
    .mockResolvedValueOnce(replay(first, initial.length))
  if (outcome === 'failed') read.mockRejectedValueOnce(new Error('History read failed'))
  else read.mockResolvedValueOnce(replay('', 0))
  const { controller } = controllerFixture(read)
  fixture.replay.mockImplementation((lease, after, through) => controller.readSessionReplay(7, lease, after, through))
  const terminal = await mountInitial()
  const startRow = terminal.buffer.active.baseY + terminal.buffer.active.cursorY
  const throughByte = first.length + missing.length
  await act(async () => {
    if (resize) resizeBeforeLive(throughByte)
    burst(live, throughByte)
  })
  await waitParsedTail(live)
  await act(async () => { terminal.input('k', true); burst('later\r\n', original.length) })
  await waitParsedTail('later\r\n')
  expect(fixture.write).toHaveBeenCalledExactlyOnceWith(control, 'k', 'user', expect.anything())
  if (resize) expect(terminal.cols).toBe(132)
  expect([0, 1, 2].map(offset => terminal.buffer.active.getLine(startRow + offset)?.translateToString(true)))
    .toEqual(['recovered', 'fresh', 'later'])
  expect(read.mock.calls).toEqual([[control.run, initial.length, throughByte], [control.run, first.length, throughByte]])
  expect(document.body.textContent).toContain('Earlier output may still be available.')
  expect(document.body.textContent).not.toContain('Runtime reported a history gap')
  expect(document.querySelector('.terminal-gap-details')).toBeNull()
  const before = terminal.written.join('')
  expect(before).toContain(first)
  expect(before).not.toContain(missing)
  const retry = [...document.querySelectorAll<HTMLButtonElement>('.terminal-service-window button')]
    .find(button => button.textContent === 'Retry reading history')
  await act(async () => retry!.click())
  expect(read.mock.calls.map(call => call[1])).toEqual([initial.length, first.length, first.length])
  expect(document.querySelector('.terminal-history-recovered pre')?.textContent).toBe(missing)
  expect(terminal.written.join('')).toBe(before)
})

it('treats an empty no-Gap Core read as unknown continuity, keeping live output and a truthful failure notice', async () => {
  const readRunReplay=vi.fn(async()=>({...replay('',0),run:control.run}))
  const {controller}=controllerFixture(readRunReplay)
  fixture.replay.mockImplementation((attachmentId,afterByte)=>controller.readSessionReplay(7,attachmentId,afterByte))
  const terminal=await mountInitial()
  await act(async()=>burst(tail,initial.length))
  await waitParsedTail('live-39\r\n')
  expect(readRunReplay).toHaveBeenCalledExactlyOnceWith(control.run,initial.length)
  expect(terminal.written.join('')).not.toBe(full)
  expect(terminal.written.join('')).toContain('live-39')
  expect(document.body.textContent).toContain('Earlier output may still be available.')
  expect(document.body.textContent).not.toContain('Runtime reported a history gap')
  expect(document.querySelector('.terminal-replay-gap--compact')).toBeNull()
})

it.each(['read-only','exited'])('does not advertise live input after a failed optional history read in a %s terminal', async (mode)=>{
  const readRunReplay=vi.fn(async()=>({...replay('',0),run:control.run}))
  const {controller}=controllerFixture(readRunReplay)
  fixture.replay.mockImplementation((attachmentId,afterByte)=>controller.readSessionReplay(7,attachmentId,afterByte))
  const terminal=await mountInitial(initial,false,mode==='read-only'?{readOnly:true}:{session:{...session,processState:'exited'}})
  await act(async()=>burst(tail,initial.length))
  await waitParsedTail('live-39\r\n')
  expect(terminal.written.join('')).toContain('live-39')
  expect(document.body.textContent).toContain('Earlier output may still be available.')
  expect(document.body.textContent).toContain('This terminal is not currently accepting input.')
  expect(document.body.textContent).not.toContain('Live input remains available.')
})

it('uses byte suffixes for multibyte partial overlap and never advances an empty replay cursor to the requested future byte', async()=> {
  const body='先前✅\r\n后续🙂\r\n'
  const prior='先前✅\r\n'
  const cursor=new TextEncoder().encode(prior).length
  const throughByte=new TextEncoder().encode(body).length
  const write=vi.fn(async()=>{})
  const result=await recoverTerminalRetainedOutput({cursor,throughByte,read:async()=>replay(body,0),write})
  expect(write).toHaveBeenCalledExactlyOnceWith(new TextEncoder().encode('后续🙂\r\n'))
  expect(result).toEqual({cursor:throughByte,gap:false,incomplete:false})
  write.mockClear()
  const empty=await recoverTerminalRetainedOutput({cursor,throughByte,read:async()=>({replay:[],gap:null}),write})
  expect(write).not.toHaveBeenCalled()
  expect(empty).toEqual({cursor,gap:false,incomplete:true})
})


it.each([2, 16])('borrows whole retained batches without first copying all %i buffers', async count => {
  const size = TERMINAL_REPLAY_BATCH_BYTES
  const chunks = Array.from({ length: count }, (_, i) => ({
    ...replay(new Uint8Array(size).fill(65 + i), 0).replay[0]!, startByte: i * size, endByte: (i + 1) * size
  }))
  const written: Uint8Array[] = []
  const result = await recoverTerminalRetainedOutput({
    cursor: 0, throughByte: size * count, read: async () => ({ replay: chunks, gap: null }),
    write: async bytes => { written.push(bytes) }
  })
  expect(result).toEqual({ cursor: size * count, gap: false, incomplete: false })
  expect(written).toHaveLength(count)
  for (const [i, bytes] of written.entries()) {
    expect(bytes.byteLength).toBe(size)
    expect(bytes.buffer === chunks[i]!.dataBytes.buffer).toBe(true)
  }
})

it('checks a late undeclared gap before writing even the first complete replay batch', async () => {
  const size = TERMINAL_REPLAY_BATCH_BYTES
  const first = replay(new Uint8Array(size), 0).replay[0]!
  const last = { ...replay('x', 0).replay[0]!, startByte: size + 1, endByte: size + 2 }
  const write = vi.fn(async () => {})
  await expect(recoverTerminalRetainedOutput({
    cursor: 0, throughByte: last.endByte, read: async () => ({ replay: [first, last], gap: null }), write
  })).rejects.toThrow('continuous byte range')
  expect(write).not.toHaveBeenCalled()
})

it.each(['retained', 'evicted', 'incomplete'] as const)('retries the exact missed interval in place after live output advances (%s)', async outcome => {
  let finish!: (value: ReturnType<typeof replay>) => void
  const read = vi.fn().mockResolvedValueOnce(replay('', 0))
    .mockImplementationOnce(() => new Promise<ReturnType<typeof replay>>(resolve => { finish = resolve }))
  const { controller } = controllerFixture(read)
  fixture.replay.mockImplementation((lease, after, through) => controller.readSessionReplay(7, lease, after, through))
  const terminal = await mountInitial()
  terminal.scrollToLine(5)
  const anchor = terminal.buffer.active.getLine(5)?.translateToString(true)
  const missing = 'Missing output\r\n\x1b[5n'
  const original = initial + missing + 'fresh\r\n'
  await act(async () => burst('fresh\r\n', initial.length + missing.length))
  await waitParsedTail('fresh\r\n')
  const retry = [...document.querySelectorAll<HTMLButtonElement>('.terminal-service-window button')]
    .find(button => button.textContent === 'Retry reading history')
  expect(retry).toBeDefined()
  await act(async () => { retry!.click(); retry!.click() })
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2))
  expect(read.mock.calls).toEqual([[control.run, initial.length, initial.length + missing.length], [control.run, initial.length, initial.length + missing.length]])
  expect(retry!.disabled).toBe(true)
  await act(async () => burst('later\r\n', original.length))
  await waitParsedTail('later\r\n')
  const before = terminal.written.join('')
  await act(async () => {
    finish(outcome === 'incomplete' ? replay('', 0)
      : replay(original, initial.length, outcome === 'evicted' ? initial.length + missing.length : 0))
  })
  if (outcome === 'retained') {
    expect(document.querySelector('.terminal-history-recovered pre')?.textContent).toBe(missing)
    expect(document.body.textContent).not.toContain('Retry reading history')
    expect(document.body.textContent).not.toContain('Earlier output may still be available.')
    const close = [...document.querySelectorAll<HTMLButtonElement>('.terminal-service-window button')]
      .find(button => button.textContent === 'Close output')
    expect(close).toBeDefined()
    await act(async () => close!.click())
    expect(document.querySelector('.terminal-history-recovered')).toBeNull()
  } else if (outcome === 'evicted') {
    expect(document.querySelector('.terminal-gap-details')?.textContent).toContain('no longer retained')
    expect(document.body.textContent).not.toContain('Retry reading history')
  } else {
    expect(document.body.textContent).toContain('No continuous output was returned')
    expect(retry!.disabled).toBe(false)
  }
  expect(terminal.written.join('')).toBe(before)
  expect(terminal.buffer.active.viewportY).toBe(5)
  expect(terminal.buffer.active.getLine(5)?.translateToString(true)).toBe(anchor)
  expect(fixture.terminals).toEqual([terminal])
  expect(fixture.attach).toHaveBeenCalledOnce()
  expect(fixture.detach).not.toHaveBeenCalled()
})

it('limits each explicit history read to one replay batch and ends at the original cut', async () => {
  const { terminalHistoryPage } = await import('../src/renderer/src/lib/terminal-replay')
  const prefix = 'x'.repeat(TERMINAL_REPLAY_BATCH_BYTES)
  const bytes = prefix + 'last' + 'unrelated'.repeat(100_000)
  const range = { afterByte: 0, throughByte: prefix.length + 4 }
  const first = terminalHistoryPage(range, replay(bytes, 0), control.run.runId)
  expect(first.page).toEqual({ start: 0, end: prefix.length, text: prefix })
  const last = terminalHistoryPage(first, replay(bytes, prefix.length), control.run.runId)
  expect(last.page).toEqual({ start: prefix.length, end: range.throughByte, text: 'last' })
  expect(terminalHistoryPage(range, replay(bytes, 0), 'foreign-run').page).toBeUndefined()
  expect(terminalHistoryPage(range, { replay: [], gap: { requestedAfterByte: 5, firstAvailableByte: 10 } }, control.run.runId).firstAvailableByte).toBeUndefined()
})

it.each([1, 2])('continues a Chinese character split after %i byte(s) across a failed page read', async split => {
  const prefix = 'x'.repeat(TERMINAL_REPLAY_BATCH_BYTES - split)
  const bytes = new TextEncoder().encode(initial + prefix + '中文\x1b[5n')
  const cut = initial.length + TERMINAL_REPLAY_BATCH_BYTES
  const read = vi.fn().mockResolvedValueOnce(replay('', 0))
    .mockResolvedValueOnce(replay(bytes, initial.length))
    .mockResolvedValueOnce(replay('', 0))
    .mockResolvedValueOnce(replay(bytes, cut))
  const { controller } = controllerFixture(read)
  fixture.replay.mockImplementation((lease, after, through) => controller.readSessionReplay(7, lease, after, through))
  const terminal = await mountInitial()
  await act(async () => burst('fresh\r\n', bytes.length))
  await waitParsedTail('fresh\r\n')
  const before = terminal.written.join('')
  const action = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('.terminal-service-window button')]
    .find(button => button.textContent === label)
  const output = () => document.querySelector('.terminal-history-recovered pre')?.textContent
  await act(async () => action('Retry reading history')!.click())
  expect(output()?.length).toBe(prefix.length)
  expect(output()).toBe(prefix)
  expect(action('Close output')).toBeUndefined()
  await act(async () => action('Read next part')!.click())
  expect(document.body.textContent).toContain('No continuous output was returned')
  expect(action('Close output')).toBeUndefined()
  expect(output()).toBe(prefix)
  await act(async () => action('Read next part')!.click())
  expect(read.mock.calls.map(call => call.slice(1))).toEqual([[initial.length, bytes.length], [initial.length, cut], [cut, bytes.length], [cut, bytes.length]])
  expect(output()).toBe('中文\x1b[5n')
  expect(terminal.written.join('')).toBe(before)
  await act(async () => action('Close output')!.click())
  expect(output()).toBeUndefined()
})

it('flushes a truncated final character and never joins UTF-8 across a reported history gap', async () => {
  const { terminalHistoryPage } = await import('../src/renderer/src/lib/terminal-replay')
  const bytes = new Uint8Array([0xe4, 0xb8, 0xad])
  const read = (throughByte: number) => terminalHistoryPage(
    { afterByte: 0, throughByte }, replay(bytes.subarray(0, 1), 0), control.run.runId)
  expect(read(1).page?.text).toBe('\ufffd')
  const partial = read(3)
  expect(partial.page?.text).toBe('')
  const next = terminalHistoryPage(partial, replay(bytes, 1, 2), control.run.runId)
  expect(next.firstAvailableByte).toBe(2)
  expect(next.page?.text).toBe('\ufffd')
})
