import { MobileNotice } from '../notices/MobileNotice'
import { useEffect, useRef, useState } from 'react'
import { getDeviceWorkface, MAX_BACKUP_BYTES, type DeviceWorkface } from './device-workface'
import { DeviceProjectionError } from './device-storage-lock'
import './recovery.css'

export function MobileRecoveryPanel({ onRestored = () => location.reload(), exportFile }: {
  onRestored?: () => void
  exportFile?: (filename: string, bytes: string) => Promise<void>
}) {
  const [notice, setNotice] = useState<{ message: string; warning?: boolean } | null>(null)
  const [restoring, setRestoring] = useState(false)
  const restorePending = useRef(false)
  const [noticeGeneration, setNoticeGeneration] = useState(0)
  const [candidate, setCandidate] = useState<DeviceWorkface | null>(null)
  const [exporting, setExporting] = useState(false)
  const exportPending = useRef(false)
  const [exportNotice, setExportNotice] = useState<typeof notice>(null)
  const epoch = useRef(0)
  const fileInput = useRef<HTMLInputElement>(null)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; ++epoch.current } }, [])
  const exported = async () => {
    if (exportPending.current) return
    exportPending.current = true
    setExportNotice(null)
    setExporting(true)
    try {
      const bytes = await getDeviceWorkface().exportCommittedBackup(), name = 'agentmux-workface.json'
      if (exportFile) await exportFile(name, bytes)
      else {
        const url = URL.createObjectURL(new Blob([bytes], { type: 'application/json' }))
        const link = document.createElement('a'); link.href = url; link.download = name
        document.body.appendChild(link); link.click(); link.remove()
        setTimeout(() => URL.revokeObjectURL(url), 0)
      }
      if (mounted.current) setExportNotice({ message: '已交给系统保存。请确认文件已保留。文件包含草稿和输入记录，不含设备授权。' })
    } catch { if (mounted.current) setExportNotice({ warning: true, message: '工作面文件的保存结果未确认。请先查看文件是否已保存，需要时再导出。' }) }
    finally { exportPending.current = false; if (mounted.current) setExporting(false) }
  }
  const inspect = async (file: File | undefined) => {
    if (!file || restorePending.current) return
    const active = ++epoch.current
    setCandidate(null)
    setNoticeGeneration(value => value + 1)
    try {
      if (file.size > MAX_BACKUP_BYTES) throw new Error('File is too large')
      const value = getDeviceWorkface().parseBackup(await file.text())
      if (active !== epoch.current) return
      setCandidate(value)
      setNotice({ message: '文件已完整核实，尚未替换当前工作面。恢复前请先导出需要保留的当前草稿。' })
    } catch { if (active === epoch.current) setNotice({ warning: true, message: '工作面文件无法读取，当前工作面没有被替换。请选择完整的工作面备份。' }) }
  }
  const restore = async () => {
    if (!candidate || restorePending.current) return
    restorePending.current = true
    setRestoring(true)
    ++epoch.current
    setNoticeGeneration(value => value + 1)
    setNotice(null)
    try {
      await getDeviceWorkface().replaceBackup(candidate)
    } catch (error) {
      if (error instanceof DeviceProjectionError) {
        setCandidate(null)
        setNotice({ warning: true, message: '工作面已提交，本页还没同步。请恢复设备存储后重新打开，无需重复导入。' })
      } else {
        setNotice({ warning: true, message: '工作面替换结果未确认。请先核对设备存储和工作面内容，再决定是否重新导入。' })
      }
      return
    } finally {
      restorePending.current = false
      setRestoring(false)
    }
    setCandidate(null)
    setNotice({ message: '工作面已保存，正在重新读取。设备授权需另行确认，未知输入不会重投。' })
    try { onRestored() }
    catch { setNotice({ warning: true, message: '工作面已保存，但本页未能重新载入。请重新打开页面，无需重复导入。' }) }
  }
  return <section className="mobile-workface-recovery" aria-labelledby="mobile-recovery-title">
    <h3 id="mobile-recovery-title">保留设备工作面</h3>
    <p>重装前保存导航、草稿与未确认输入。恢复后仍需核对 Mac 和设备授权。</p>
    <button className="mobile-secondary" disabled={exporting} onClick={() => { void exported() }}>
      {exporting ? '交给系统保存…' : '导出工作面文件'}
    </button>
    {exportNotice && <MobileNotice kind={exportNotice.warning ? 'warning' : 'feedback'} identity={['export', exportNotice.message]} role="status">{exportNotice.message}</MobileNotice>}
    <button className="mobile-secondary mobile-workface-file" disabled={restoring} onClick={() => fileInput.current?.click()}>选择工作面文件</button>
    <input ref={fileInput} aria-label="选择已保留的工作面" hidden type="file" accept=".json,application/json" onChange={event => {
      void inspect(event.currentTarget.files?.[0]); event.currentTarget.value = ''
    }} />
    {candidate && <div className="mobile-workface-candidate">
      <p>{(candidate.host?.origin ?? candidate.hostUrl) || 'Mac 未记录'} · {candidate.conversation.drafts.length} 份草稿</p>
      <button className="mobile-secondary" disabled={restoring} onClick={restore}>{restoring ? '正在恢复工作面…' : '恢复这份工作面'}</button>
      <button className="mobile-text-button" disabled={restoring} onClick={() => { ++epoch.current; setCandidate(null); setNotice(null) }}>保留当前工作面</button>
    </div>}
    {notice && <MobileNotice kind={notice.warning ? 'warning' : 'feedback'} identity={[noticeGeneration,notice.message]} role="status">{notice.message}</MobileNotice>}
  </section>
}
