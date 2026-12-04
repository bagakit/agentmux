/** Original response delivery never proves native adoption or completion. */
const written = ['bytes-accepted', 'hook-written', 'acp-acknowledged', 'native-rpc-written'] as const
export type WrittenInteractionDelivery = typeof written[number]
export type InteractionDelivery = 'saved' | 'unknown' | WrittenInteractionDelivery

export function isWrittenInteractionDelivery(value: unknown): value is WrittenInteractionDelivery {
  return written.some(stage => stage === value)
}

export function isInteractionDelivery(value: unknown): value is InteractionDelivery {
  return value === 'saved' || value === 'unknown' || isWrittenInteractionDelivery(value)
}
