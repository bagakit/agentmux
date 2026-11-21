import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { DurableAgentMuxMessageQueue } from '../src/agent-global-message-queue.js'
import { nativeHistoryFixture } from './fixtures/native-history-session.js'

it.each([false, true])('native history fixture isolates saved input with compiled=%s', async compiled => {
  const outside = await mkdtemp(join(tmpdir(), 'agentmux-fixture-queue-override-'))
  const inherited = join(outside, 'messages.ndjson')
  vi.stubEnv('AGENTMUX_MESSAGE_QUEUE_PATH', inherited)
  let f: Awaited<ReturnType<typeof nativeHistoryFixture>> | undefined
  try {
    f = await nativeHistoryFixture('claude', '', { compiled })
    expect(process.env.AGENTMUX_MESSAGE_QUEUE_PATH).toBe(inherited)
    const { agentSessionId, run: expectedRun } = f.session
    const queue = Reflect.get(f.client, 'messageQueue') as DurableAgentMuxMessageQueue
    await queue.savePromptInput({
      key: { kind: 'prompt', agentSessionId, expectedRun, submissionId: 'fixture-isolated-input' },
      admissionIntent: { kind: 'manual-actor', expectedRun },
      execution: 'immediate',
      environment: { providerId: 'claude', executorId: 'claude' },
      source: { kind: 'prompt', authorHuman: true, prompt: 'Fixture-owned input' }
    })
    expect(await f.client.readAgentMessageQueuePath()).toBe(join(f.root, 'global-messages.ndjson'))
    expect(await readdir(outside)).toEqual([])
    expect((await f.client.readAgentInputMailbox({ agentSessionId })).items).toHaveLength(1)
  } finally {
    try { await f?.close() }
    finally {
      vi.unstubAllEnvs()
      await rm(outside, { recursive: true, force: true })
    }
  }
})
