/** The configured executor supplies fx acp options, never a prompt or session selector. */
const acpArgs = (args: readonly string[]) => ['acp', ...args]

export const fxAcp = {
  protocolId: 'fx-acp.v1',
  // fx shares its command name with a JSON viewer. Both probe and launch verify initialize.agentInfo.
  expectedAgentName: 'fx',
  launch: (args: readonly string[], env: Record<string, string>) => ({ args: acpArgs(args), env }),
  selectsAcp: () => true
}

export const fxProvider = {
  catalog: {
    id: 'fx', label: 'Vercel fx', executable: 'fx', expectedProcess: 'fx',
    promptDelivery: 'post-launch-only',
    hookStrategy: { kind: 'none' },
    resumeStrategy: { kind: 'provider-native', locator: 'session-id' },
    acpStrategy: { kind: 'adapter' },
    capabilities: {
      terminal: true, timeline: 'unavailable', permission: 'none',
      providerResume: true, replyCorrelation: 'none'
    }
  },
  hook: { rules: [] },
  buildArgs: (_prompt: string, args: readonly string[]) => acpArgs(args),
  // Only the managed actor sends the original ID, after verifying the peer.
  buildResumeArgs: (_sessionId: string, _transcriptPath: string | undefined, _prompt: string | undefined, args: readonly string[]) => acpArgs(args)
} as const
