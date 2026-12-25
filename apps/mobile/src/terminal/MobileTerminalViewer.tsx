import { MobileNotice, MobileNoticeScope } from '../notices/MobileNotice'
import { TextInput } from '@agentmux/client-ui/input'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { Terminal, type ITheme } from '@xterm/xterm'
import { activateTerminalUnicodeWidth, TERMINAL_PARSER_OPTIONS, UNICODE_WIDTH_VERSION } from '@agentmux/terminal-semantics'
import { activateTerminalImages } from '@agentmux/client-ui/terminal/images'
import { hasMobileTerminalReader, mobileTerminalActions, type MobileTerminalClient } from '../conversation/mobile-conversation-client'
import type { ClientUiPlatform } from '@agentmux/client-ui/platform'
import type { MobileConnection } from '../conversation/MobileConversationSurface'
import { createMobileTerminalReader, type MobileTerminalReading } from './reader'
import { createMobileTerminalControl, type MobileTerminalControlState } from './control'
import { subscribeTerminalInput } from '@agentmux/client-ui/terminal/input'
import { bindMobileTerminalGestures, MOBILE_TERMINAL_FONT_DEFAULT } from './gestures'
import { MobileTerminalSearch } from './MobileTerminalSearch'
import '@xterm/xterm/css/xterm.css'
import './terminal.css'
import { MobileSheetHeader } from '../navigation/MobileSheetHeader'

// Hosted Attachment release is Run-scoped within this SDK. In-flight opens
// know only their Session. A returning reader must wait for its own predecessor
// (also across remounts), never for another SDK or Session.
const releasing = new WeakMap<MobileTerminalClient, Map<string, Promise<void>>>()
function retireReader(client: MobileTerminalClient, id: string, reader: ReturnType<typeof createMobileTerminalReader>) {
  const pending = releasing.get(client) ?? new Map<string, Promise<void>>()
  releasing.set(client, pending)
  const release = reader.dispose().finally(() => { if (pending.get(id) === release) pending.delete(id) })
  pending.set(id, release)
}

const unknownSources = new WeakMap<MobileTerminalClient, number>()
let nextSource = 0
function sourceIdentity(client: MobileTerminalClient) {
  const runtimeId = client.runtimeOwnerIdentity?.()?.runtimeId
  if (runtimeId) return runtimeId
  // This number is local to the mounted SDK. Never persist it as an owner.
  if (!unknownSources.has(client)) unknownSources.set(client, ++nextSource)
  return unknownSources.get(client)!
}

const idleInput: MobileTerminalControlState = { mode: 'watch', phase: 'idle', queuedBytes: 0, queuedResize: null,
  message: '观看不发送输入，终端大小跟随远端。', storageIssue: null, notice: null }
const idleReading: MobileTerminalReading = { phase: 'unavailable', message: '还没有终端输出。请选择一个对话并连接 Mac。', historyBoundary: null, notice: null }
const noticeSummary = (message: string) => message.split(/[；。]/u, 1)[0]

/** Fixed 7-column keypad: movement on the first row, control on the second, so Esc, the arrows,
 * Ctrl-C and Enter keep their positions on every width. Bytes are the original terminal encodings. */
const MOBILE_TERMINAL_KEYS = [
  ['Esc', '\x1b', null, false], ['←', '\x1b[D', 'control.key-left', false], ['↑', '\x1b[A', 'control.key-up', false], ['↓', '\x1b[B', 'control.key-down', false],
  ['→', '\x1b[C', 'control.key-right', false], ['Tab', '\t', null, false], ['Enter', '\r', null, false],
  ['Ctrl-C', '\x03', null, true]
] as const

