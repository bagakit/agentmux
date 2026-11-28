import base from './vitest.conversation-unified-consumers.config.mts'
import { defineConfig } from 'vitest/config'
import { relative, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { appendFileSync } from 'node:fs'
const root = resolve(import.meta.dirname, '../../..')
const policy = 'packages/client-ui/src/lib/conversation-send-receipts.ts'
const captured = 'packages/client-ui/src/components/CapturedConversationMessage.tsx'
const mark = 'packages/client-ui/src/components/ConversationReceiptMark.tsx'
const component = 'packages/client-ui/src/components/ConversationSubmissionMetadata.tsx'
const actions = 'packages/client-ui/src/components/ConversationActionMenu.tsx'
const linked = 'packages/client-ui/src/components/ConversationLinkedReceipt.tsx'
const native = 'packages/client-ui/src/components/ConversationView.tsx'
const message = 'packages/client-ui/src/components/ConversationMessage.tsx'
const raw = 'packages/client-ui/src/components/ConversationOriginalRecords.tsx'
const popover = 'packages/client-ui/src/components/ConversationDetailPopover.tsx'
const speaker = 'packages/client-ui/src/lib/conversation-speaker.ts'
const sources = 'packages/client-ui/src/lib/conversation-sources.ts'
const changes: Record<string, [string, string]> = {
  'hide-unconfirmed-state': ["'data-unconfirmed': mark.unconfirmed || undefined", "'data-unconfirmed': undefined"],
  'ignore-native-admission-mark': ['mark={inputMark(item, state.confirmed)}', "mark={inputMark(item, item.inputSubmission?.status === 'admitted')}"],
  'drop-accepted-tail': ['data-receipt-tail={linkedNativeBody || undefined}', 'data-receipt-tail={linkedNativeBody && !state.attention || undefined}'],
  'mislabel-failed-send': ["brief: '未送达', failed: true", "brief: '已接收', failed: false"],
  'drop-human-display-name': ['return speaker.humanName ?? selfLabel', "return 'You'"],
  'guess-native-received': ['const confirmed = accepted !== undefined && !refused', 'const confirmed = true'],
  'lose-compact': ["const compact = !options.original && (!show || deliveredUnconfirmed || (state.confirmed || hasNativeCounterpart) && confirmedMode !== 'keep')", 'const compact = false'],
  'off-keeps-full-card': ["const compact = !options.original && (!show || deliveredUnconfirmed || (state.confirmed || hasNativeCounterpart) && confirmedMode !== 'keep')", "const compact = !options.original && state.confirmed && (confirmedMode !== 'keep' || !show)"],
  'lose-unique-original': ['const hidden = !state.attention && options.nativeReadable === true &&', 'const hidden = !state.attention &&'],
  'keep-motion-after-admission': ["if (confirmed) return { icon: 'conversation.delivery-admitted'", "if (confirmed) return { sending: true, icon: 'conversation.delivery-sending'"],
  'disable-identical-inspection': ["children == null || repeatsBody?.()", 'children == null'],
  'collapse-different-original': ['item.content === nativeText', 'true'],
  'collapse-partial-native': ['original.readingRange || body.readingRange || ', ''],
  'mount-original-with-record': ['{recordDetails}', '{recordDetails}{children}'],
  'remove-original-actions': ['<ConversationRecordContent {...card} time={null} bodyFirst />', '<ConversationRecordContent {...card} actions={null} time={null} bodyFirst />'],
  'repeat-adopted-preview': ['{linkedNativeBody ? <ConversationLinkedReceipt', "{linkedNativeBody ? <span className='message-disclosure__preview'>{item.content}</span> : null}{linkedNativeBody ? <ConversationLinkedReceipt"],
  'inline-linked-original': ['  const title = mark.label', "  if (page === 'original') return <div>{children}</div>\n  const title = mark.label"],
  'inline-native-receipt-evidence': ['!receiptRecords.includes(source) && !observations.includes(source)', '!observations.includes(source)'],
  'repeat-body-owner-receipt': ['source.id !== bodyOwner && ', ''],
  'duplicate-framed-screenshot': ["if (adoptedImageBody === undefined ||", "if (prefix || adoptedImageBody === undefined ||"],
  'discard-dialog-passages': [`!body.contains(node.closest('[role="dialog"]'))`, `!node.closest('[role="dialog"]')`],
  'ignore-linked-location': ['if (!reveal) return', 'if (true) return'],
  'repeat-terminal-label': ["label: inputStatus['terminal-confirmed'], unconfirmed: true", "label: inputStatus['terminal-confirmed'], brief: '已送入终端', unconfirmed: true"],
  'separate-primary-input': ["item.inputRef?.kind === 'prompt' && speaker?.role === 'human'", 'false'],
  'ignore-document-visibility': ["animation={visible ? 'orbit' : 'none'}", 'animation="orbit"'],
  'confirm-differing-content': ["source.original.kind === 'native' && !source.original.item.conversation?.inputContentDifference", "source.original.kind === 'native'"]
}
const mutation = process.env.AGENTMUX_SEND_RECEIPT_MUTATION
if (mutation && !changes[mutation]) throw new Error('Unknown send receipt mutation: ' + mutation)
export default defineConfig({ ...base, cacheDir: '.cache/conversation-send-receipts', plugins: [...base.plugins ?? [], {
  name: 'send-receipt-effective-source', enforce: 'pre', transform(source, id) {
    const path = relative(root, id.split('?')[0]!)
    if (![policy, component, captured, mark, speaker, linked, actions, native, message, raw, popover, sources].includes(path)) return
    const target = mutation === 'separate-primary-input' || mutation === 'confirm-differing-content' ? captured : ['ignore-document-visibility', 'hide-unconfirmed-state'].includes(mutation ?? '') ? mark
      : mutation === 'discard-dialog-passages' ? actions
      : ['inline-linked-original', 'ignore-linked-location', 'disable-identical-inspection', 'mount-original-with-record'].includes(mutation ?? '') ? linked
      : mutation === 'collapse-partial-native' || mutation === 'inline-native-receipt-evidence' ? native : ['remove-original-actions', 'duplicate-framed-screenshot'].includes(mutation ?? '') ? message
      : mutation === 'drop-human-display-name' ? speaker : mutation === 'repeat-body-owner-receipt' ? sources
      : ['ignore-native-admission-mark', 'repeat-adopted-preview', 'drop-accepted-tail', 'mislabel-failed-send', 'collapse-different-original', 'keep-motion-after-admission', 'repeat-terminal-label'].includes(mutation ?? '') ? component : policy
    const replacement = mutation && path === target ? changes[mutation]! : undefined
    if (replacement && source.split(replacement[0]).length !== 2) throw new Error('Send receipt mutation anchor is not unique: ' + mutation)
    const code = replacement ? source.replace(...replacement) : source
    if (process.env.AGENTMUX_SEND_RECEIPT_LOADED) appendFileSync(process.env.AGENTMUX_SEND_RECEIPT_LOADED, JSON.stringify({ path, mutation: mutation ?? null,
      originalSHA256: createHash('sha256').update(source).digest('hex'), sha256: createHash('sha256').update(code).digest('hex') }) + '\n')
    return replacement ? { code, map: null } : undefined
  }
}], test: { ...base.test, include: ['apps/desktop/test/conversation-send-receipts.test.tsx',
  'apps/desktop/test/conversation-submission-presentation.test.tsx', 'apps/desktop/test/conversation-submission-reader.test.tsx',
  'apps/desktop/test/conversation-receipt-gallery.test.tsx'], passWithNoTests: false } })
