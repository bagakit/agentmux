import { browserPageCapabilityNames } from '@agentmux/core/browser-page-capability'
import type { BrowserOperationJournal } from './browser-operation-journal.js'
import { summarizeBrowserValue } from './browser-operation-step.js'
import { appendBrowserWarning, finishBrowserProgramStep } from './browser-program-completion.js'
import { pageStepEvidence, recordBrowserStepEvidence, screenshotStepEvidence, type BrowserStepEvidenceStore } from './browser-step-evidence.js'
import type { BrowserOperation, BrowserOperationStep } from './model/browser-operation.js'
import type { BrowserStepEvidenceContent } from './model/browser-step-evidence.js'
import type { BrowserStructuredOutputReceipt } from './model/browser-structured-output.js'
import type { BrowserPageSnapshot, BrowserScreenshotCapture } from './model/page.js'

type StepOwner = {
  journal?: BrowserOperationJournal | undefined
  evidence?: BrowserStepEvidenceStore | undefined
  privateParameters?: boolean
  savedExtraction?: boolean
  onWarning?(message: string): void
  onPhaseChange?(): void
  signal?: AbortSignal | undefined
}

type Diagnostic = Extract<BrowserStepEvidenceContent, { kind: 'diagnostic' }>
type StepResult = { status: 'completed'; value: unknown } |
  { status: 'failed' | 'stopped'; error: unknown; diagnostic?: { navigationId: string; content: Diagnostic } }

/** A saved extraction keeps field identities and statuses. Values stay with the original result. */
function extractionEvidence(original: BrowserStructuredOutputReceipt): BrowserStructuredOutputReceipt {
  return { ...original, fields: original.fields.map(({ value: _value, actual: _actual, preview: _preview, detail: _detail, ...field }) =>
    ({ ...field, inline: false, ...(field.status === 'observed' ? {} : { detail: `Recorded field status: ${field.status}. Read the original result for details.` }) })) }
}

const waits = new Set(browserPageCapabilityNames('wait'))

/** Only the first outstanding wait owns the visible phase. A later read cannot end it. */
export function createBrowserStepReceipts(operation: BrowserOperation, owner: StepOwner) {
  const pending = new Map<number, string>()
  async function updateWait(step: BrowserOperationStep) {
    if (owner.signal?.aborted || (operation.phase !== 'running' && operation.phase !== 'waiting')) return
    const first = pending.keys().next().value
    if (step.status === 'running') pending.set(step.sequence, step.label)
    else pending.delete(step.sequence)
    if (first === pending.keys().next().value) return
    operation.phase = pending.size ? 'waiting' : 'running'
    operation.summary = pending.size ? `Waiting: ${pending.values().next().value}` : 'Agent is operating the Browser'
    const written = owner.journal?.setPhase(operation.id, operation.phase, { summary: operation.summary })
    owner.onPhaseChange?.()
    await written
  }

  return async (step: BrowserOperationStep) => {
    await owner.journal?.startStep(operation.id, step)
    const waiting = waits.has(step.method)
    if (waiting) await updateWait(step)
    return stepReceipt(operation, step, owner, waiting ? updateWait : undefined)
  }
}

/** A step owns its evidence and terminal journal entry even if page calls finish out of order. */
function stepReceipt(operation: BrowserOperation, step: BrowserOperationStep, owner: StepOwner,
  updateWait?: (step: BrowserOperationStep) => Promise<void>) {
  const { journal, evidence } = owner
  async function record(content: BrowserStepEvidenceContent, navigationId: string, recovery = false): Promise<boolean> {
    if (!evidence) return false
    try {
      const reference = await recordBrowserStepEvidence(evidence, {
        operationId: operation.id, sequence: step.sequence, browserId: operation.browserId, navigationId
      }, content)
      step.evidence ??= []
      // Recovery checkpoints arrive in progress order. Keep the final disposition first,
      // ahead of earlier attempts and the generic failure diagnostic.
      if (recovery) step.evidence.unshift(reference)
      else step.evidence.push(reference)
      return true
    } catch {
      step.evidenceWarning = 'Step evidence could not be saved. The action result is retained; inspect the page and check local storage before recording again.'
      operation.warning = appendBrowserWarning(operation.warning, step.evidenceWarning)
      owner.onWarning?.(step.evidenceWarning)
      return false
    }
  }

  async function recordResult(value: unknown) {
    if (!evidence) return
    const { method } = step
    if (owner.privateParameters && (method === 'snapshot' || (method === 'extractStructured' && !owner.savedExtraction))) {
      step.evidenceWarning = 'Automatic page observations were not retained because this task uses private invocation parameters. Inspect the live page for its current state.'
    } else if (method === 'snapshot') {
      const page = value as BrowserPageSnapshot
      await record(pageStepEvidence(page), page.navigationId)
    } else if (method === 'captureScreenshot') {
      const capture = value as BrowserScreenshotCapture
      await record(screenshotStepEvidence(capture), capture.navigationId)
    } else if (method === 'extractStructured') {
      const original = value as BrowserStructuredOutputReceipt
      const receipt = owner.savedExtraction ? extractionEvidence(original) : original
      await record({ kind: 'structured-output', receipt }, receipt.source.navigationId)
    }
  }

  async function finish(result: StepResult) {
    step.status = result.status
    step.finishedAt = Date.now()
    if (result.status === 'completed') {
      step.summary = summarizeBrowserValue(result.value)
      await recordResult(result.value)
    } else {
      step.summary = owner.privateParameters
        ? 'Browser task page call did not report completion. Raw error text is withheld because this invocation contains private parameters; inspect the page before retrying.'
        : (result.error instanceof Error ? result.error.message : String(result.error)).slice(0, 240)
      if (result.diagnostic) await record(result.diagnostic.content, result.diagnostic.navigationId)
    }
    // A history write failure must preserve the acknowledged result.
    if (journal) await finishBrowserProgramStep(operation, 'step history write', async () => {
      const written = await journal.finishStep(operation.id, step.sequence, {
        status: result.status, ...(step.summary ? { summary: step.summary } : {}),
        ...(step.evidence ? { evidence: step.evidence } : {}),
        ...(step.evidenceWarning ? { evidenceWarning: step.evidenceWarning } : {}),
        ...(step.target ? { target: step.target } : {}),
        ...(step.replay ? { replay: step.replay } : {}),
        ...(step.effects ? { effects: step.effects } : {})
      })
      if (!written) return 'The original Browser step history could not be confirmed. Inspect the original operation before repeating an action.'
    })
    if (updateWait) await updateWait(step)
  }

  return { waiting: updateWait !== undefined, finish, recordRecovery: (content: Diagnostic, navigationId: string) => record(content, navigationId, true) }
}
