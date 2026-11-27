const core = ['packages/core/test/a2a-message-metadata.test.ts']
const shared = ['packages/client-ui/test/a2a-message-metadata.test.tsx']
const consumers = ['apps/desktop/test/a2a-primary-reading-consumers.test.tsx']
const bridge = ['apps/desktop/test/a2a-message-data-bridge.test.tsx']
export const messageMetadataMutations = [
  { name: 'journal-borrows-later-notice', path: 'packages/core/src/agent-global-message-queue.ts', tests: core,
    before: 'const selectedId = notificationId ?? this.db.prepare(', after: 'const selectedId = this.db.prepare(' },
  { name: 'journal-drops-result-clock', path: 'packages/core/src/agent-global-message-queue.ts', tests: core,
    before: 'preparedAt: notice.preparedAt ?? null, resultRecordedAt: notice.resultRecordedAt ?? null,',
    after: 'preparedAt: notice.preparedAt ?? null, resultRecordedAt: null,' },
  { name: 'rpc-drops-exact-notice', path: 'packages/core/src/public-rpc-service.ts', tests: core,
    before: "...(p.notificationId === undefined ? {} : { notificationId: rpcString(p.notificationId, 'Original notification ID') })",
    after: '...{}' },
  { name: 'codec-accepts-another-notice', path: 'packages/core/src/rpc-native-codec.ts', tests: core,
    before: 'if (selected.notificationId !== notificationId) fail()', after: 'if (false) fail()' },
  { name: 'clock-after-confirmed-notice', path: 'packages/client-ui/src/components/ConversationA2AMetadata.tsx', tests: shared,
    before: "props.message.delivery.state === 'queued' && notice?.state === 'submitted' && notice.resultRecordedAt != null",
    after: "false" },
  { name: 'card-borrows-later-notice', path: 'packages/client-ui/src/components/ConversationA2AMetadata.tsx', tests: shared,
    before: 'notificationId && notice?.notificationId === notificationId && notice.state',
    after: 'notificationId && notice?.notificationId && notice.state' },
  { name: 'card-invents-historical-confirmation', path: 'packages/client-ui/src/components/ConversationA2AMetadata.tsx', tests: shared,
    before: "const confirmedAt = notice?.state === 'submitted' ? notice.resultRecordedAt : undefined",
    after: "const confirmedAt = notice?.state === 'submitted' ? notice.resultRecordedAt ?? props.message.envelope.createdAt : undefined" },
  { name: 'card-labels-steer-as-idle', path: 'packages/client-ui/src/components/ConversationA2AMetadata.tsx', tests: shared,
    before: "notice?.mode === 'steer' ? '立即通知'", after: "notice?.mode === 'steer' ? '空闲后通知'" },
  { name: 'focus-omits-message-evidence', path: 'apps/desktop/src/renderer/src/components/FocusMessagePreview.tsx', tests: consumers,
    before: '{...conversationMessageEvidence(message)} ', after: '' },
  { name: 'repeat-location-keeps-original-closed', path: 'apps/desktop/src/renderer/src/components/ActivityView.tsx', tests: consumers,
    before: 'if (!detail.open) detail.open = true', after: 'void detail.open' },
  { name: 'desktop-drops-exact-notice', path: 'apps/desktop/src/renderer/src/components/DesktopClientUiProvider.tsx', tests: consumers,
    before: 'await api.sessions.readMessage(reference, messageId, notificationId)', after: 'await api.sessions.readMessage(reference, messageId)' },
  { name: 'mobile-drops-exact-notice', path: 'apps/mobile/src/conversation/MobileConversationSurface.tsx', tests: consumers,
    before: 'return client.readMessage({ messageId, ...(notificationId === undefined ? {} : { notificationId }) })', after: 'return client.readMessage({ messageId })' },
  { name: 'preload-drops-exact-notice', path: 'apps/desktop/src/preload/index.ts', tests: bridge,
    before: "ipcRenderer.invoke('sessions:message', session, messageId, notificationId)", after: "ipcRenderer.invoke('sessions:message', session, messageId)" },
  { name: 'card-uses-submit-clock-for-processing', path: 'packages/client-ui/src/components/ConversationA2AMetadata.tsx', tests: shared,
    before: '<RecordedTime at={delivery.at} time={time} withDate={acrossDays}', after: '<RecordedTime at={props.message.notification?.resultRecordedAt ?? delivery.at} time={time} withDate={acrossDays}' },
  { name: 'batch-repeats-notice-per-member', path: 'packages/client-ui/src/components/ConversationA2AReferences.tsx', tests: shared,
    before: '...metadata} scope="member" />', after: '...metadata} scope="letter" />' },
  { name: 'remount-saved-notice-after-adoption', path: 'packages/client-ui/src/lib/conversation-records.ts', tests: consumers,
    before: 'savedNotice ? { presentationKey: savedNotice.id }', after: 'savedNotice ? { presentationKey: record.id }' },
  { name: 'close-notice-source-after-adoption', path: 'packages/client-ui/src/components/ConversationMessage.tsx', tests: consumers,
    before: 'a2aNotificationId, origin?.id ?? recordSourceKey', after: 'a2aNotificationId, recordSourceKey' },
  { name: 'focus-receipt-drops-zone', path: 'apps/desktop/src/renderer/src/components/FocusMessagePreview.tsx', tests: consumers,
    before: 'timeFormatter={time}', after: 'timeFormatter={time.clock}' },
  { name: 'expose-seconds-in-header', path: 'packages/client-ui/src/components/ConversationA2AMetadata.tsx', tests: shared,
    before: 'time={time} minutes withDate=', after: 'time={time} withDate=' },
  { name: 'expose-default-mode-in-summary', path: 'packages/client-ui/src/components/ConversationA2AMetadata.tsx', tests: shared,
    before: "{scope === 'letter' && state !== 'queued' && exception", after: "{modeLabel(notice)}{scope === 'letter' && state !== 'queued' && exception" },
  { name: 'receipt-uses-inline-body', path: 'packages/client-ui/src/components/ConversationReceiptDisclosure.tsx', tests: ['packages/client-ui/test/a2a-original-reading.test.tsx'],
    before: 'const nested = useContext(InsideReceiptPopover)', after: 'const nested = true' },
  { name: 'discard-inspected-source-on-close', path: 'packages/client-ui/src/components/ConversationReceiptDisclosure.tsx', tests: ['packages/client-ui/test/a2a-original-reading.test.tsx'],
    before: 'presented && anchor &&', after: 'open && anchor &&' },
  { name: 'cached-unknown-never-reconciles', path: 'packages/client-ui/src/components/ConversationA2AReferences.tsx', tests: shared,
    before: 'current?.message && current.attempt === attempt', after: 'current?.message' }
]

export function transformMessageMetadata(source, path, name) {
  if (!name) return source
  const edit = messageMetadataMutations.find(item => item.name === name)
  if (!edit) throw Error('Unknown message metadata mutation: ' + name)
  if (path !== edit.path) return source
  if (source.split(edit.before).length !== 2) throw Error('Mutation must match exactly one production behavior: ' + name)
  return source.replace(edit.before, edit.after)
}
