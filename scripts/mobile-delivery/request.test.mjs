import test from 'node:test'
import assert from 'node:assert/strict'
import { requestPackage } from './request.mjs'

test('only the explicitly authorized, integrated release can be sent to the original packager', async () => {
  let original, sends = 0
  const plan = { sourceCommit: 'a'.repeat(40), request: { session: 'owner', approval: 'approval', operationId: 'op' } }
  const invoke = async (cmd, args) => {
    if (cmd === 'git') {
      assert.deepEqual(args, ['merge-base', '--is-ancestor', plan.sourceCommit, 'main'])
      return
    }
    const answer = result => ({ stdout: JSON.stringify({ ok: true, result }) })
    if (args[0] === 'message') {
      assert.deepEqual(args, ['message', 'read', '--host', 'local', '--operation-id', 'op'])
      return answer({ message: original ? { envelope: original } : null })
    }
    assert.deepEqual(args.slice(0, 6), ['agent', 'send', '--to-session', 'owner', '--operation-id', 'op'])
    sends++
    original = { recipientSessionId: 'owner', messageId: 'mid', body: args.at(-1) }
    return answer({ messageId: 'mid' })
  }
  await assert.rejects(requestPackage(plan, 'amux', invoke), /approval|approved/)
  plan.request.allowInterruption = true
  for (let i = 0; i < 2; i++) assert.equal((await requestPackage(plan, 'amux', invoke)).messageId, 'mid')
  plan.request.session = 'different'
  await assert.rejects(requestPackage(plan, 'amux', invoke), /original/)
  assert.equal(sends, 1)
})
