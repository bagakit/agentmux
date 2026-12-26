import { useId, useRef, useState } from 'react'
import { NoticeDiagnostics } from '@agentmux/client-ui/components/Notice'
import { MobileSheetHeader } from './MobileSheetHeader'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { SemanticIcon } from '@agentmux/client-ui/icons'

/** The existing directory owner retains issues; this header entry only discloses them. */
export function MobileDirectoryNotice(props: DirectoryNoticeProps) {
  return props.issues.length ? <DirectoryIssueDialog {...props} /> : null
}

type DirectoryNoticeProps = {
  issues: { source: string; message: string }[]; retry(): void; focus?: 'retained' | 'partial'
  openConnection?: ((trigger: HTMLButtonElement) => void) | undefined
}

function DirectoryIssueDialog({ issues, retry, focus, openConnection }: DirectoryNoticeProps) {
  const description = useId()
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const afterClose = useRef<(() => void) | null>(null)
  return <Dialog.Root open={open} onOpenChange={setOpen}><Dialog.Trigger asChild><button type="button" className="mobile-directory-notice" ref={trigger}
    aria-label={focus ? `目录待核对 · ${issues.length} 项待确认` : `目录信息 · ${issues.length} 项待确认`} title="查看目录问题与处理方式">
    {focus ? <span className="mobile-focus-directory-label" role="status">目录待核对</span>
      : <><SemanticIcon name="status.warning" size={16} /><span>{issues.length}</span></>}
  </button></Dialog.Trigger>
    <Dialog.Portal><Dialog.Overlay className="mobile-sheet-backdrop" /><Dialog.Content className="mobile-sheet mobile-directory-issues" aria-describedby={description}
      onCloseAutoFocus={event => {
        if (!afterClose.current) return
        event.preventDefault()
        afterClose.current()
        afterClose.current = null
      }}>
      <MobileSheetHeader onClose={() => setOpen(false)} title="目录信息" closeLabel="关闭目录信息" />
      <Dialog.Description id={description}>{openConnection ? '连接恢复后会自动更新目录，已读内容仍可查看。' : focus === 'retained'
        ? '项目和排序沿用上次读取的结果。仍可打开已有会话，查看最新消息。'
        : '部分资料尚未确认，已读目录和对话仍可使用。'}</Dialog.Description>
      {openConnection ? <button type="button" className="mobile-text-button mobile-directory-retry" onClick={() => {
        const original = trigger.current
        if (!original) return
        afterClose.current = () => openConnection(original)
        setOpen(false)
      }}><SemanticIcon name="object.connection" size={16} />连接详情</button>
        : <button type="button" className="mobile-text-button mobile-directory-retry" onClick={retry}><SemanticIcon name="action.refresh" size={16} />重新读取目录</button>}
      <div className="mobile-directory-issue-list">{issues.map((issue, index) => <section key={JSON.stringify([issue.source, index])}>
        <h3>{issue.source}</h3>
        <NoticeDiagnostics className="mobile-directory-technical" summary="原因与技术信息" text={issue.message}
          identity={issue.source} copyLabel={`复制${issue.source}的诊断`} />
      </section>)}</div>
    </Dialog.Content></Dialog.Portal>
  </Dialog.Root>
}
