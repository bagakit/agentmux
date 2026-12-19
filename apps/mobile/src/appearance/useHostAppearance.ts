import { useEffect, useRef, useState } from 'react'
import { observeThemePalette, readResolvedTheme, workspaceTerminalPalette, mountThemeRuntime, updateObservedTheme, type AppAppearanceId, type ThemeDocument } from '@agentmux/client-ui/theme'
import { parseAppearanceObservation, type AgentMuxAppearanceObservation, type AgentMuxHostedClient } from '@agentmux/core/hosted'
import type { ITheme } from '@xterm/xterm'
import { DEFAULT_APP_ICON, isAppIconId, type AppIconId } from '@agentmux/client-ui/app-icon-catalog'
import { CONVERSATION_DETAIL_LEVEL_DEFAULT, resolveConversationDetailLevel, type ConversationDetailLevel } from '@agentmux/client-ui/conversation-detail-level'
import { resolveConversationShowSendReceipts, resolveConversationConfirmedSendReceipt, type ConversationConfirmedSendReceipt } from '@agentmux/client-ui/conversation-send-receipts'

const retained = '暂用上次的主题和 App 图标，重新连接 Mac 后继续同步。'
/** Colors are data, never CSS or xterm options. Core carries them as opaque JSON. */
export function observedTerminalPalette(value: unknown): ITheme {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('终端配色不是有效记录。')
  const entries = Object.entries(value)
  if (!entries.length || entries.length > 32) throw new Error('终端配色字段不受支持。')
  for (const [key, color] of entries) {
    if (key === 'extendedAnsi') {
      if (!Array.isArray(color) || color.length !== 240 || !color.every(item => typeof item === 'string' && /^#[0-9a-f]{6}$/iu.test(item))) throw new Error('终端 ANSI 配色不受支持。')
    } else if (!/^(?:background|foreground|cursor|cursorAccent|selectionBackground|selectionForeground|(?:bright)?(?:Black|Red|Green|Yellow|Blue|Magenta|Cyan|White)|black|red|green|yellow|blue|magenta|cyan|white)$/u.test(key)
      || typeof color !== 'string' || !/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/iu.test(color)) throw new Error('终端配色字段不受支持。')
  }
  return value as ITheme
}

/** One read lease on the existing Host transport; no local theme storage or Runtime event owner. */
export function useHostAppearance(client: AgentMuxHostedClient | null, connectionState: string) {
  const [issue, setIssue] = useState<string | null>(null)
  const [diagnostic, setDiagnostic] = useState<string>()
  const [terminalPalette, setTerminalPalette] = useState<ITheme | undefined>()
  const [appIcon, setAppIcon] = useState<AppIconId>(DEFAULT_APP_ICON)
  const [conversationDetailLevel, setConversationDetailLevel] = useState<ConversationDetailLevel>(CONVERSATION_DETAIL_LEVEL_DEFAULT)
  const [conversationShowSendReceipts, setConversationShowSendReceipts] = useState(true)
  const [conversationConfirmedSendReceipt, setConversationConfirmedSendReceipt] = useState<ConversationConfirmedSendReceipt>('compact')
  const terminalChoice = useRef<ITheme | 'workspace' | undefined>(undefined)
  const [mounted, setMounted] = useState(false)
  useEffect(() => {
    try { const release = mountThemeRuntime(window); setMounted(true); return release }
    catch (cause) { setIssue(`主题呈现暂时不可用。${retained} ${cause instanceof Error ? cause.message : ''}`) }
  }, [])
  useEffect(() => {
    if (!mounted) return
    return observeThemePalette(theme => {
      if (terminalChoice.current === 'workspace') setTerminalPalette(workspaceTerminalPalette(theme))
    })
  }, [mounted])
  useEffect(() => {
    if (!mounted || !client || connectionState !== 'connected') return
    if (!client.subscribeRpc) { setIssue(`这个 Mac 尚未提供主题同步。${retained}`); return }
    const controller = new AbortController()
    let subscription: Awaited<ReturnType<NonNullable<AgentMuxHostedClient['subscribeRpc']>>> | undefined
    let retry: ReturnType<typeof setTimeout> | undefined
    let failures = 0
    let reader: object | undefined
    let previous: AgentMuxAppearanceObservation | undefined
    const accept = (raw: AgentMuxAppearanceObservation) => {
      if (controller.signal.aborted) return
      let iconIssue: string | null = null
      try {
        const snapshot = parseAppearanceObservation(raw, previous)
        // Advance the protocol cursor even for an unsupported client document. Never reapply stale data.
        failures = 0
        setDiagnostic(undefined)
        previous = snapshot
        const values = snapshot.values
        setConversationDetailLevel(resolveConversationDetailLevel(values.conversationDetailLevel))
        setConversationShowSendReceipts(resolveConversationShowSendReceipts(values.conversationShowSendReceipts))
        setConversationConfirmedSendReceipt(resolveConversationConfirmedSendReceipt(values.conversationConfirmedSendReceipt))
        if (values.appIcon === undefined) setAppIcon(DEFAULT_APP_ICON)
        else if (isAppIconId(values.appIcon)) setAppIcon(values.appIcon)
        else iconIssue = 'Mac 的 App 图标选择不受支持，保留最后确认的图标；请在 Mac 的 Appearance 中重新选择。'
        const choice = values.terminalTheme === 'workspace' ? 'workspace' : observedTerminalPalette(values.terminalPalette)
        const result = updateObservedTheme({ ...(values.theme as object), id: values.themeId } as ThemeDocument,
          values.appAppearance as AppAppearanceId, window)
        if (!result.applied) throw new Error(result.reason ?? 'Mac 主题格式不受支持。')
        terminalChoice.current = choice
        const palette = choice === 'workspace' ? workspaceTerminalPalette(readResolvedTheme()) : choice
        setTerminalPalette(previous => JSON.stringify(previous) === JSON.stringify(palette) ? previous : palette)
        const issues = [...snapshot.issues.filter(item => item.id !== 'app-icon' || !iconIssue).map(item => item.message), ...(iconIssue ? [iconIssue] : [])]
        setIssue(issues.length ? `${issues.join(' ')}` : null)
      } catch (cause) {
        setIssue(`主题同步未完成。${retained} ${cause instanceof Error ? cause.message : ''}${iconIssue ? ` ${iconIssue}` : ''}`)
      }
    }
    const reopen = (cause: unknown) => {
      if (controller.signal.aborted || retry) return
      setIssue('主题同步暂时不可用，保留当前外观并自动重试。')
      setDiagnostic(cause instanceof Error ? cause.message : undefined)
      retry = setTimeout(() => { retry = undefined; void open() }, 1000 * 2 ** Math.min(failures++, 5))
    }
    const open = async () => {
      if (controller.signal.aborted) return
      const original = {}; reader = original; previous = undefined
      const current = () => !controller.signal.aborted && reader === original
      try {
        const active = await client.subscribeRpc!('settings.appearance.watch', {}, {
          signal: controller.signal, onInitial: initial => { if (current()) accept(initial.observation) },
          onEvent: event => { if (current() && event.type === 'snapshot') accept(event.data) },
          onEnd: error => { if (current()) { reader = undefined; subscription = undefined; reopen(error) } }
        })
        if (!current()) void active.dispose(); else subscription = active
      } catch (cause) { if (current()) { reader = undefined; reopen(cause) } }
    }
    void open()
    return () => { controller.abort(); reader = undefined; if (retry) clearTimeout(retry); void subscription?.dispose() }
  }, [client, connectionState, mounted])
  return { issue, diagnostic, terminalPalette, appIcon, conversationDetailLevel, conversationShowSendReceipts, conversationConfirmedSendReceipt }
}
