import type { AgentTaskDelivery, AgentTaskDeliveryIssue } from './agent-task-handoff'
import type { AgentInputSubmissionReceipt } from '@agentmux/core'
import type { AgentSteerQueueEntry } from '../store'
import type { ExistingAgentTarget } from './session-presentation'
import type { BatchPage, BrowserMaterial } from './survey-batch'

/** Frozen at review, never rebuilt from today's selection or the latest Agent turn. */
export type SurveyDeriveSubmission = {
  target: ExistingAgentTarget
  agentName: string
  label: string
  question: string
  prompt: string
  citations: boolean
  sources: { page: Pick<BatchPage, 'regionId' | 'page'>; material: BrowserMaterial; label?: string | undefined }[]
  delivery?: AgentTaskDelivery | undefined
  issue?: AgentTaskDeliveryIssue | undefined
}

/** Cold receipts can show the submitted material. They never acquire a new Browser lease. */
export type SurveyDeriveReceiptInput = Omit<SurveyDeriveSubmission, 'sources'> & {
  sources: { page?: Pick<BatchPage, 'regionId' | 'page'>; material: BrowserMaterial; label?: string | undefined }[]
  restored?: { entry?: AgentSteerQueueEntry; receipt?: AgentInputSubmissionReceipt }
}
