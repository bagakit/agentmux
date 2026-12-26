export const CONVERSATION_IMAGE_TEMPLATES = ['aurora', 'sunrise', 'paper'] as const
export type ConversationImageTemplate = typeof CONVERSATION_IMAGE_TEMPLATES[number]
export const DEFAULT_IMAGE_TEMPLATE = CONVERSATION_IMAGE_TEMPLATES[0]

export function isConversationImageTemplate(value: unknown): value is ConversationImageTemplate {
  return CONVERSATION_IMAGE_TEMPLATES.some(id => id === value)
}

export function resolveConversationImageTemplate(value: unknown): ConversationImageTemplate {
  return isConversationImageTemplate(value) ? value : DEFAULT_IMAGE_TEMPLATE
}
