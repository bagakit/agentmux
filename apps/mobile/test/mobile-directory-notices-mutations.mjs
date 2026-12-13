export const directoryNoticeMutations = {
  'global-session-warning': { file: 'apps/mobile/src/MobileApp.tsx',
    before: 'const connectionNotice = !conversationVisible && workspaceVisible',
    after: 'const connectionNotice = conversationStatusLabel ? conversationStatusLabel : !conversationVisible && workspaceVisible', target: 'scopes missing selected-session metadata' },
  'lost-session-diagnostic': { file: 'apps/mobile/src/conversation/MobileConversationStatus.tsx',
    before: 'return <section className="mobile-session-diagnostic"',
    after: 'return <section hidden className="mobile-session-diagnostic"', target: 'scopes missing selected-session metadata' },
  'no-directory-refresh': { file: 'apps/mobile/src/navigation/MobileDirectoryNotice.tsx', before: 'className="mobile-text-button mobile-directory-retry" onClick={retry}', after: 'className="mobile-text-button mobile-directory-retry" onClick={() => {}}', target: 'keeps focus issues' },
  'lost-directory-reason': { file: 'apps/mobile/src/navigation/MobileDirectoryNotice.tsx', before: 'text={issue.message}', after: 'text="资料未确认"', target: 'keeps focus issues' }
}
