import { standardAcpProvider } from '../acp/standard-provider.js'

export const goose = standardAcpProvider({
  id: 'goose', label: 'Goose', executable: 'goose', args: ['acp']
})
