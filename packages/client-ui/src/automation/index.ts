import type { ReactElement, ReactNode } from 'react'
import type { BatchPreview, Page, Row } from '@agentmux/automation'

export { automationRuleLabel } from './display.js'
export { automationTargetRole } from './filters.js'
export { AutomationWorkbench } from './Workbench.js'

export interface AutomationHostView {
  hostId: string
  /** Opaque local generation, replaced when the original connection changes. */
  connectionKey?: string | undefined
  /** Verified owner for reapplying a saved predicate, never a routing token. */
  ownerRuntimeId?: string | undefined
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
type Role = 'receiver' | 'assigned'
/** A saved view is a predicate over the live, authorized directory, never an action target. */
export type AutomationFilters = {
  query: string
  kind: string
  hostId: string
  target: string
  owner?: string | undefined
  role: '' | Role
  /** Additional alternatives within each group. The first selection keeps its original wire shape. */
  more?: {
    hosts: readonly { hostId: string; owner?: string | undefined }[]
    kinds: readonly string[]
    roles: readonly Role[]
    targets: readonly string[]
  } | undefined
}

export interface AutomationSavedFiltersProps {
  value: AutomationFilters
  onApply(filters: AutomationFilters): void
  available(filters: AutomationFilters): boolean
}

export interface AutomationCalendarProps {
  /** An explicit type query takes precedence over the default visibility of heartbeat checks. */
  typeFilter?: string
  typeFilters?: readonly string[]
  isSelected?(row: Row, slot?: AutomationOccurrence): boolean
  onViewChecks?(): void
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
  /** Rename the original rule, retaining the request identity for an uncertain reply. */
  onRename?: ((row: Row, title: string, operationId: string) =>
    Promise<'confirmed' | 'conflict' | 'unavailable' | 'unknown'>) | undefined
  onRefresh(): void
  onMore?: ((hostId: string) => void) | undefined
  onInspect?: ((row: Row) => void) | undefined
  /** Content of a single delivery target. The list owns selection, counts and keyboard navigation. */
  renderTarget?: ((row: Row) => ReactNode) | undefined
  /** Independent actions are siblings of the filter and rule buttons, never nested inside them. */
  renderTargetAction?: ((row: Row, filter: ReactElement) => ReactNode) | undefined
  renderAgentLink?: ((row: Row) => ReactNode) | undefined
  calendarTimeZone?: string
  renderSavedFilters?: ((props: AutomationSavedFiltersProps) => ReactNode) | undefined
  renderCalendar?: ((props: AutomationCalendarProps) => ReactNode) | undefined
  /** When providing Agent actions and custom detail, include the action with its actual target role. */
  renderDetail?: ((row: Row, occurrence?: AutomationOccurrence) => ReactNode) | undefined
  batch?: AutomationBatchController | undefined
  locale?: string | undefined
}
