import type { ReactNode } from 'react'

const arc = 'M-24 24 A34 34 0 1 1 24 24'

/** A three-quarter scale. Only a measured zero has a pointer at the origin. */
export function ToolkitDial({ percent, stroke, children }: { percent: number | null; stroke?: string; children?: ReactNode }) {
  return <svg viewBox="-44 -44 88 76" aria-hidden="true" fill="none" stroke="currentColor">
    {children}
    <path d={arc} transform="scale(1.17)" pathLength="100" strokeWidth="4" strokeDasharray=".55 1.95" opacity=".56" />
    <path d={arc} pathLength="100" strokeWidth="5" strokeLinecap="round" opacity=".14" />
    {percent != null && percent > 0 && <path d={arc} pathLength="100" stroke={stroke} strokeWidth="5" strokeLinecap="round" strokeDasharray={percent + ' 100'} />}
    {percent != null && <circle transform={`rotate(${percent * 2.7})`} cx="-24" cy="24" r="3" fill="var(--text)" stroke="var(--surface-2)" />}
  </svg>
}
