import { AgentMuxError } from '@agentmux/core'

export const feishuActivityScope = (brand: string, appId: string) => brand + ':' + appId

/** Native message request body limit, measured after JSON encoding. */
export const FEISHU_MESSAGE_BODY_BYTES = 30 * 1024

export function feishuCodeFence(text: string, minimum = 1): string {
  let length = minimum
  for (const match of text.matchAll(/`+/gu)) length = Math.max(length, match[0].length + 1)
  return '`'.repeat(length)
}

export function feishuFailure(code: string): never {
  throw new AgentMuxError('The original Feishu operation could not be confirmed. Existing Agents are retained.', code)
}
export function feishuObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) feishuFailure('FEISHU_EVENT_INVALID')
  return value as Record<string, unknown>
}
export function feishuIdentity(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 16_384 || /[\u0000-\u001f\u007f]/u.test(value)) feishuFailure('FEISHU_IDENTITY_INVALID')
  return value
}

/** Decode text only. The authenticated caller records unsupported projection separately from transport validity. */
export function feishuTextBody(content: string): string {
  let decoded: unknown
  try { decoded = JSON.parse(content) } catch { return feishuFailure('FEISHU_CONTENT_INVALID') }
  const value = feishuObject(decoded)
  if (typeof value.text !== 'string') feishuFailure('FEISHU_CONTENT_INVALID')
  return value.text
}
