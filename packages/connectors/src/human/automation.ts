export const chatEvents = ['group', 'mention', 'direct', 'command', 'broadcast'] as const

// The caller must already have authenticated the author and the leading
// native mention. A command is one complete, case-sensitive token.
export function commandKey(afterMention: string) {
  return /^\s*(!(?:[A-Za-z][A-Za-z0-9_-]{0,31})?)(?=\s|$)/u.exec(afterMention)?.[1]
}
