import { useEffect, useState } from 'react'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import type { ClientUiPlatform } from '@agentmux/client-ui/platform'
import type { useSnapshotShare } from './use-snapshot-share'

type Controller = ReturnType<typeof useSnapshotShare>
type Editor = typeof import('./SnapshotEditor').SnapshotEditor
const status = {
  sharing: '正在分享截图…',
  withdrawing: '正在撤回…',
  shared: '已分享 · 复制分享码或撤回',
  unknown: 'Mac 未确认截图状态',
  withdrawn: '已撤回，之前保存的副本不受影响。',
  'not-retained': 'Mac 当前没有保留这张截图。',
  expired: '分享时间已到。',
  unavailable: '暂时不能分享，请检查连接和 Mac 版本。'
}

export function SnapshotMenuRow({ share, open }: { share: Controller['share']; open(): void }) {
  return <button type="button" className="mobile-menu-row" onClick={open}>
    <SemanticIcon name="object.image" size={18} /><span>分享排障截图<small>{share ? status[share.phase] : '先选图并遮住隐私，再分享给 Mac'}</small></span>
    <SemanticIcon name="navigation.disclosure" size={16} />
  </button>
}

function LocalPreview({ controller, connected, close }: { controller: Controller; connected: boolean; close(): void }) {
  const [editor, setEditor] = useState<Editor | 'failed'>()
  useEffect(() => {
    let current = true
    void import('./SnapshotEditor').then(
      module => { if (current) setEditor(() => module.SnapshotEditor) },
      () => { if (current) setEditor('failed') })
    return () => { current = false }
  }, [])
  if (!editor) return <p role="status">正在准备预览…</p>
  if (editor === 'failed') return <><p role="status">无法载入截图预览，请检查网络后再试。</p>
    <button className="mobile-text-button" type="button" onClick={close}>返回诊断</button></>
  const Editor = editor
  return <Editor connected={connected} onConfirm={pixels => void controller.submit(pixels)} onCancel={close} />
}

export function MobileSnapshotShare({ controller, connected, copyText, close }: {
  controller: Controller; connected: boolean; copyText: ClientUiPlatform['copyText']; close(): void
}) {
  const { owner, share } = controller
  const [original] = useState(owner)
  const [copied, setCopied] = useState<boolean>()
  const ready = connected && controller.available
  if (original !== owner) return <p role="status">连接已切换，请返回诊断重新选择截图。</p>
  if (!share) return <LocalPreview controller={controller} connected={ready} close={close} />
  if (share.phase === 'sharing' || share.phase === 'withdrawing') return <p role="status">{status[share.phase]}</p>
  if (share.phase !== 'shared' && share.phase !== 'unknown') return <>
    <p role="status">{status[share.phase]}</p>
    <button className="mobile-text-button" type="button" onClick={close}>返回诊断</button>
  </>
  const receipt = share.phase === 'shared' ? share.receipt : null
  const reference = receipt && JSON.stringify({ hostId: receipt.hostId, readId: receipt.readId })
  return <>
    {receipt && reference ? <>
      <p role="status">Mac 已收到，{new Date(receipt.expiresAt).toLocaleTimeString()} 到期。只把分享码发给排障 Agent。</p>
      <button type="button" className="mobile-primary" onClick={async () => {
        try { setCopied(await copyText(reference, () => {})) } catch { setCopied(false) }
      }}>{copied ? '已复制分享码' : '复制分享码'}</button>
      <details open={copied === false}><summary>{copied === false ? '复制未确认，请手动复制' : '查看分享码'}</summary><pre>{reference}</pre></details>
    </> : <p role="status">Mac 未确认截图状态。没有自动重传，可以尝试撤回。若已收到，Mac 最多暂存 10 分钟。</p>}
    <div className="mobile-web-diagnostics__report">
      <button type="button" className="mobile-text-button" disabled={!ready} onClick={() => void controller.withdraw()}>
        {ready ? '撤回分享' : '连接后可撤回'}</button>
      {!receipt && <button type="button" className="mobile-snapshot-forget" onClick={() => { controller.forget(); close() }}>放弃撤回并返回</button>}
    </div>
  </>
}
