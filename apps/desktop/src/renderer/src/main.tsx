import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { DesktopClientUiProvider } from './components/DesktopClientUiProvider'
import { DesktopLinkTitleProvider } from './lib/personal-link-preview'
import { installUnobservedFailureReporter } from './lib/unobserved-failure'
import { installFileDropGuard } from './lib/file-drop-guard'
import { prepareRendererUpdate, reportUserDocumentSaveFailure, settleUserDocumentSaveFailure, useAppStore } from './store'
import { agentBookmarks } from './lib/agent-bookmarks'
import { installScreenshotAttachmentReceiver } from './lib/screenshot-attachment'
import { api } from './lib/api'
import { runZoomCommand } from './lib/zoom-command'
import './styles/index.css'

// Installed before the first render so a failure during startup is reported too. This is the last
// resort behind each action's own catch, not a replacement for it: see lib/unobserved-failure.ts.
installUnobservedFailureReporter({
  host: window,
  reportError: (error: unknown) => useAppStore.getState().reportError(error)
})

// 拦掉「往窗口拖入文件」触发的原生 file:/// 导航——那会让拖入的恶意文档继承 preload 的特权桥。这是
// 渲染层的「不发起」，主进程 index.ts 的 will-navigate 闸是「就算发起也拦下」的后盾。见 lib/file-drop-guard.ts。
installFileDropGuard(window)
agentBookmarks.startLifecycle(window)
installScreenshotAttachmentReceiver(window)
api.ui.onScreenshotIssue(message => useAppStore.getState().reportError(new Error(message)))
api.ui.onZoomCommand(command => {
  if (command.kind === 'failed') useAppStore.getState().reportError(command.message)
  else void runZoomCommand(command.step).catch(error => useAppStore.getState().reportError(error))
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <DesktopLinkTitleProvider><DesktopClientUiProvider><App /></DesktopClientUiProvider></DesktopLinkTitleProvider>
  </StrictMode>
)

// Main invokes this bounded checkpoint before a controlled presentation reload. No Run state crosses it.
Object.assign(window, { agentmuxPrepareRendererUpdate: async (intent: 'reload' | 'quit' = 'reload') => {
  await prepareRendererUpdate(intent)
} })

window.addEventListener('agentmux-renderer-update-error', (event) => useAppStore.getState().reportError((event as CustomEvent).detail))
window.addEventListener('agentmux-workbench-save-error', (event) => useAppStore.getState().reportWorkbenchSaveFailure((event as CustomEvent).detail))
window.addEventListener('agentmux-user-document-save-error', (event) => reportUserDocumentSaveFailure((event as CustomEvent).detail))
window.addEventListener('agentmux-user-document-save-recovered', (event) => settleUserDocumentSaveFailure((event as CustomEvent).detail))
