import { z } from 'zod'
import type { WorkbenchReturnReference } from './workbench-windows.js'

export type ObjectLinkOccurrence = WorkbenchReturnReference

const id = z.string().min(1)
const occurrence = z.object({ displayWorkspaceId: id, groupId: id, tabId: id, regionId: id }).strict()
export const objectLinkSourceSchema = z.object({ occurrence: occurrence.optional(), browserId: id.optional() }).strict()
export type ObjectLinkSource = z.infer<typeof objectLinkSourceSchema>

const nearbyPlacement = z.object({ kind: z.literal('nearby'), occurrence }).strict()
export function nearbyCapsulePlacement(source: ObjectLinkOccurrence | undefined): { placement?: z.infer<typeof nearbyPlacement> } {
  return source ? { placement: { kind: 'nearby', occurrence: source } } : {}
}

/** Capsule transports the host's placement intact in the original open operation. */
export function capsulePlacementOccurrence(placement: unknown): ObjectLinkOccurrence | undefined {
  if (placement && typeof placement === 'object' && Reflect.get(placement, 'kind') === 'nearby')
    return nearbyPlacement.parse(placement).occurrence
}
