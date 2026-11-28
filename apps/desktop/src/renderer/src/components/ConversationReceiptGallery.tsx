import { useMemo, useState } from 'react'
import type { AgentSessionHistoryPage, AgentSessionHistoryResourceRequest, AgentTimelineItem } from '@agentmux/core'
import { renderHumanMessage } from '@agentmux/core/agent-message-render'
import { fileUploadRevision } from '@agentmux/core/files'
import { ClientUiProvider, useClientUiPlatform } from '@agentmux/client-ui/platform'
import { ConversationView } from '@agentmux/client-ui/components/ConversationView'
import { projectConversationReading } from '@agentmux/client-ui/conversation-records'
import { CONVERSATION_CONFIRMED_SEND_RECEIPTS, type ConversationConfirmedSendReceipt } from '@agentmux/client-ui/conversation-send-receipts'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import { SurfaceModeSwitch } from './SurfaceModeSwitch'
import previewImage from '../../../../resources/avatar-series/mote-silhouettes/flat.png?inline'
import './conversation-receipt-gallery.css'

type ReceiptPhase = 'waiting' | 'terminal-confirmed' | 'admitted' | 'merged' | 'file-references' | 'missing-image'
const sessionId = 'gallery-receipt', hostId = 'gallery-host', submissionId = 'gallery-original-input'
const nativeSource = { providerId: 'codex', nativeSessionId: 'gallery-native' }
const acceptedRecord = { hostId, agentSessionId: sessionId, source: { kind: 'native' as const, ...nativeSource, recordId: 'gallery-accepted' } }
const inputKey = { kind: 'prompt' as const, agentSessionId: sessionId, expectedRun: { runId: 'gallery-only' }, submissionId }
const timestamp = Date.UTC(new Date(0).getUTCFullYear(), 0, 1, 1, 41)
const imagePath = '/gallery/.agentmux/pasted/avatar-preview.png'
const imageToken = '@' + imagePath
const imageBody = `看看这个头像。\n\n${imageToken}\n\n我想保留这组颜色。`
const imageData = previewImage.slice(previewImage.indexOf(',') + 1)
const imageBytes = Uint8Array.from(atob(imageData), character => character.charCodeAt(0))
const image = { mimeType: 'image/png' as const, byteLength: imageBytes.length, revision: fileUploadRevision(imageBytes) }
const pngHeader = new DataView(imageBytes.buffer)
const selection = [{ start: imageBody.indexOf(imageToken), end: imageBody.indexOf(imageToken) + imageToken.length,
  bodyRevision: fileUploadRevision(new TextEncoder().encode(imageBody)), upload: { ...image, hostId, agentSessionId: sessionId,
    expectedRun: inputKey.expectedRun, operationId: 'gallery-avatar', name: 'avatar-preview.png' } }]
const readPastedImage = async (path: string) => path === imagePath ? { dataUrl: previewImage } : null
const readHistoryResource = async (request: AgentSessionHistoryResourceRequest) => {
  if (request.recordId !== acceptedRecord.source.recordId || request.partIndex !== 1 || request.expectedReference !== previewImage) {
    throw new Error('This gallery contains one original image.')
  }
  return { ...request, reference: previewImage, result: { status: 'read' as const, mimeType: image.mimeType, dataBase64: imageData,
    byteLength: image.byteLength, width: pngHeader.getUint32(16), height: pngHeader.getUint32(20) } }
}
const phases = [
  { value: 'waiting', label: '等待' },
  { value: 'terminal-confirmed', label: '待核实' },
  { value: 'admitted', label: '已接收' },
  { value: 'merged', label: '合并后' },
  { value: 'file-references', label: '引用' },
  { value: 'missing-image', label: '需换图' },
] as const
const descriptions: Record<ReceiptPhase, string> = {
  waiting: '原输入正在等待 Agent；此示例保留原文与等待反馈。',
  'terminal-confirmed': '点开气泡旁的回执图标，可查看终端写入和 Agent 接收状态。',
  admitted: '原输入已确认被 Agent 接收；这不表示任务已完成。',
  merged: '点小勾查看投递状态与详情。',
  'file-references': '原生附件发送前无法读取，Agent 已接收可用的文件引用。',
  'missing-image': '这张图片无法发送，原消息仍可从发送队列移回草稿。',
}
const preferenceLabels: Record<ConversationConfirmedSendReceipt, string> = { keep: '保持卡片', compact: '安静一行（默认）', hide: '隐藏正常回执' }

