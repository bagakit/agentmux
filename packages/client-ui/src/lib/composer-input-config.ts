/** Client-side completion preferences; these never govern Agent input authority. */
export type ComposerInputConfig = {
  command: string | null
  skill: string | null
  reference: string | null
  /** Omitted in settings saved before mentions and material references were separated. */
  material?: string | null | undefined
  keywords: boolean
}

export const COMPOSER_PREFIX_KEYS = ['command', 'skill', 'reference', 'material'] as const
type PrefixKey = typeof COMPOSER_PREFIX_KEYS[number]

export const DEFAULT_COMPOSER_INPUT_CONFIG = Object.freeze({
  command: '/', skill: '$', reference: '@', material: '&', keywords: true
})

/** Keep authored preferences intact, including disabled completion and legacy uses of &. */
export function resolveComposerInputConfig(config?: ComposerInputConfig | null): ComposerInputConfig {
  if (!config) return DEFAULT_COMPOSER_INPUT_CONFIG
  if (config.material !== undefined) return config
  const prefix = DEFAULT_COMPOSER_INPUT_CONFIG.material
  const conflicts = COMPOSER_PREFIX_KEYS.some(key => config[key]?.startsWith(prefix))
  return { ...config, material: config.reference === null || conflicts ? null : prefix }
}

/** A null result is valid. Prefixes are literal symbols, never regular expressions. */
export function validateComposerInputConfig(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'Shortcut input preferences must be an object.'
  const config = value as Record<string, unknown>
  const keys = ['command', 'skill', 'reference', 'keywords']
  if (Object.keys(config).some(key => key !== 'material' && !keys.includes(key)) || keys.some(key => !(key in config))) return 'Shortcut input preferences require command, skill, reference and keywords.'
  if (typeof config.keywords !== 'boolean') return 'Keyword suggestions must be enabled or disabled.'
  return Object.values(composerPrefixErrors(config))[0] ?? null
}

export function composerPrefixErrors(config: Partial<Record<PrefixKey, unknown>>) {
  const errors: Partial<Record<PrefixKey, string>> = {}
  const prefixes = new Map<PrefixKey, string>()
  for (const key of COMPOSER_PREFIX_KEYS) {
    const prefix = config[key]
    if (prefix === null || (key === 'material' && prefix === undefined)) continue
    if (typeof prefix !== 'string' || !/^[\p{P}\p{S}]+$/u.test(prefix)) {
      errors[key] = 'Each enabled shortcut must contain symbols only, without spaces or control characters.'
      continue
    }
    for (const [otherKey, other] of prefixes) {
      if (other.startsWith(prefix) || prefix.startsWith(other)) {
        errors[key] = errors[otherKey] = 'Shortcut prefixes must be different and cannot begin with one another.'
      }
    }
    prefixes.set(key, prefix)
  }
  return errors
}
