import { useEffect, useState, type ReactNode } from 'react'
import { loadMobileEditor, preparedMobileEditor } from '../connection/load-mobile-editor'
import { useModuleRecovery } from '../connection/load-mobile-modules'
import { mobileWebPageIdentity } from '../mobile-web/page-identity'
import { useMobileWebReloadAction } from '../mobile-web/use-mobile-web-reload-action'

type Editor = Awaited<ReturnType<typeof loadMobileEditor>>

/** Only the input slot waits. Always use the latest draft and target on arrival. */
export function MobileEditor({ visible = true, children }: { visible?: boolean; children(editor: Editor): ReactNode }) {
  const [editor, setEditor] = useState(preparedMobileEditor)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (editor || failed || !visible) return
    let current = true
    void loadMobileEditor().then(module => { if (current) setEditor(module) }, () => { if (current) setFailed(true) })
    return () => { current = false }
  }, [editor, failed, visible])
  if (editor) return children(editor)
  if (!visible) return null
  return failed ? <EditorFailure retry={() => setFailed(false)} /> :
    <div role="status" aria-busy="true" className="mobile-editor-wait">正在加载输入框…</div>
}

function EditorFailure({ retry }: { retry(): void }) {
  const { busy, issue, reload } = useMobileWebReloadAction()
  useModuleRecovery(!busy, retry)
  return <div className="mobile-editor-wait" role="status">
    <span>输入框未加载，可继续阅读。</span>
    <button type="button" className="mobile-text-button" disabled={busy} onClick={retry}>重试</button>
    {mobileWebPageIdentity().namespaceDigest && <button type="button" className="mobile-text-button" disabled={busy}
      onClick={() => void reload()}>{busy ? '正在保全…' : '保全并重开'}</button>}
    {issue && <span>{issue.message}</span>}
  </div>
}
