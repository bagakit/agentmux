import { useState } from 'react'
import { SemanticIcon } from '@agentmux/client-ui/icons'
import './ConversationAvatar.css'

function initials(name: string) {
  const words = name.match(/[\p{L}\p{N}]+/gu) ?? []
  return (words.length > 1 && /^[a-z]/i.test(words[0]!)
    ? words.slice(0, 2).map(word => Array.from(word)[0]).join('')
    : Array.from(words[0] ?? name).slice(0, 2).join('')).toUpperCase()
}

export function ConversationAvatar({ name, avatarDataUrl }: {
  name?: string | undefined; avatarDataUrl?: string | undefined
}) {
  const [broken, fail] = useState<string>()
  if (avatarDataUrl && avatarDataUrl !== broken) {
    return <img alt="" draggable={false} className="hi-avatar" src={avatarDataUrl} onError={() => fail(avatarDataUrl)} />
  }
  const label = name?.trim()
  return <span className="hi-avatar" aria-hidden="true" data-tint={label && (label.charCodeAt(0) + label.length) % 5}>
    {label ? initials(label) : <SemanticIcon name="object.human-context" size={19} />}
  </span>
}
