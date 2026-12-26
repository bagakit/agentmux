export const CONVERSATION_IMAGE_TEMPLATES = ['aurora', 'sunrise', 'orbit', 'bloom', 'blueprint', 'paper'] as const
export type ConversationImageTemplate = typeof CONVERSATION_IMAGE_TEMPLATES[number]
export const IMAGE_TEMPLATE_NAMES: Record<ConversationImageTemplate, string> = {
  aurora: 'Aurora', sunrise: 'Sunrise', orbit: 'Orbit', bloom: 'Bloom', blueprint: 'Blueprint', paper: 'Paper'
}
export const DEFAULT_IMAGE_TEMPLATE = CONVERSATION_IMAGE_TEMPLATES[0]

export function isConversationImageTemplate(value: unknown): value is ConversationImageTemplate {
  return CONVERSATION_IMAGE_TEMPLATES.some(id => id === value)
}

export function resolveConversationImageTemplate(value: unknown): ConversationImageTemplate {
  return isConversationImageTemplate(value) ? value : DEFAULT_IMAGE_TEMPLATE
}
