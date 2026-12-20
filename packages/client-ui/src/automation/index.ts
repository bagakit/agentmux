import type { ReactNode } from 'react'
import type { BatchPreview, Page, Row } from '@agentmux/automation'

export { AutomationWorkbench } from './Workbench.js'

export interface AutomationHostView {
  hostId: string
  /** Opaque local generation, replaced when the original connection changes. */
  connectionKey?: string | undefined
  label: string
  page?: Page | undefined
  calendarUnavailable?: boolean
  loading?: boolean | undefined
  issue?: string | undefined
}

export type AutomationBatchAction = BatchPreview['action']
export interface AutomationPreview {
  id: string
  action: AutomationBatchAction
  items: readonly { row: Row; ready: boolean; reason?: string | undefined }[]
}
export interface AutomationReceipt {
  id: string
  action: AutomationBatchAction
  items: readonly {
    row: Row
    status: 'confirmed' | 'conflict' | 'unknown' | 'pending' | 'skipped' | 'failed'
    reason?: string | undefined
  }[]
}

/** The caller owns host routing, original request identity and retention across unmounts. */
export interface AutomationBatchController {
  preview(action: AutomationBatchAction, rows: readonly Row[]): Promise<AutomationPreview>
  /** A rejection is uncertain unless the caller marks the error with undispatched: true. */
  apply(preview: AutomationPreview): Promise<AutomationReceipt>
  inspect(id: string): Promise<AutomationReceipt>
  receipts?: readonly AutomationReceipt[] | undefined
}

/** The client owns calendar layout. Selection and operations keep the original directory reference. */
export type AutomationOccurrence = NonNullable<Row['occurrences']>[number]
export interface AutomationCalendarProps {
  rows: readonly Row[]
  missingCalendars: readonly string[]
  now: number
  partial: boolean
  loading: boolean
  hostName(row: Row): string
  onChoose(row: Row, occurrence?: AutomationOccurrence): void
  onViewRules(kind?: 'event' | 'progress' | 'goal' | 'heartbeat'): void
}

export interface AutomationWorkbenchProps {
  /** ref.hostId must be the same stable connection key as hostId. */
  hosts: readonly AutomationHostView[]
  onCreate(target?: Row): void
  onBack?: (() => void) | undefined
  onClose?: (() => void) | undefined
  onManage(row: Row): void
  onRefresh(): void
  onMore?: ((hostId: string) => void) | undefined
  onInspect?: ((row: Row) => void) | undefined
  /** Content of a single delivery target. The list owns selection, counts and keyboard navigation. */
  renderTarget?: ((row: Row) => ReactNode) | undefined
  calendarTimeZone?: string
  renderCalendar?: ((props: AutomationCalendarProps) => ReactNode) | undefined
  renderDetail?: ((row: Row, occurrence?: AutomationOccurrence) => ReactNode) | undefined
  batch?: AutomationBatchController | undefined
  locale?: string | undefined
}
