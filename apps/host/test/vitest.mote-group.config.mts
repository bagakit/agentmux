import { defineConfig } from 'vitest/config'
import source from '../../desktop/scripts/fixtures/agent-schedules/vitest.config.mjs'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../../..')
const variants = {
  'lose-discussion-read-guidance': ['apps/host/src/mote-group-discussion.ts',
    'application: { schema: MOTE_GROUP_DISCUSSION_SCHEMA, data: { groupId, messageId: sourceMessageId, senderMoteId, recipientMoteId } }',
    "application: { schema: 'agentmux.mote-group.wrong-schema.v1', data: { groupId, messageId: sourceMessageId, senderMoteId, recipientMoteId } }"],
  'mislabel-parked-group-input': ['apps/host/src/mote-group.ts',
    "return { ...identity, status: 'pending', ...(receipt.continuation ? { continuation: receipt.continuation } : {}),",
    "return { ...identity, status: receipt.continuation ? 'failed' : 'pending',"],
  'drop-original-group-handoff': ['apps/host/src/mote-group.ts',
    "receipt.status === 'unknown' && receipt.continuation === 'continue-handoff'", 'false'],
  'retry-unrelated-group-invitation': ['apps/host/src/mote-group.ts',
    '          const observation = await readReceipt(message.groupId, record).then',
    "          if (mode === 'manual' && membership.member.thread) await advanceInvitation(message.groupId, moteId, generation, membership.member.thread)\n          const observation = await readReceipt(message.groupId, record).then"],
  'reuse-parked-group-action-after-error': ['apps/host/src/mote-group.ts',
    'const delivery = { ...previous, status, issue: currentIssue(error) }',
    'const delivery = { ...record.delivery, status, issue: currentIssue(error) }'],
  'group-directory-wrong-address': ['apps/host/src/mote-group-store.ts',
    "url: formatAmuxObjectLink({ kind: 'mote-group', groupId: id })", "url: formatAmuxObjectLink({ kind: 'mote-group', groupId: 'wrong-group' })"],
  'wait-for-live-group-history': ['apps/host/src/mote-group.ts', "const stored = input.receiptProjection === 'stored'", 'const stored = false'],
  'block-fast-publication': ['apps/host/src/mote-group.ts', "if (participation || receiptProjection === 'stored') return { message }", "if (participation) return { message }"],
  'trust-other-turn': ['apps/host/src/mote-group.ts', 'activity.nativeTurnId === native.turnId &&', 'true &&'],
  'hide-confirmed-group-read': ['apps/host/src/mote-group.ts', '...(read ? { read: true } : {})', '...(read ? {} : { read: true })'],
  'drop-contextual-audience': ['apps/host/src/mote-group-store.ts', "if (body.participation === 'contextual' || inviteUnmentioned)", 'if (inviteUnmentioned)'],
  'ignore-club-mention-policy': ['apps/host/src/mote-group-store.ts', 'this.settings(db, body.groupId).considerOtherMentions === true', 'false'],
  'handoff-without-binding': ['apps/host/src/mote-group.ts',
    'membership = await actorMembership(input.groupId, actor)',
    'membership = await store.member(input.groupId, input.memberMoteId)'],
  'private-report-without-outbox': ['apps/host/src/mote-group-store.ts',
    "if (reportSender && this.kind === 'direct') db.prepare(", 'if (false && reportSender) db.prepare('],
  'schedule-reuses-rejoined-member': ['apps/host/src/mote-group-store.ts',
    "record.member.state !== 'active' || scheduledGenerations.get(delivery.moteId) !== memberGeneration",
    "record.member.state !== 'active'"],
  'pause-claimed-mote-work-on-reopen': ['apps/host/src/continuous-progress-loop-manager.ts',
    "loop.pendingCompletion && loop.status === 'active' && !loop.moteWork", "loop.pendingCompletion && loop.status === 'active'"],
  'conflate-mote-space-and-topic': ['apps/host/src/mote-group.ts',
    'sameMotePreferencesTarget(snapshot.target, target)', 'snapshot.identity.moteId === target.spaceId'],
  'ignore-private-priority': ['packages/core/src/client.ts',
    "saved.intent.source.backgroundPriority ? 'priority' : 'ordinary'", "'ordinary'"],
  'steer-with-private-priority': ['packages/core/src/client.ts',
    "saved.intent.source.kind === 'prompt' && saved.intent.source.backgroundPriority ? { nativeIdleOnly: true }", "false ? { nativeIdleOnly: true }"],
  'image-without-thread-scope': ['apps/host/src/mote-direct.ts',
    'const { messages } = await inspectPrivate(image.threadId, mote, { messageId: image.messageId }, context)',
    'const messages = [await owner.store.messageById(image.threadId, image.messageId)]'],
  'direct-schedule-wrong-peer': ['packages/core/src/mote/direct.ts',
    'peer: target(input.peer)', 'peer: target(input.mote)'],
  'assignment-title-from-body': ['packages/core/src/mote/scheduled-work.ts',
    'if (p.displayTitle === undefined) return p', 'if (p.displayTitle === undefined) return { ...p, displayTitle: p.body }'],
  'direct-schedule-drops-title': ['apps/host/src/mote-direct.ts',
    'context.schedule({ ...timing, target, prompt,', 'context.schedule({ ...timing, displayTitle: undefined, target, prompt,'],
  'group-schedule-drops-title': ['apps/host/src/mote-group.ts',
    'schedule({ ...timing, prompt: body,', 'schedule({ ...timing, displayTitle: undefined, prompt: body,'],
  'direct-schedule-trusts-returned-title': ['packages/core/src/mote/direct.ts',
    'scheduleMatchesCreation(schedule, { ...timing,', 'scheduleMatchesCreation(schedule, { ...timing, displayTitle: schedule.displayTitle,'],
  'group-schedule-trusts-returned-title': ['packages/core/src/mote/group.ts',
    'scheduleMatchesCreation(schedule, { ...timing,', 'scheduleMatchesCreation(schedule, { ...timing, displayTitle: schedule.displayTitle,'],
  'direct-schedule-reuses-operation': ['apps/host/src/continuous-progress-loop-manager.ts',
    'const operationId = `scheduled/${loopId}/${occurrenceAt}`', 'const operationId = `scheduled/${loopId}/first`'],
  'publication-detached-from-message': ['apps/host/src/mote-group-store.ts',
    'if (occurrence) remember(occurrence.scheduleId, occurrence.occurrenceAt, body.id)', 'if (false && occurrence) remember(occurrence.scheduleId, occurrence.occurrenceAt, body.id)'],
  'direct-pair-order': ['apps/host/src/mote-direct.ts',
    'const members = [mote, peer].sort((left, right) => left.spaceId < right.spaceId ? -1 : 1)',
    'const members = [mote, peer]'],
  'main-authority': ['apps/host/src/mote-group.ts',
    'if (!reference || reference.hostId !== actor.hostId || reference.sessionId !== actor.agentSessionId)',
    'if (false)'],
  'duplicate-send': ['apps/host/src/mote-group.ts', 'if (!fresh) return { message: participation', 'if (false) return { message: participation'],
  'drop-delivery-recovery': ['apps/host/src/mote-group.ts', 'function wake(at = Date.now()) {\n      if (!running) return',
    'function wake(at = Date.now()) {\n      return'],
  'mix-assignment-replies': ['apps/host/src/mote-group-store.ts', "AND json_extract(data,'$.replyToMessageId')=?",
    "AND json_extract(data,'$.replyToMessageId') IS NOT NULL AND ? IS NOT NULL"],
  'drop-quote': ['apps/host/src/mote-group.ts', 'key.submissionId, quoted, message, record.delivery)', 'key.submissionId, undefined, message, record.delivery)'],
  'peer-without-final-membership': ['apps/host/src/mote-group-discussion.ts',
    '}, () => assertMembership(target), routed ? target.peerAuthority : undefined)', '}, async () => {}, routed ? target.peerAuthority : undefined)'],
  'reply-admission': ['apps/host/src/mote-group.ts',
    'if (!accepted(receipt) || fact?.userContent', 'if (fact?.userContent'],
  'reply-readback': ['apps/host/src/mote-group.ts',
    'if (prior) {\n      const { author } = prior.message', 'if (false && prior) {\n      const { author } = prior.message'],
  'membership-generation': ['apps/host/src/mote-group.ts',
    "requireActive(source.membership, source.record.memberGeneration ?? 'original')",
    "requireActive(source.membership)"],
  'topic-confinement': ['apps/host/src/mote-group-files.ts', 'readDirectory(physical, input.path, true)', 'readDirectory(physical, input.path)']
} as const
const variant = process.env.AMUX_MOTE_GROUP_MUTANT as keyof typeof variants | undefined
if (variant && !Object.hasOwn(variants, variant)) throw Error('Unknown Group mutation ' + variant)
export default defineConfig({ ...source, plugins: [...source.plugins ?? [], {
  name: 'original-mote-group-mutation', enforce: 'pre', load(id) {
    if (!variant) return
    const [path, before, after] = variants[variant]
    if (id.split('?')[0] !== resolve(root, path)) return
    const body = readFileSync(id, 'utf8')
    if (body.split(before).length !== 2) throw Error('Original Group mutation anchor changed')
    return body.replace(before, after)
  }
}], test: { ...source.test, include: ['apps/host/test/mote-group.test.ts'], passWithNoTests: false,
  maxWorkers: 1, fileParallelism: false, testTimeout: 120000 } })
