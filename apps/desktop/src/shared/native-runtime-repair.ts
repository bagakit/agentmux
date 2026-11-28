export type NativeRuntimeRepairTarget = {
  tabId: string
  regionId: string
  agentSessionId: string
}

export type NativeRuntimeRepairView =
  | { state: 'available'; sourceSchema: number }
  | { state: 'unavailable'; sourceSchema?: number; detail: string }
  | { state: 'operation'; operationId: string; native: 'unknown' | 'committed' | 'unchanged'; ui: string; detail?: string }
