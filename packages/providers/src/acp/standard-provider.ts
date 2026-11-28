/** Local commands speaking ACP directly. Runtime identity and recovery stay with the managed actor. */
export function standardAcpProvider<const Id extends string>(spec: {
  id: Id
  label: string
  executable: string
  args: readonly string[]
  env?: Readonly<Record<string, string>>
}) {
  const { id, label, executable } = spec
  const invocation = (args: readonly string[]) => [...spec.args, ...args]
  const acp = {
    protocolId: id + '-acp.v1',
    selectsAcp: () => true,
    launch(args: readonly string[], env: Record<string, string>) {
      return { args: invocation(args), env: spec.env ? { ...env, ...spec.env } : env }
    }
  }
  const provider = {
    catalog: {
      id, label, executable, expectedProcess: executable, promptDelivery: 'post-launch-only',
      hookStrategy: { kind: 'none' }, resumeStrategy: { kind: 'provider-native', locator: 'session-id' },
      acpStrategy: { kind: 'adapter' },
      capabilities: {
        terminal: true, timeline: 'unavailable', permission: 'none', providerResume: true, replyCorrelation: 'none'
      }
    },
    hook: { rules: [] },
    buildArgs: (_prompt: string, args: readonly string[]) => invocation(args),
    // Session IDs travel only over the original initialized protocol, never on argv.
    buildResumeArgs: (_id: string, _path: string | undefined, _prompt: string | undefined, args: readonly string[]) => invocation(args)
  } as const
  return { provider, acp }
}
