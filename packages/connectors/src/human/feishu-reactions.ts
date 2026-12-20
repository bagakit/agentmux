import { AgentMuxError, parseContextMessageReactions, type ContextMessageReactions } from '@agentmux/core'

// Preserve the exact native key even when two expressions have the same glyph.
const glyphs = new Map(Object.entries({
  OK: '👌', THUMBSUP: '👍', THANKS: '🙏', MUSCLE: '💪', FINGERHEART: '🫰', APPLAUSE: '👏', FISTBUMP: '🤜🤛', JIAYI: '➕1️⃣',
  DONE: '✅', SMILE: '🙂', BLUSH: '😊', LAUGH: '😂', SMIRK: '😏', LOL: '🤣', FACEPALM: '🤦', LOVE: '😍',
  WINK: '😉', PROUD: '😎', WITTY: '😜', SMART: '🤓', SCOWL: '😠', THINKING: '🤔', SOB: '😭', CRY: '😢',
  ERROR: '❌', TOASTED: '🥵', GLANCE: '👀', INNOCENTSMILE: '😇', JOYFUL: '😄', WOW: '😮', YEAH: '✌️',
  TEARS: '🥹', EMBARRASSED: '😳', KISS: '😘', SMOOCH: '😚', DROOL: '🤤', MONEY: '🤑', TEASE: '😝',
  CLAP: '👏', PRAISE: '🙌', SILENT: '😶', WAVE: '👋', WHAT: '🤷', FROWN: '☹️', SHY: '☺️', DIZZY: '😵',
  CHUCKLE: '🤭', WAIL: '😭', CRAZY: '🤪', WHIMPER: '🥺', HUG: '🤗', HUSKY: '🐶', SHHH: '🤫', SMUG: '😏',
  ANGRY: '😡', HAMMER: '🔨', SHOCKED: '😲', TERROR: '😱', PETRIFIED: '😨', SKULL: '💀', SWEAT: '😅',
  SPEECHLESS: '😶', SLEEP: '😴', DROWSY: '😪', YAWN: '🥱', SICK: '🤒', PUKE: '🤮', HEADSET: '🎧',
  EatingFood: '🍽️', MeMeMe: '🙋', Sigh: '😮‍💨', Typing: '⌨️', Lemon: '🍋', Get: '📨', LGTM: '👍', OnIt: '👀',
  OneSecond: '⏳', SALUTE: '🫡', SHAKE: '🤝', HIGHFIVE: '🙌', UPPERLEFT: '↖️', ThumbsDown: '👎', TONGUE: '😛',
  CALF: '🐮', BEAR: '🐻', BULL: '🐂', RAINBOWPUKE: '🤮', ROSE: '🌹', HEART: '❤️', PARTY: '🎉', LIPS: '💋',
  BEER: '🍺', CAKE: '🎂', GIFT: '🎁', CUCUMBER: '🥒', Drumstick: '🍗', Pepper: '🌶️', BubbleTea: '🧋', Coffee: '☕',
  Yes: '✅', No: '❌', CheckMark: '✔️', CrossMark: '❌', MinusOne: '➖1️⃣', Hundred: '💯', Pin: '📌', Alarm: '⏰',
  Loudspeaker: '📢', Trophy: '🏆', Fire: '🔥', BOMB: '💣', Music: '🎵', XmasTree: '🎄', Snowman: '☃️', FIREWORKS: '🎆',
  REDPACKET: '🧧', LUCK: '🍀', FIRECRACKER: '🧨', HEARTBROKEN: '💔', POOP: '💩', StatusFlashOfInspiration: '💡',
  Soccer: '⚽', Basketball: '🏀', StatusReading: '📖', StatusInFlight: '✈️', GeneralWorkFromHome: '🏠', StatusBus: '🚌',
  GeneralSun: '☀️', MoonRabbit: '🐇', Mooncake: '🥮', TV: '📺', Movie: '🎬', Pumpkin: '🎃', BeamingFace: '😁',
  Delighted: '😃', ColdSweat: '😰', FullMoonFace: '🌝', Partying: '🥳', ThanksFace: '🙏', SaluteFace: '🫡',
  Shrug: '🤷', ClownFace: '🤡', HappyDragon: '🐉', NOSEPICK: '👃', HAUGHTY: '😤', SLAP: '✋', SPITBLOOD: '😵',
  DULL: '😐', TRICK: '😜', ENOUGH: '✋', OBSESSED: '🤩', SHOWOFF: '😎', COMFORT: '🫂', STRIVE: '💪', XBLUSH: '😳',
  LOOKDOWN: '😒', BLUBBER: '😭', WRONGED: '🥺', BETRAYED: '💔', VRHeadset: '🥽', YouAreTheBest: '🏆', SLIGHT: '🙄',
  EYESCLOSED: '😌', RoarForYou: '📣', CANDIEDHAWS: '🍡', OKR: '🎯', AWESOMEN: '👍', XmasHat: '🎅', '2022': '🎊',
  FORTUNE: '🧧', StickyRiceBalls: '🍡', '18X': '🔞', CLEAVER: '🔪', GeneralDoNotDisturb: '🔕', Status_PrivateMessage: '💬',
  GeneralInMeetingBusy: '📅', GeneralBusinessTrip: '💼', StatusEnjoyLife: '🏖️', GeneralTravellingCar: '🚗',
  GeneralMoonRest: '🌙', JubilantRabbit: '🐰', GoGoGo: '🏃'
}))

