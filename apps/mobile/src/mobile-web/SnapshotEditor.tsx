import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { MobileNotice } from '../notices/MobileNotice'
import { encodeSnapshot, openSnapshot, SnapshotIssue } from './snapshot-image'
import './snapshot-editor.css'

type Point = { x: number; y: number }
type Stroke = { width: number; points: Point[] }
type Draft = { source: HTMLCanvasElement; marks: Stroke[]; pointer: number | null }
type Preview = { revision: number; url: string; visible: boolean }
type CanvasEvent = PointerEvent<HTMLCanvasElement>
type View = 'fit' | 'pan' | 'mask'

function point(event: CanvasEvent): Point {
  const canvas = event.currentTarget, bounds = canvas.getBoundingClientRect()
  return { x: (event.clientX - bounds.left) * canvas.width / bounds.width, y: (event.clientY - bounds.top) * canvas.height / bounds.height }
}

function ink(context: CanvasRenderingContext2D, width: number, start: Point, end: Point) {
  context.beginPath()
  if (start === end) {
    context.fillStyle = 'black'
    context.arc(start.x, start.y, width / 2, 0, Math.PI * 2)
    context.fill()
  } else {
    context.strokeStyle = 'black'
    context.lineWidth = width
    context.lineCap = 'round'
    context.moveTo(start.x, start.y)
    context.lineTo(end.x, end.y)
    context.stroke()
  }
}

function replay(canvas: HTMLCanvasElement, marks: Stroke[]) {
  const context = canvas.getContext('2d')!
  for (const mark of marks) mark.points.forEach((p, i) => ink(context, mark.width, mark.points[i - 1] ?? p, p))
}