/** Local illustrative records, rendered by the original shared reader without sending or saving. */
export function ConversationReceiptGallery() {
  const host = useClientUiPlatform()
  const [phase, setPhase] = useState<ReceiptPhase>('waiting')
  const [showReceipts, setShowReceipts] = useState(true)
  const [confirmedReceipt, setConfirmedReceipt] = useState<ConversationConfirmedSendReceipt>('compact')
  const platform = useMemo(() => ({ ...host, conversationShowSendReceipts: showReceipts, conversationConfirmedSendReceipt: confirmedReceipt }), [host, showReceipts, confirmedReceipt])
  const revision = phases.findIndex(option => option.value === phase) + 1
  const messageId = '8JKwAHjUvq5R'
  const mergedImage = phase === 'merged'
  const historyPage: AgentSessionHistoryPage | undefined = mergedImage || phase === 'file-references' ? { agentSessionId: sessionId, sourceHostId: hostId,
    source: nativeSource, nextCursor: null, items: [
      { id: acceptedRecord.source.recordId, kind: 'user-message', startedAt: timestamp + revision, contentParts: [
        { kind: 'text', text: renderHumanMessage(messageId, imageBody.replace(imageToken, mergedImage ? '[Image 1]' : '[Image 1: "avatar-preview.png"]')) },
        ...(mergedImage ? [{ kind: 'resource' as const, resourceType: 'image' as const, reference: previewImage }] : [])],
        conversation: { adoptedInput: { key: inputKey }, nativeInput: { source: nativeSource, semanticItemId: acceptedRecord.source.recordId, textMessage: true, messageId,
          ...(mergedImage ? { images: [image] } : {}) } } },
      { id: 'gallery-native-original', kind: 'activity', startedAt: timestamp + revision, contentParts: [], conversation: { sameEvent: acceptedRecord } },
    ] } : undefined
  const item: AgentTimelineItem = { id: submissionId, agentSessionId: sessionId, kind: 'user_message', source: 'user', status: 'complete',
    createdAt: timestamp, updatedAt: timestamp + revision, title: 'Original illustrative input', content: imageBody, publicContent: 'confirmed', authorHuman: true,
    inputImages: selection,
    inputRef: inputKey,
    inputSubmission: phase === 'file-references' ? { status: 'admitted', observation: 'closed', imageDelivery: 'file-references' }
      : phase === 'missing-image' ? { status: 'waiting', observation: 'owned', unavailableImage: 1 }
      : { status: phase === 'merged' ? 'admitted' : phase, observation: phase === 'waiting' ? 'owned' : 'closed' },
    ...(mergedImage ? { conversation: { sameEvent: acceptedRecord } } : {}) }
  const reading = projectConversationReading({ agentSessionId: sessionId, executionHostId: hostId,
    historyPage,
    coverage: [{ source: { kind: 'captured' }, origin: 'beginning', earlier: 'complete', current: 'complete-through-cut', readExtent: { through: 'gallery-only' }, gaps: [] }],
    timeline: { agentSessionId: sessionId, sourceHostId: hostId, revision, items: [item] } })
  return <section id="send-receipts" className="wf-gallery__section receipt-gallery" aria-labelledby="receipt-gallery-title" data-gallery-receipt-phase={phase}>
    <header className="receipt-gallery__heading">
      <h2 id="receipt-gallery-title"><SemanticIcon name="action.send" size={17} />发送回执对照</h2>
    </header>
    <SurfaceModeSwitch value={phase} options={phases} onChange={setPhase} active ariaLabel="发送回执阶段" />
    <p className="receipt-gallery__explanation" role="status">{descriptions[phase]}</p>
    <div className="receipt-gallery__preferences">
      <label><input type="checkbox" checked={showReceipts} onChange={event => setShowReceipts(event.target.checked)} />显示发送回执</label>
      <label>确认后<select aria-label="确认后回执呈现" value={confirmedReceipt} disabled={!showReceipts}
        onChange={event => setConfirmedReceipt(event.target.value as ConversationConfirmedSendReceipt)}>
        {CONVERSATION_CONFIRMED_SEND_RECEIPTS.map(value => <option key={value} value={value}>{preferenceLabels[value]}</option>)}
      </select></label>
    </div>
    <div className="receipt-gallery__conversation" aria-label="同一原输入的共享对话示例"><ClientUiProvider platform={platform}>
      <ConversationView sessionId={sessionId} executionHostId={hostId} page={historyPage ?? null} records={reading.records} originalRecords={reading.originalRecords}
        coverage={reading.timeline.coverage} active detailsOnlyMetadata sourceLabelsInDetails coverageSummary="示例来源"
        readPastedImage={readPastedImage} readHistoryResource={readHistoryResource} describeSpeaker={() => ({ name: 'You' })} />
    </ClientUiProvider></div>
  </section>
}
