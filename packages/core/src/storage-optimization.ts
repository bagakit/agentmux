export const archiveProbeLimit = 16
export const optimizationOutcomes = ['shared', 'compressed', 'prefix-miss', 'no-gain', 'retry', 'confirmed', 'unavailable', 'insufficient-space', 'skipped', 'unsupported'] as const

export type RecoveryOptimization = {
  outcome: typeof optimizationOutcomes[number]
  probed: number; hashedBytes: number; archiveReadBytes: number; nextCursor: string | null
}