type Authors = ReadonlyMap<string, string>
type Row = Record<string, unknown>
export type ReactionQuery = { queries: { message_id: string }[]; page_size_per_message: 10 }
const isRow = (value: unknown): value is Row => !!value && typeof value === 'object' && !Array.isArray(value)

function observation(messageId: string, self: string, summary?: Row, detail?: Row, authors?: Authors): ContextMessageReactions | undefined {
  const totals = new Map<string, number>(), mine = new Set<string>()
  if (summary) {
    if (!Array.isArray(summary.reaction_count) || summary.reaction_count.length > 32) return
    for (const group of summary.reaction_count) {
      if (!isRow(group) || typeof group.reaction_type !== 'string' || totals.has(group.reaction_type)) return
      const count = typeof group.count === 'string' && /^[1-9]\d*$/u.test(group.count) ? Number(group.count) : group.count
      if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1) return
      totals.set(group.reaction_type, count)
    }
  }
  // A page of operators is only a sample. Without a summary it can establish
  // totals (including removal) only when the first page is explicitly complete.
  const items = detail?.message_reaction_items
  if (!summary && (detail?.has_more !== false || detail.page_token || !Array.isArray(items))) return
  if (!totals.size && summary && detail && (detail.has_more || detail.page_token ||
    items !== undefined && (!Array.isArray(items) || items.length))) return
  const seen = new Set<string>(), samples = new Map<string, Map<string, string>>()
  if (Array.isArray(items)) for (const item of items) {
    if (!isRow(item) || typeof item.emoji_type !== 'string') {
      if (summary) continue
      return
    }
    const key = item.emoji_type
    if (!summary) {
      if (typeof item.reaction_id !== 'string' || !item.reaction_id || seen.has(item.reaction_id)) return
      seen.add(item.reaction_id)
      totals.set(key, (totals.get(key) ?? 0) + 1)
    }
    const operator = item.operator
    if (!isRow(operator) || operator.operator_type !== 'user' || typeof operator.operator_id !== 'string') continue
    const id = operator.operator_id
    if (id === self) mine.add(key)
    // Only names already observed on this personal page. Never query a
    // directory or treat the operator sample as the population.
    const name = authors?.get(id)?.trim()
    if (!name || name.length > 128 || /[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(name)) continue
    const sample = samples.get(key) ?? new Map<string, string>()
    if (sample.size < 8) sample.set(id, name)
    samples.set(key, sample)
  }
  try {
    return parseContextMessageReactions({ messageId, reactions: [...totals].map(([key, count]) => {
      const emoji = glyphs.get(key)
      const sample = samples.get(key)
      return { key, count, label: key, ...(emoji && { emoji }), ...(mine.has(key) && { self: true }),
        ...(sample && sample.size <= count && { names: [...sample.values()] }) }
    }) })
  } catch { return undefined }
}

function batch(data: Row, ids: string[], self: string, authors?: Authors): ContextMessageReactions[] {
  const requested = new Set(ids)
  const rejected = new Set<string>(), counts = new Map<string, Row>(), details = new Map<string, Row>()
  for (const [rows, index] of [[data.fail_msg_reaction_details, null], [data.success_msg_reaction_counts, counts],
    [data.success_msg_reaction_details, details]] as const) {
    if (rows === undefined) continue
    if (!Array.isArray(rows)) return []
    for (const row of rows) {
      if (!isRow(row) || typeof row.message_id !== 'string') return []
      const id = row.message_id
      if (!requested.has(id)) continue
      if (!index || index.has(id)) rejected.add(id)
      else index.set(id, row)
    }
  }
  const result: ContextMessageReactions[] = []
  for (const id of ids) {
    if (rejected.has(id)) continue
    const item = observation(id, self, counts.get(id), details.get(id), authors)
    if (item) result.push(item)
  }
  return result
}

type ReadBatch = (input: ReactionQuery) => Promise<Row>
const batchSize = 20
const waveSize = 3 * batchSize

export async function feishuReactions(messageIds: readonly string[], self: string, open: () => Promise<ReadBatch>,
  current: () => Promise<void>, signal: AbortSignal, authors?: Authors) {
  signal.throwIfAborted()
  const ids = [...new Set(messageIds.filter(id => typeof id === 'string' && /^om_[\w-]+$/u.test(id)))]
  const result: ContextMessageReactions[] = []
  if (!ids.length) return result
  await current()
  signal.throwIfAborted()
  const read = await open()
  // One verified account per observation. A normal 50-message page needs at
  // most three native reads. Reauthorize each and settle every started reader.
  let unavailable: AgentMuxError | undefined
  for (let start = 0; start < ids.length; start += waveSize) {
    const pages: Promise<ContextMessageReactions[]>[] = []
    for (let i = start; i < ids.length && i < start + waveSize; i += batchSize) {
      const page = ids.slice(i, i + batchSize)
      pages.push(read({ queries: page.map(message_id => ({ message_id })), page_size_per_message: 10 })
        .then(data => batch(data, page, self, authors)))
    }
    const replies = await Promise.allSettled(pages)
    signal.throwIfAborted()
    await current()
    signal.throwIfAborted()
    for (const reply of replies) {
      if (reply.status === 'fulfilled') result.push(...reply.value)
      else if (reply.reason instanceof AgentMuxError &&
        (reply.reason.code === 'FEISHU_CLI_READ_UNCONFIRMED' || reply.reason.code === 'FEISHU_CONTEXT_READ_UNCONFIRMED'))
        unavailable = reply.reason
      else throw reply.reason
    }
  }
  if (unavailable && !result.length) throw unavailable
  return result
}
