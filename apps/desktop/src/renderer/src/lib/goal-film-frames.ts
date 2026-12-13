import type { DemandDelegation } from '@agentmux/demand/delegations'
import { workspaceFilePreviewFormat } from '@agentmux/editor-extensions/catalog'
import { api } from './api'
import { acceptsTimelineImage, TIMELINE_FRAME_MAX_BYTES, type TimelineFrame } from './timeline-film'

/** A file evidence receipt already names the Workspace-relative path. Never
 * resolve text references or substitute the currently selected Project. */
export function goalReportFrames(goalId: string, attempt: DemandDelegation): TimelineFrame[] {
  const frames: TimelineFrame[] = []
  const report = attempt.report
  if (!report) return frames
  for (const check of report.grounding.checks) for (const ref of check.evidence) {
    if (typeof ref === 'string' || ref.kind !== 'file' || !ref.revision) continue
    const { hostId, workspaceId, workspacePath, zoneId, zonePath, logicalDirectory, path } = ref.resource
    const format = workspaceFilePreviewFormat(path)
    if (format?.kind !== 'image' || format.sourceEditable || !acceptsTimelineImage(format.mimeType)) continue
    const expectedRevision = ref.revision
    const key = JSON.stringify(['goal-report', goalId, attempt.operationId, report.operationId, report.authorAgentSessionId,
      report.replyMessageId, hostId, workspaceId, workspacePath, zoneId, zonePath, logicalDirectory, path, expectedRevision])
    if (frames.some(frame => frame.key === key)) continue
    frames.push({
      key, label: path.slice(path.lastIndexOf('/') + 1),
      async load() {
        const result = await api.files.readPreview(workspaceId, path, {
          purpose: 'thumbnail', expectedResource: { hostId, workspacePath }, expectedRevision
        })
        // The Files owner checks the original root and revision and bounds
        // thumbnail reads. A changed file remains accessible via the report.
        if (result.status !== 'ready' || result.revision !== expectedRevision || result.kind !== 'image' ||
            result.mimeType !== format.mimeType || result.byteLength > TIMELINE_FRAME_MAX_BYTES ||
            result.bytes.byteLength !== result.byteLength) return null
        return new Blob([result.bytes.slice()], { type: result.mimeType })
      }
    })
    if (frames.length === 6) return frames
  }
  return frames
}
