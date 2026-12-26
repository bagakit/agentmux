import { useState } from 'react'
import { IconButton } from '@agentmux/client-ui/components/IconButton'
import { Button } from '@agentmux/client-ui/components/Button'
import * as Dialog from '@agentmux/client-ui/components/Modal'
import { semanticIconComponent } from '@agentmux/client-ui/icons'
import { configureKeyframes, useKeyframeStatus } from '../lib/timeline-keyframes'
import { DocumentOverlayPortal } from './WindowOverlayHost'
import '../styles/focus-timeline-ruler.css'

const Capture = semanticIconComponent('action.capture')
const Close = semanticIconComponent('action.close')

export function TimelineKeyframeSettings({ language }: { language?: string }) {
  const zh = language?.startsWith('zh')
  const [open, setOpen] = useState(false)
  const { enabled, count, issue } = useKeyframeStatus()
  const title = zh ? '自动关键帧' : 'Automatic keyframes'
  const status = enabled
    ? zh ? `自动关键帧已开启 · 本机已保存 ${count} 帧` : `Automatic keyframes on · ${count} saved locally`
    : zh ? '自动关键帧已关闭' : 'Automatic keyframes off'
  return <Dialog.Root open={open} onOpenChange={setOpen}>
    <Dialog.Trigger asChild><IconButton type="button" data-focus-window-control data-keyframe-control={enabled ? 'on' : 'off'}
      aria-label={title} title={issue || status}>
      <Capture size={14} /></IconButton></Dialog.Trigger>
    <DocumentOverlayPortal component={Dialog.Portal}>
      <Dialog.Overlay className="confirmation-dialog__overlay dialog-scrim" />
      <Dialog.Content className="dialog-surface focus-ruler-settings timeline-keyframes" onPointerDownCapture={e => e.stopPropagation()}>
        <header><Dialog.Title>{title}</Dialog.Title>
          <Dialog.Close asChild><IconButton aria-label={zh ? '关闭关键帧设置' : 'Close keyframe settings'}><Close size={14} /></IconButton></Dialog.Close>
        </header>
        <Dialog.Description>{zh ? '本地 Agent 工作时，保存当前聚焦的终端和可见目标报告的快照。快照可能含有敏感文本。'
          : 'Save snapshots of the focused local Agent terminal while working and visible Goal reports. They can include sensitive text.'}</Dialog.Description>
        <div className="timeline-keyframes__summary" data-enabled={enabled}>
          <Capture size={18} /><div><strong>{zh ? `${enabled ? '已开启' : '已关闭'} · 焦点与目标` : `${enabled ? 'On' : 'Off'} · Focus & Goals`}</strong>
          <span>{zh ? `${count}/96 帧 · 本机 · 保留 24 小时` : `${count} of 96 frames · This device · 24 hours`}</span></div>
        </div>
        <p>{zh ? '仅采集前台窗口。关闭后将清除自动预览，保留原附件。'
          : 'Only the foreground window is sampled. Turning this off also clears automatic previews. Original attachments stay in place.'}</p>
        {issue && <p role="status">{issue}</p>}
        <footer>
          <Dialog.Close asChild><Button type="button">{zh ? '取消' : 'Cancel'}</Button></Dialog.Close>
          <Button type="button" onClick={() => { configureKeyframes(!enabled && !issue); setOpen(false) }}>
            {zh ? issue ? '重试清除' : enabled ? '关闭并清除预览' : '启用关键帧'
              : issue ? 'Retry clearing' : enabled ? 'Turn off and clear' : 'Enable keyframes'}
          </Button>
        </footer>
      </Dialog.Content>
    </DocumentOverlayPortal>
  </Dialog.Root>
}
