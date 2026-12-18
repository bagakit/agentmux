import { basename, dirname } from 'node:path'
import { outputFact, type OutputProvider, type OutputRecord } from '../output-source.js'
import { claudeTranscriptRoot } from './native-catalog.js'
import { claudeResponseUsage, isClaudeGeneratedRecord } from './usage.js'

export const claudeOutput: OutputProvider = {
  id: 'claude', roots: env => [claudeTranscriptRoot(env)], accepts: name => name.endsWith('.jsonl'),
  markers: ['usage'],
  async open(path, _first, nativeSessionId) {
    const dir = dirname(path), file = basename(path, '.jsonl')
    const child = nativeSessionId === undefined && basename(dir) === 'subagents'
    const session = nativeSessionId ?? (child ? basename(dirname(dir)) : file)
    const agent = child ? file.replace(/^agent-/u, '') : undefined
    return { id: JSON.stringify([session, agent]), project(record) {
      if (record.type !== 'assistant' || isClaudeGeneratedRecord(record)) return
      const message = record.message as OutputRecord | undefined
      if (!message?.usage) return
      if (record.sessionId !== session || (child && record.agentId !== agent) ||
          (record.isSidechain !== undefined && record.isSidechain !== child)) return null
      return outputFact(record, claudeResponseUsage(message.usage as OutputRecord), { id: message.id, model: message.model })
    } }
  }
}
