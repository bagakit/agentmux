export type NativeRuntimeRepairTarget = {
  tabId: string
  regionId: string
  agentSessionId: string
}

export type NativeRuntimeRepairView =
  | { state: 'available'; sourceSchema: number; previousOperationId?: string }
  | { state: 'unavailable'; sourceSchema?: number; detail: string; previousOperationId?: string }
  | { state: 'operation'; operationId: string; native: 'unknown' | 'committed' | 'unchanged'; ui: string; detail?: string; canRetireUnstarted?: true }
