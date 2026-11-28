import { standardAcpProvider } from '../acp/standard-provider.js'

export const auggie = standardAcpProvider({
  id: 'auggie', label: 'Auggie CLI', executable: 'auggie', args: ['--acp']
})
