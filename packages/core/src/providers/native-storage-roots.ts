import { join } from 'node:path'
import { claudeTranscriptRoot } from '@agentmux/providers/claude/native-catalog'
import { codexTranscriptRoots } from '@agentmux/providers/codex/native-catalog'

/** Default external transcript locations eligible for attribution. Never enumerate them. */
export function nativeStorageRoots(home: string): string[] {
  const env = { HOME: home, CLAUDE_CONFIG_DIR: '', CODEX_HOME: '' }
  return [...codexTranscriptRoots(env), claudeTranscriptRoot(env), join(home, '.grok', 'sessions'),
    join(home, '.gemini', 'antigravity-cli'), join(home, '.cursor', 'chats')]
}