/** One local selection. The caller owns delivery and closes the editor on confirmation or cancellation. */
export function SnapshotEditor({ connected, onConfirm, onCancel }: {
  connected: boolean; onConfirm(jpegBase64: string): void; onCancel(): void
}) {
  const input = useRef<HTMLInputElement>(null), canvas = useRef<HTMLCanvasElement>(null)
  const draft = useRef<Draft | null>(null), revision = useRef(0), closed = useRef(false), encoding = useRef(false)
  const [view, setView] = useState<View>('fit')
  const [preview, setPreview] = useState<Preview | null>(null)
  const [loading, setLoading] = useState(false), [editing, setEditing] = useState(false)
  const [issue, setIssue] = useState<string | null>(null), [finished, setFinished] = useState(false)

  function clear() {
    revision.current++
    if (draft.current) draft.current.source.width = 0
    if (canvas.current) canvas.current.width = 0
    draft.current = null
  }
  useEffect(() => clear, [])

  function invalidate() {
    setIssue(null)
    setPreview(null)
    return ++revision.current
  }
  function fail(error: unknown) {
    setPreview(null)
    setIssue(error instanceof SnapshotIssue ? error.message : '无法显示预览，请重新选择截图。')
  }
  // A newer stroke invalidates even a displayed JPEG immediately. Queue only the latest finished edit.
  async function refresh() {
    if (encoding.current) return
    encoding.current = true
    try {
      while (canvas.current && draft.current?.pointer === null) {
        const current = revision.current
        try {
          const url = await encodeSnapshot(canvas.current)
          if (current === revision.current) setPreview({ revision: current, url, visible: false })
        } catch (error) { if (current === revision.current) fail(error) }
        if (current === revision.current) break
      }
    } finally { encoding.current = false }
  }
  async function choose(file: File) {
    clear()
    const current = invalidate()
    setLoading(true)
    setEditing(false)
    setView('fit')
    try {
      const source = await openSnapshot(file), target = canvas.current
      if (revision.current !== current || !target) { source.width = 0; return }
      draft.current = { source, marks: [], pointer: null }
      target.width = source.width
      target.height = source.height
      target.getContext('2d')!.drawImage(source, 0, 0)
      setEditing(true)
      void refresh()
    } catch (error) { if (revision.current === current) fail(error) }
    finally { if (revision.current === current) setLoading(false) }
  }
  function changeView(next: View) {
    if (draft.current?.pointer === null) setView(next)
  }
  function start(event: CanvasEvent) {
    if (view === 'pan') return
    const value = draft.current
    if (!value || closed.current || value.pointer !== null || event.button !== 0) return
    const target = event.currentTarget
    invalidate()
    try { target.setPointerCapture(event.pointerId) }
    catch { fail(new SnapshotIssue('未能开始遮挡，请在截图上再试一次。')); return }
    value.pointer = event.pointerId
    // Flatten older marks into the local source so undo never retains a stack of full-resolution images.
    if (value.marks.length === 12) replay(value.source, value.marks.splice(0, 1))
    const first = point(event), width = 18 * target.width / target.getBoundingClientRect().width
    value.marks.push({ width, points: [first] })
    ink(target.getContext('2d')!, width, first, first)
  }
  function move(event: CanvasEvent) {
    const value = draft.current
    if (!value || value.pointer !== event.pointerId) return
    const mark = value.marks.at(-1)!, last = mark.points.at(-1)!, next = point(event)
    if (last.x === next.x && last.y === next.y) return
    mark.points.push(next)
    ink(event.currentTarget.getContext('2d')!, mark.width, last, next)
  }
  function finish(event: CanvasEvent) {
    const value = draft.current
    if (!value || value.pointer !== event.pointerId) return
    if (event.type === 'pointerup') move(event)
    value.pointer = null
    void refresh()
  }
  function undo() {
    const target = canvas.current, value = draft.current
    if (!target || !value || value.pointer !== null || !value.marks.length || closed.current) return
    invalidate()
    value.marks.pop()
    target.getContext('2d')!.drawImage(value.source, 0, 0)
    replay(target, value.marks)
    void refresh()
  }
  function confirm() {
    if (closed.current || !connected || !preview?.visible || preview.revision !== revision.current) return
    closed.current = true
    setFinished(true)
    onConfirm(preview.url.slice(preview.url.indexOf(',') + 1))
  }

  return <section className="mobile-snapshot" aria-label="分享截图">
    <p>仅分享这一次，Mac 暂存 10 分钟。{editing ? '请涂黑隐私信息和二维码，确认整张截图后再分享。' : '请先用手机截屏，再选择一张 PNG 或 JPEG 图片。'}</p>
    <input ref={input} hidden type="file" aria-label="选择截图" accept="image/png,image/jpeg" disabled={finished || loading} onChange={event => {
      const file = event.currentTarget.files?.[0]
      event.currentTarget.value = ''
      if (file && !closed.current) void choose(file)
    }} />
    <div className="mobile-snapshot__preview" hidden={!editing} data-view={view} tabIndex={view === 'pan' ? 0 : undefined}>
      <div className="mobile-snapshot__image">
        <canvas ref={canvas} aria-label={view === 'pan' ? '拖动查看放大的截图' : '在截图上涂黑敏感内容'}
          onPointerDown={start} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish} />
        {preview && <img alt="即将分享的截图预览" draggable={false} src={preview.url} onLoad={() => {
          if (preview.revision === revision.current) setPreview({ ...preview, visible: true })
        }} onError={() => { if (preview.revision === revision.current) fail(null) }} />}
      </div>
    </div>
    {editing && <div className="mobile-snapshot__tools">
      {view === 'fit' ? <>
        <button type="button" className="mobile-text-button" disabled={finished} onClick={() => input.current?.click()}>重选截图</button>
        <button type="button" className="mobile-text-button" disabled={finished} onClick={() => changeView('pan')}>放大查看</button>
      </> : <>
        <button type="button" className="mobile-text-button" disabled={finished} onClick={() => changeView('fit')}>查看整图</button>
        <div className="mobile-snapshot__modes" role="group" aria-label="放大后的操作">
          <button type="button" disabled={finished} aria-pressed={view === 'pan'} onClick={() => changeView('pan')}>拖动</button>
          <button type="button" disabled={finished} aria-pressed={view === 'mask'} onClick={() => changeView('mask')}>涂黑</button>
        </div>
      </>}
      <button type="button" className="mobile-text-button" disabled={finished || !draft.current?.marks.length} onClick={undo}>撤销上一笔</button>
    </div>}
    {issue && <MobileNotice identity={[issue, revision.current]}>{issue}</MobileNotice>}
    {!connected && <p role="status">连接中断，重新连接后可分享。</p>}
    <div className="mobile-snapshot__actions">
      <button type="button" className="mobile-secondary" disabled={finished} onClick={() => {
        if (closed.current) return
        closed.current = true
        clear()
        onCancel()
      }}>取消</button>
      {editing
        ? <button type="button" className="mobile-primary" disabled={!connected || !preview?.visible || finished} onClick={confirm}>分享给 Mac</button>
        : <button type="button" className="mobile-primary" disabled={loading} onClick={() => input.current?.click()}>{loading ? '读取中…' : '选择截图'}</button>}
    </div>
  </section>
}
