import { parseContextMessageReactions, type ContextMessageReactions } from '@agentmux/core'

// Workspace emoji need not be public Unicode characters. Keep their original name.
const emoji = new Map(Object.entries({
  '+1': '👍', thumbsup: '👍', '-1': '👎', thumbsdown: '👎', heart: '❤️', eyes: '👀',
  white_check_mark: '✅', heavy_check_mark: '✔️', ballot_box_with_check: '☑️', x: '❌', wave: '👋',
  tada: '🎉', rocket: '🚀', fire: '🔥', joy: '😂', smile: '😄', laughing: '😆', grin: '😁',
  heart_eyes: '😍', blush: '😊', sob: '😭', clap: '👏', raised_hands: '🙌', pray: '🙏',
  muscle: '💪', ok_hand: '👌', handshake: '🤝', sparkles: '✨', star: '⭐', '100': '💯',
  thinking_face: '🤔', hourglass: '⌛', question: '❓', warning: '⚠️', bulb: '💡'
}))

/** Only the returned count is authoritative. The supplied user list may be a sample. */
export function slackReactions(messageId: string, raw: unknown, self: string): ContextMessageReactions | undefined {
  if (!Array.isArray(raw) || raw.length > 32) return
  const reactions = []
  for (const item of raw) {
    if (!item || typeof item.name !== 'string' || item.name.length > 64 ||
        !Number.isSafeInteger(item.count) || item.count < 1) return
    const key: string = item.name
    const glyph = emoji.get(key)
    const mine = Array.isArray(item.users) && item.users.length <= item.count && item.users.includes(self)
    reactions.push({ key, label: key, count: item.count, ...(glyph && { emoji: glyph }), ...(mine && { self: true }) })
  }
  try { return parseContextMessageReactions({ messageId, reactions }) }
  catch { return undefined } // Bad side data cannot discard the message or its prior observation.
}
