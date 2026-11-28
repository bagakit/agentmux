import { standardAcpProvider } from '../acp/standard-provider.js'

const { provider, acp } = standardAcpProvider({
  id: 'fx', label: 'Vercel fx', executable: 'fx', args: ['acp']
})

export const fxProvider = provider
// The executable name is shared with a JSON viewer. Verify the ACP identity on both probe and launch.
export const fxAcp = { ...acp, expectedAgentName: 'fx' }