export function MobileTerminalViewer({ client, agentSessionId, targetRuntimeId, connection, platform, visible, inputActive = visible, terminalPalette }: {
  client: MobileTerminalClient | null
  agentSessionId: string | null; targetRuntimeId?: string | null | undefined; connection: MobileConnection
  platform: ClientUiPlatform; visible: boolean; inputActive?: boolean; terminalPalette?: ITheme | undefined
}) {
  // undefined is the local Source. An unresolved member (null) must never
  // borrow its namesake on the Source, even while its SDK is still connecting.
  const localRuntime = useRef<string | number | undefined>(undefined)
  const actions = mobileTerminalActions(client)
  const local = targetRuntimeId === undefined
  const source = local ? client ? sourceIdentity(client) : localRuntime.current : targetRuntimeId
  const runtimeId = typeof source === 'string' ? source : undefined
  useLayoutEffect(() => { if (local && source) localRuntime.current = source }, [local, source])
  const scope = JSON.stringify([local ? 'source' : 'member', source, agentSessionId])
  const paletteRef = useRef(terminalPalette); paletteRef.current = terminalPalette
  const container = useRef<HTMLDivElement>(null)
  const terminal = useRef<Terminal | null>(null)
  const canvasSession = useRef<string | null>(null)
  const [currentCanvas, setCurrentCanvas] = useState<Terminal | null>(null)
  const reader = useRef<ReturnType<typeof createMobileTerminalReader> | null>(null)
  const control = useRef<ReturnType<typeof createMobileTerminalControl> | null>(null)
  const controls = useRef(new Map<string, ReturnType<typeof createMobileTerminalControl>>())
  const selectedSession = useRef(scope); selectedSession.current = scope
  const [inputState, setInputState] = useState(idleInput)
  const [sizeOpen, setSizeOpen] = useState(false)
  const [keysOpen, setKeysOpen] = useState(true)
  const [cols, setCols] = useState('80'), [rows, setRows] = useState('24')
  const visibleRef = useRef(visible); visibleRef.current = visible
  const [reading, setReading] = useState(idleReading)
  const [copyFeedback, setCopyFeedback] = useState<{ message: string; issue: boolean } | null>(null)
  const gestures = useRef<ReturnType<typeof bindMobileTerminalGestures> | null>(null)
  const [fontSize, setFontSize] = useState(MOBILE_TERMINAL_FONT_DEFAULT)
  const [renderIssue, setRenderIssue] = useState<string | null>(null)
  const [readingOpen, setReadingOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  useLayoutEffect(() => {
    if (canvasSession.current === scope) return
    terminal.current?.dispose(); terminal.current = null; setCurrentCanvas(null); canvasSession.current = scope
    setReading(idleReading); setInputState(idleInput); setCopyFeedback(null); setRenderIssue(null)
    setReadingOpen(false); setSizeOpen(false); setSearchOpen(false)
  }, [scope])
  useEffect(() => {
    gestures.current?.reset()
    if (!container.current || !agentSessionId || !visible || terminal.current) return
    const canvas = new Terminal({ cols: 80, rows: 24, scrollback: 10_000, fontSize, lineHeight: 1.15, ...TERMINAL_PARSER_OPTIONS,
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', disableStdin: true,
      altClickMovesCursor: false, mouseEventsRequireAlt: true, cursorBlink: false, cursorInactiveStyle: 'none', scrollOnUserInput: false,
      windowOptions: {}, theme: paletteRef.current ?? { background: '#151b1b', foreground: '#dce4e0', selectionBackground: '#bedbba40' } })
    canvas.open(container.current)
    const unicode = activateTerminalUnicodeWidth(canvas)
    let renderWarning = unicode === UNICODE_WIDTH_VERSION ? null : '终端字宽设置没有生效，部分符号可能错位。'
    try { activateTerminalImages(canvas) }
    catch (error) {
      console.warn('[terminal] Inline graphics unavailable', error)
      renderWarning = [renderWarning, '终端图片暂时无法显示。'].filter(Boolean).join('')
    }
    setRenderIssue(renderWarning ? `${renderWarning}输出和输入仍可使用。` : null)
    if (canvas.textarea) { canvas.textarea.readOnly = true; canvas.textarea.tabIndex = -1; canvas.textarea.inputMode = 'none' }
    // Terminal output cannot read/write the OS clipboard. Copy requires the explicit button below.
    canvas.parser.registerOscHandler(52, () => true)
    terminal.current = canvas
    setCurrentCanvas(canvas)
  }, [scope, agentSessionId, visible])
  useEffect(() => { if (terminal.current && terminalPalette) terminal.current.options.theme = terminalPalette }, [terminalPalette])
  useEffect(() => {
    const canvas = currentCanvas, element = container.current
    if (!canvas || !element || !visible) return
    const binding = bindMobileTerminalGestures({ element, canvas,
      isVisible: () => visibleRef.current,
      isControl: () => {
        const facts = control.current?.facts()
        return canvas.options.disableStdin === false && facts?.mode === 'control' && facts.phase !== 'unknown'
      },
      reportFont: setFontSize })
    gestures.current = binding
    return () => { binding.dispose(); if (gestures.current === binding) gestures.current = null }
  }, [currentCanvas, visible])
  useEffect(() => () => {
    terminal.current?.dispose(); terminal.current = null
    for (const binding of controls.current.values()) binding.dispose()
    controls.current.clear(); control.current = null
  }, [])
  useLayoutEffect(() => {
    const canvas = currentCanvas
    if (!canvas || canvas !== terminal.current || !client || !agentSessionId) return
    if (!hasMobileTerminalReader(client)) {
      const message = '原连接尚未提供终端输出，已读内容保留。'
      setReading({ phase: 'unavailable', message, notice: message, historyBoundary: null })
      return
    }
    let disposed = false
    let binding: ReturnType<typeof createMobileTerminalReader> | null = null
    const start = () => {
      if (disposed) return
      binding = createMobileTerminalReader({ client, agentSessionId, canvas, report: setReading,
        sameSource: () => local ? sourceIdentity(client) === source : (client.runtimeOwnerIdentity?.()?.runtimeId ?? source) === source })
      reader.current = binding
      binding.setVisible(visibleRef.current)
    }
    const previous = releasing.get(client)?.get(scope)
    if (previous) {
      const message = '正在等待这个终端的上一次观察结束。'
      setReading({ phase: 'pending', message, notice: message, historyBoundary: null })
      void previous.then(start)
    } else start()
    return () => {
      disposed = true
      if (reader.current === binding) reader.current = null
      if (binding) retireReader(client, scope, binding)
    }
  }, [client, scope, local, source, agentSessionId, currentCanvas])
  useLayoutEffect(() => {
    const canvas = currentCanvas
    if (!canvas || canvas !== terminal.current || !agentSessionId) { control.current = null; return }
    let binding = controls.current.get(scope)
    if (!binding && client) {
      binding = createMobileTerminalControl({ client, agentSessionId, targetRuntimeId: runtimeId, local, report: state => {
        // A late ACK for another selected Session must not change this Session's controls.
        if (selectedSession.current === scope) setInputState(state)
      } })
      controls.current.set(scope, binding)
    } else if (binding) binding.rebind(client)
    if (!binding) { control.current = null; return }
    control.current = binding
    const input = subscribeTerminalInput(canvas, (data, source) => {
      if (selectedSession.current === scope) binding.send(data, source)
    })
    return () => {
      input.dispose()
      const retained = binding.facts()
      if (selectedSession.current !== scope && !retained.pending && !retained.queuedBytes && !retained.queuedResize) {
        binding.dispose(); controls.current.delete(scope)
      } else binding.rebind(null)
      if (control.current === binding) control.current = null
    }
  }, [client, scope, local, runtimeId, agentSessionId, currentCanvas])
  // A covering dialog pauses only UI input. The retained workface still owns its passive read lease.
  useLayoutEffect(() => {
    reader.current?.setVisible(visible)
    if (!visible || !inputActive || connection.state !== 'connected') control.current?.watch()
  }, [visible, inputActive, connection.state])
  useEffect(() => {
    const canvas = currentCanvas
    if (!canvas) return
    // React may still render the previous Session's mode while the new canvas is
    // mounted. Only this selected Session's actual intent owner can admit input.
    const enabled = actions.write && visible && inputActive && connection.state === 'connected' && inputState.mode === 'control' && inputState.phase !== 'unknown'
      && control.current === controls.current.get(scope) && control.current?.facts().mode === 'control' && control.current.facts().phase !== 'unknown'
    canvas.options.disableStdin = !enabled
    canvas.options.mouseEventsRequireAlt = !enabled
    if (canvas.textarea) {
      canvas.textarea.readOnly = !enabled; canvas.textarea.tabIndex = enabled ? 0 : -1; canvas.textarea.inputMode = enabled ? 'text' : 'none'
      canvas.textarea.setAttribute('aria-label', enabled ? '终端输入' : '只读终端输出')
    }
  }, [currentCanvas, scope, actions.write, visible, inputActive, connection.state, inputState.mode, inputState.phase])
  const enableControl = async () => {
    if ((!actions.write && !actions.resize) || connection.state !== 'connected' || !visible || !inputActive) return
    const binding = control.current
    if (!binding || binding !== controls.current.get(scope)) return
    const request = binding.enable()
    if (!(typeof request === 'boolean' ? request : await request) || binding !== control.current || binding.facts().mode !== 'control') return
    if (!actions.write) {
      setCols(String(terminal.current?.cols ?? 80)); setRows(String(terminal.current?.rows ?? 24)); setSizeOpen(true)
      return
    }
    // Focus belongs to this explicit gesture, never foreground/reconnect or output restoration.
    const canvas = terminal.current
    if (!canvas) return
    canvas.options.disableStdin = false
    canvas.options.mouseEventsRequireAlt = false
    if (canvas.textarea) { canvas.textarea.readOnly = false; canvas.textarea.inputMode = 'text'; canvas.textarea.tabIndex = 0 }
    canvas.focus()
  }
  const copyText = async (text: string, successMessage: string) => {
    const report = (feedback: NonNullable<typeof copyFeedback>) => { if (selectedSession.current === scope) setCopyFeedback(feedback) }
    const failure = { message: '复制未完成；原文字仍保留，可重新复制。', issue: true }
    try {
      const copied = await platform.copyText(text, () => report(failure))
      report(copied ? { message: successMessage, issue: false } : failure)
    } catch { report(failure) }
  }
  const copy = async () => {
    const selection = terminal.current?.getSelection()
    if (!selection) { setCopyFeedback({ message: '请先选中需要复制的终端文字。', issue: false }); return }
    await copyText(selection, '选中文字已复制。')
  }
  const serviceMessage = renderIssue ?? (connection.state !== 'connected' ? connection.message : null) ?? inputState.notice ?? reading.notice ?? inputState.storageIssue ?? (inputState.queuedBytes > 0 ? `${inputState.queuedBytes} 字节未发送` : inputState.queuedResize ? '终端大小尚未提交。' : copyFeedback?.issue ? copyFeedback.message : null)
  const original = control.current === controls.current.get(scope) ? control.current?.facts() : null
  const originalPending = original?.pending
  return <MobileNoticeScope owner={client} identity={[agentSessionId]}><section className="mobile-terminal" data-control={inputState.mode} data-agent-session-id={agentSessionId ?? undefined} data-reading={client && agentSessionId ? reading.phase : 'unavailable'}>
    <div className="mobile-terminal-toolbar" role="toolbar" aria-label="终端工具">
      <span className="mobile-terminal-mode-state" data-mode={inputState.mode}>{inputState.mode === 'control'
        ? <><span className="mobile-terminal-mode-state__dot" aria-hidden="true" />正在控制</>
        : <><SemanticIcon name="action.reveal" size={16} />只读查看<span className="mobile-terminal-mode-state__detail"> · {client && reading.phase === 'pending' ? '正在读取' : '大小跟随远端'}</span></>}</span>
      {agentSessionId && (actions.write || actions.resize) && (inputState.mode === 'watch' ? <button className="mobile-terminal-mode" disabled={!client || connection.state !== 'connected' || inputState.phase === 'unknown'} onClick={enableControl}>{actions.write ? '控制终端' : '调整大小'}</button>
        : <button className="mobile-terminal-mode" onClick={() => control.current?.watch()}>回到观看</button>)}
      {actions.write && inputState.mode === 'control' && <button className="mobile-terminal-keys-toggle" aria-label="终端按键" aria-expanded={keysOpen} onPointerDown={event => event.preventDefault()}
        onClick={() => { setKeysOpen(value => !value); setSizeOpen(false) }}><SemanticIcon name="object.keyboard" size={18} /></button>}
      {currentCanvas && <button type="button" aria-label="查找终端输出" aria-expanded={searchOpen} onClick={() => setSearchOpen(open => !open)}>
        <SemanticIcon name="action.search" size={18} /></button>}
      <button aria-label="最新输出" onClick={() => { terminal.current?.scrollToBottom(); if (container.current) container.current.scrollTop = container.current.scrollHeight }}><SemanticIcon name="navigation.down" size={18} /></button>
      <button className="mobile-terminal-reading-trigger" aria-label="终端阅读与状态" aria-haspopup="dialog" data-notice={Boolean(serviceMessage)} title={serviceMessage ? noticeSummary(serviceMessage) : '阅读设置与输出详情'} onClick={() => { control.current?.leaveControl(); setReadingOpen(true) }}><SemanticIcon name="action.read-terminal" size={18} />{serviceMessage && <span className="mobile-terminal-reading-notice" aria-label="有待核实事项"><SemanticIcon name="status.terminal-notice" size={6} /></span>}</button>
    </div>
    {currentCanvas && canvasSession.current === scope &&
      <MobileTerminalSearch key={scope} canvas={currentCanvas} visible={visible} open={searchOpen} close={() => setSearchOpen(false)} />}
    {actions.write && inputState.mode === 'control' && keysOpen && <div className="mobile-terminal-keys" aria-label="终端常用按键">
      {MOBILE_TERMINAL_KEYS.map(([label, data, icon, wide]) =>
        <button key={label} type="button" className="mobile-terminal-key" data-wide={wide || undefined} disabled={inputState.phase === 'unknown' || connection.state !== 'connected'} aria-label={`终端 ${label}`}
          onPointerDown={event => event.preventDefault()} onClick={() => terminal.current?.input(data, true)}>{icon ? <SemanticIcon name={icon} size={18} /> : label}</button>)}
      {actions.resize && <button type="button" className="mobile-terminal-key mobile-terminal-key--quiet" aria-expanded={sizeOpen} onClick={() => { setCols(String(terminal.current?.cols ?? 80)); setRows(String(terminal.current?.rows ?? 24)); setSizeOpen(value => !value) }}>终端大小</button>}
    </div>}
    {actions.resize && inputState.mode === 'control' && (!actions.write || keysOpen) && sizeOpen && <form className="mobile-terminal-size" onSubmit={event => {
      event.preventDefault(); if (control.current?.resize(Number(cols), Number(rows))) setSizeOpen(false)
    }}><label>列<TextInput aria-label="终端列数" inputMode="numeric" value={cols} onChange={event => setCols(event.target.value)} /></label><label>行<TextInput aria-label="终端行数" inputMode="numeric" value={rows} onChange={event => setRows(event.target.value)} /></label><button disabled={inputState.mode !== 'control' || inputState.phase === 'unknown'} type="submit">应用到 Mac</button><p>只按这次选择改变 Mac 上的终端大小，手机旋转不会再改它。</p></form>}
    {!agentSessionId && <div className="mobile-terminal-empty"><h2>查看对话的终端</h2><p>先从会话列表选择一个已授权会话。这里只显示 Mac 持有的输出。</p></div>}
    <div className="mobile-terminal-canvas" style={{ background: terminalPalette?.background ?? '#151b1b' }} ref={container} aria-label="终端输出" />
    {serviceMessage && <aside className="mobile-terminal-notice" role="status">{serviceMessage}</aside>}
    <Dialog.Root open={readingOpen} onOpenChange={setReadingOpen}>
      <Dialog.Portal container={platform.overlayContainer()}><Dialog.Overlay className="mobile-sheet-backdrop" /><Dialog.Content className="mobile-sheet mobile-terminal-reading-sheet">
        <MobileSheetHeader onClose={() => setReadingOpen(false)} title="终端阅读" closeLabel="关闭终端阅读" />
        <Dialog.Description>缩放调整本机的显示大小。终端尺寸由运行它的设备决定。</Dialog.Description>
        <div className="mobile-terminal-reading-tools" aria-label="本机终端阅读">
          <button aria-label="缩小终端文字" onClick={() => gestures.current?.zoom(fontSize - 1)}><SemanticIcon name="action.decrease-font-size" size={18} /></button>
          <button aria-label="恢复终端文字大小" onClick={() => gestures.current?.zoom(MOBILE_TERMINAL_FONT_DEFAULT)}>{fontSize}px</button>
          <button aria-label="放大终端文字" onClick={() => gestures.current?.zoom(fontSize + 1)}><SemanticIcon name="action.increase-font-size" size={18} /></button>
        </div>
        <div className="mobile-terminal-reading-actions"><button onClick={() => { void copy() }}><SemanticIcon name="action.copy" size={16} />复制选中文字</button><button onClick={() => { void reader.current?.retry() }}><SemanticIcon name="action.refresh" size={16} />重新读取输出</button></div>
        <div className="mobile-terminal-details">
          {renderIssue && <p>{renderIssue}</p>}
          <p>{!client || !agentSessionId ? connection.message : reading.message}</p>
          {reading.notice && reading.notice !== reading.message && <p>{reading.notice}</p>}
          {agentSessionId && <p>{inputState.message}</p>}
          {inputState.notice && inputState.notice !== inputState.message && <p>{inputState.notice}</p>}
          {reading.historyBoundary && <p>{reading.historyBoundary}</p>}
          {inputState.storageIssue && <p>{inputState.storageIssue}</p>}
          {inputState.phase === 'unknown' && <button onClick={() => { control.current?.continueAfterReview() }}>已核对，继续输入</button>}
          {(inputState.queuedBytes > 0 || inputState.queuedResize) && <div className="mobile-terminal-unsent">
            {inputState.queuedBytes > 0 && <p>{inputState.queuedBytes} 字节尚未提交，仅在当前页面保留。</p>}
            {inputState.queuedResize && <p>{inputState.queuedResize.cols} 列 × {inputState.queuedResize.rows} 行的尺寸调整尚未提交。</p>}
            <div className="mobile-terminal-unsent__actions">
              {inputState.queuedBytes > 0 && <button onClick={() => {
                const text = control.current?.queuedText(); if (text) void copyText(text, '未发送输入已复制。')
              }}>复制未发送输入</button>}
              <button onClick={() => control.current?.discardUnsent()}>{inputState.queuedResize ? '放弃未提交的操作' : '放弃未发送输入'}</button>
            </div>
          </div>}
          {copyFeedback && <MobileNotice kind="feedback" identity={[copyFeedback?.message,copyFeedback?.issue]} role="status">{copyFeedback.message}</MobileNotice>}
          {original?.legacy && <dl><dt>旧版操作（来源未记录，仅供核对）</dt><dd>{original.legacy.intentId}</dd>
            <dt>当时的运行</dt><dd>{original.legacy.runId}</dd></dl>}
          {originalPending && <dl><dt>运行</dt><dd>{originalPending.runId}</dd><dt>本机操作记录</dt><dd>{originalPending.intentId}</dd></dl>}
        </div>
      </Dialog.Content></Dialog.Portal>
    </Dialog.Root>
  </section></MobileNoticeScope>
}
