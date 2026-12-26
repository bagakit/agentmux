import { useCallback } from 'react'
import { useAppStore } from '../store'
import { TIMELINE_SCALES, type TimelineSurface } from '../lib/timeline-scale'
import '../styles/timeline-scale.css'

export function useTimelineCompression(surface: TimelineSurface) {
  const value = useAppStore(state => state.timelineScales[surface])
  const save = useAppStore(state => state.setTimelineScale)
  return [value, useCallback((next: number) => save(surface, next), [surface, save])] as const
}

export function TimelineScaleControl({ value, onChange, historyHours, language }: {
  value: number
  onChange(value: number): void
  historyHours?: number
  language?: string
}) {
  const zh = language?.startsWith('zh')
  const linear = zh ? '线性' : 'Linear'
  const label = (ratio: number) => ratio === 1 ? linear : historyHours !== undefined
    ? zh ? `指数 ${ratio}× · ${historyHours * ratio} 小时历史记录` : `Exponential ${ratio}× · ${historyHours * ratio}h of history`
    : zh ? `指数 ${ratio}× · 展开近期事件` : `Exponential ${ratio}× · expand recent events`
  return <label className="timeline-scale" data-exponential={value > 1 || undefined} data-focus-window-control
    title={`${label(value)} · ${zh ? '压缩早期事件，保留近期细节' : 'Compress earlier events and keep recent detail'}`}>
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
      <path opacity=".45" d="M1.5 2v12H14"/>
      <path d={value === 1 ? 'M4 11 14 2' : 'M4 11C10 11 13 8 14 2'} />
    </svg>
    <span aria-hidden="true">{value === 1 ? linear : `${value}×`}</span>
    <svg width="8" height="5" viewBox="0 0 8 5" aria-hidden="true"><path d="M1 1l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.3" /></svg>
    <select aria-label={zh ? '时间线刻度' : 'Timeline scale'} value={value} data-focus-window-control
      onChange={event => onChange(Number(event.currentTarget.value))}>
      {TIMELINE_SCALES.map(ratio => <option key={ratio} value={ratio}>{label(ratio)}</option>)}
    </select>
  </label>
}
