import { standardAcpProvider } from '../acp/standard-provider.js'

export const kilo = standardAcpProvider({
  id: 'kilo', label: 'Kilo', executable: 'kilo', args: ['acp']
})
