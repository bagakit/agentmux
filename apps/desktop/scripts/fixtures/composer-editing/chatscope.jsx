import MessageInput from '@chatscope/chat-ui-kit-react/dist/es/MessageInput/index.js'
import '@chatscope/chat-ui-kit-styles/dist/default/styles.css'

export const label = 'Chatscope · MessageInput 2.1.1'
export function Peer({ value, onChange, onSubmit }) {
  return <MessageInput attachButton={false} value={value} onChange={onChange} onSend={onSubmit} />
}
