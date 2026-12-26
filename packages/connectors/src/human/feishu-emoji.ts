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

export const feishuEmoji = (key: string) => glyphs.get(key)
