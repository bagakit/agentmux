import { defineConfig } from 'vitest/config'
import original from './vitest.mote-group.config.mts'

const variants = {
  'project-outbox-as-inbox': ['apps/host/src/mote-group-discussion-receipt.ts',
    'peerInbox?.runtimeId === recipient.runtimeId && peerInbox.keyFingerprint === recipientKeyFingerprint &&\n    peerInbox.messageId === messageId && peerInbox.operationId === operationId',
    'true'],
  'forward-to-replaced-group-core': ['packages/core/src/public-rpc-service.ts',
    'if (!isDeepStrictEqual(await route.client.agentMessageAuthority(), binding.groupAuthority))',
    'if (false && !isDeepStrictEqual(await route.client.agentMessageAuthority(), binding.groupAuthority))'],
  'accept-unrelated-prompt': ['apps/host/src/mote-group-member-origin.ts',
    "if (operationId !== key.submissionId || input.action === 'submit-input'", "if (input.action === 'submit-input'"],
  'forget-original-receipt': ['apps/host/src/mote-group.ts',
    'if (!stillMember && remote && record.key) {', 'if (false && !stillMember && remote && record.key) {'],
  'share-recovery-lane': ['apps/host/src/mote-group.ts',
    "options.remote ? [recoveryLane('local'), recoveryLane('linked')] : [recoveryLane()]", '[recoveryLane()]'],
  'wait-for-slow-observation': ['apps/host/src/mote-group.ts',
    'if (observe && member.reference) {', 'if (false && observe && member.reference) {'],
  'accept-changed-thread-action': ['packages/core/src/agent-creation-authority.ts',
    'proof.requestDigest !== agentCreationIntentDigest(request)', 'false'],
  'trust-unpinned-thread-key': ['apps/host/src/mote-group.ts',
    'base?.fingerprint !== remote.source.fingerprint || base?.publicKey !== remote.source.publicKey', 'false'],
  'trust-changed-private-discussion': ['apps/host/src/mote-group-discussion-receipt.ts',
    'moteGroupDiscussionBodyDigest(envelope.body) === expected.bodyDigest', 'true'],
  'forget-withdrawn-peer-inbox': ['apps/host/src/mote-group-discussion.ts',
    "if ('sender' in ref && !await store.discussionMembershipCurrent(ref, runtimeId?.()))", 'if (false)'],
} as const
const variant = process.env.AMUX_MIXED_GROUP_MUTANT as keyof typeof variants | undefined
if (variant && !Object.hasOwn(variants, variant)) throw Error('Unknown Group member mutation ' + variant)

export default defineConfig({
  ...original,
  plugins: [...(original.plugins ?? []), {
    name: 'original-linked-group-member-mutation', enforce: 'pre', transform(source, id) {
      if (!variant) return
      const [file, before, after] = variants[variant]
      if (!id.split('?')[0]!.endsWith('/' + file)) return
      if (source.split(before).length !== 2) throw Error('Original linked Group mutation anchor changed ' + variant)
      return source.replace(before, after)
    }
  }],
  test: { ...original.test, include: ['apps/host/test/mote-group-mixed-authority.test.ts'] }
})
