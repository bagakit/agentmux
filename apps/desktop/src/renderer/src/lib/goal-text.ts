export function goalLanguage() {
  return globalThis.navigator?.language?.startsWith('zh') ? 'zh' : 'en'
}

/** Localize the interface at the point of presentation. User and protocol content stays verbatim. */
export function goalText(english: string, chinese: string): string {
  return goalLanguage() === 'zh' ? chinese : english
}
