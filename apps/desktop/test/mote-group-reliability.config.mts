import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import base from '../scripts/fixtures/agent-schedules/vitest.config.mjs'

const require = createRequire(new URL('../package.json', import.meta.url))
const renderer = ['react', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'react-dom', 'react-dom/client'].map(name => ({
  find: new RegExp('^' + name + '$'), replacement: require.resolve(name)
}))
const variant = process.env.AMUX_GROUP_RELIABILITY_MUTANT
const mutations = {
  'drop-original-group-thread': ['MoteGroupConversation.tsx', '{originalThread}', '{null}'],
  'overlap-poll': ['MoteGroupConversation.tsx', 'if (quiet && reading.current !== null) return', 'if (false && quiet && reading.current !== null) return'],
  'lock-conflict': ['MoteGroupSettings.tsx', "issue.code === 'MOTE_GROUP_REVISION_CONFLICT'", "issue.code === 'CONTROL_FAILED'"],
  'invite-gone': ['MoteGroupInvitePicker.tsx', 'disabled={disabled || !members.length || members.length !== selected.length}', 'disabled={disabled || !Object.keys(value).length}'],
  'keep-inactive-avatar': ['MoteGroupSettings.tsx', 'const retained = changes.avatarMoteIds.filter(id => active.some(member => member.moteId === id))',
    'const retained = changes.avatarMoteIds'],
  'miss-exact-mention': ['MoteGroupMessageInput.tsx', 'if (completing.current) confirmed.add(completing.current)', 'if (false) confirmed.add("unconfirmed")'],
  'conflate-reports': ['MoteAssignment.tsx', 'reply.replyToMessageId === target.messageId ? [reply.author.moteId]', 'true ? [reply.author.moteId]'],
  'mix-group-progress': ['MoteGroupConversation.tsx', 'replies={byReply.get(message.id)}', 'replies={new Map([...byReply.values()].flatMap(replies => [...replies]))}'],
  'equal-group-receipt-sectors': ['MoteGroupProgress.tsx', 'covered += list.length', 'covered += deliveries.length / columns.length'],
  'hide-pending-receipt-action': ['MoteGroupProgress.tsx', "pending: '核对投递', unknown:", 'unknown:'],
  'inline-group-receipt': ['MoteGroupProgress.tsx', 'boundary={boundary} dismissWhenAnchorHidden',
    'boundary={boundary} container={readingViewport.current} dismissWhenAnchorHidden'],
  'omit-current-profile': ['MoteGroupConversation.tsx', "{own && message.author.kind === 'human' ? renderMessageAvatar({", '{false ? renderMessageAvatar({'],
  'omit-saved-discussion-progress': ['MoteGroupConversation.tsx', 'if (result.discussionProgress?.length) setDiscussions', 'if (false) setDiscussions'],
  'stale-group-identity': ['MoteGroupConversation.tsx', 'if (result.group.revision < known.revision) return known', 'if (result.group.revision < known.revision) return result.group'],
  'live-only-timeline': ['MoteGroupConversation.tsx', "receiptProjection: 'stored', includeDiscussionProgress: true, ...(beforeSequence", "includeDiscussionProgress: true, ...(beforeSequence"],
  'no-keyboard-send': ['AgentComposer.tsx', '            onSubmit?.()', '            void onSubmit'],
  'plain-group-reply': ['MoteGroupConversation.tsx', 'return <AgentMarkdown content={message.body}', "return message.author.kind === 'mote' ? <div>{message.body}</div> : <AgentMarkdown content={message.body}"],
  'drop-group-http-opening': ['MoteGroupConversation.tsx', 'decorateText={decorate} {...(openHttpLink ? { openHttpLink } : {})}', 'decorateText={decorate}'],
  'drop-group-body-scheduling': ['MoteGroupConversation.tsx', 'ConversationBodyWorkContext.Provider value={bodyScope}', 'ConversationBodyWorkContext.Provider value={null}'],
  'drop-shared-speech-card': ['MoteGroupConversation.tsx', "ConversationMessageText, ConversationSpeechCard } from './ConversationMessageCard.js'",
    "ConversationMessageText, ConversationSpeechCard as OriginalSpeechCard } from './ConversationMessageCard.js'\nfunction ConversationSpeechCard({ renderBody }: Parameters<typeof OriginalSpeechCard>[0]) { return renderBody() }"],
  'reply-to-another-group-message': ['MoteGroupConversation.tsx', 'edit({ ...current, replyToMessageId: messageId })',
    'edit({ ...current, replyToMessageId: messages[0]?.id ?? messageId })'],
  'rebuild-history-on-draft-edit': ['MoteGroupConversation.tsx', '<GroupPublicMessages messages={messages}',
    '<GroupPublicMessages messages={messages.map(message => ({ ...message }))}'],
  'separate-club-message-alignment': ['MoteGroupConversation.tsx', 'ref={messageSurface} bubble personIdentity alignWithinRow',
    'ref={messageSurface} bubble personIdentity'],
  'poll-settled-group-deliveries': ['MoteGroupConversation.tsx', 'delivery.status !== \'failed\' && !isSettledTurn(delivery.turn) && !replies?.has(delivery.moteId)',
    'true'],
  'regress-confirmed-group-turn': ['MoteGroupConversation.tsx', "isSettledTurn(previous.turn) && (previous.turn !== 'idle' || !isSettledTurn(current.turn)) ? previous.turn : current.turn", 'current.turn'],
  'split-group-progress-batch': ['MoteGroupConversation.tsx', 'if (list.current) void readProgress(progressTargets.current)',
    'if (list.current) for (const id of progressTargets.current) void readProgress([id])'],
  'discard-confirmed-group-retry': ['MoteGroupConversation.tsx', "current.status === 'accepted' || delivery.status === current.status",
    'delivery.status === current.status'],
  'regress-group-discussion': ['MoteGroupConversation.tsx', 'observed && discussionEvidence[observed.state] > discussionEvidence[entry.state] ? observed : entry',
    'observed ?? entry'],
  'unbounded-group-discussions': ['MoteGroupConversation.tsx', '.sort((left, right) => left.sequence - right.sequence).slice(-MOTE_GROUP_DISCUSSIONS_PER_MESSAGE)',
    '.sort((left, right) => left.sequence - right.sequence)'],
  'ignore-discussion-observation-scope': ['MoteGroupConversation.tsx', 'inWindow && canAdvance',
    'inWindow && (canAdvance || true)'],
  'reindex-quiet-group-history': ['MoteGroupConversation.tsx', 'const changes = result.messages.filter(message =>\n            JSON.stringify(previous.byMessage.get(message.id)?.deliveries)',
    'const known = new Map(previous.messages.map(message => [message.id, message]))\n          const changes = result.messages.filter(message =>\n            JSON.stringify(known.get(message.id)?.deliveries)'],
  'wrong-group-attachment-root': ['MoteGroupFiles.tsx', 'resource.zoneId !== target.zoneId', 'false'],
} as const
const mutation = variant ? mutations[variant as keyof typeof mutations] : undefined
if (variant && !mutation) throw Error('Unknown Mote Group reliability mutant')

export default { ...base, esbuild: { jsx: 'automatic' as const },
  resolve: { ...base.resolve, alias: [...renderer, ...base.resolve.alias] },
  plugins: [...base.plugins, { name: 'mote-group-reliability-mutation', enforce: 'pre' as const, load(id: string) {
    if (!mutation || id.split('?')[0] !== resolve(base.root, 'packages/client-ui/src/components', mutation[0])) return
    const source = readFileSync(id, 'utf8')
    if (source.split(mutation[1]).length !== 2) throw Error('Mote Group reliability mutant must load its unique production anchor')
    return source.replace(mutation[1], mutation[2])
  } }],
  test: { environment: 'happy-dom', include: ['apps/desktop/test/mote-group-reliability.test.tsx'], passWithNoTests: false } }
