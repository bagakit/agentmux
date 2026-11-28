import { standardAcpProvider } from '../acp/standard-provider.js'

export const opencode2 = standardAcpProvider({
  id: 'opencode2', label: 'OpenCode 2', executable: 'opencode2', args: ['acp']
})
