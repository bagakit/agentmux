import { mintObjectId } from '@agentmux/core/object-id'
import { parseSpaceLinkResult } from '@agentmux/core/sharing'
import { api } from './api'
import { copyTextToClipboard, type CopyErrorReporter } from './clipboard-copy'

type MoteTarget = { spaceId: string; eventId?: string }
const publications = new Map<string, MoteTarget & { operationId: string }>()

/** Copy and explicit mentions use one publication. Retry an unknown write with the original operation. */
export async function ensureMoteAddress(target: MoteTarget) {
  const key = JSON.stringify([target.spaceId, target.eventId ?? null])
  const input = publications.get(key) ?? { ...target, operationId: mintObjectId() }
  publications.set(key, input)
  const result = await api.spatial.ensureLink(input)
  const request = { target: { runtimeId: result.address.runtimeId, ...target }, operationId: input.operationId }
  const confirmed = parseSpaceLinkResult('space.link.ensure', result, request)
  if (publications.get(key) === input) publications.delete(key)
  return confirmed
}

export async function copyMoteAddress(target: MoteTarget, reportError: CopyErrorReporter): Promise<boolean> {
  try {
    const confirmed = await ensureMoteAddress(target)
    return await copyTextToClipboard(confirmed.url,reportError)
  } catch (error) { reportError(error); return false }
}
