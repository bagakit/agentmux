import { COLLECTED_REPLY_TITLE } from '../lib/conversation-sources.js'
import type { ConversationSourceDisplay } from '../lib/conversation-sources.js'

/** Recorded source provenance only; never authorship, channel, delivery or adoption. */
export function ConversationSourceLabels({ language, sources, observation }: { language?: 'en' | 'zh' | undefined; observation?: string | undefined; sources?: ConversationSourceDisplay | undefined }) {
  if ((!sources || !sources.labels.length && !sources.unread) && !observation) return null
  const english = language === 'en'
  return <span className="conversation-source-labels" aria-label={english ? 'Record sources' : '记录来源'}>
    {observation ? <span data-conversation-source-role="reply-observation" title={english ? 'A recorded snapshot of an existing reply.' : observation}>{english ? 'Reply snapshot' : COLLECTED_REPLY_TITLE}</span> : null}
    {sources?.labels.map(source => <span key={source.id} data-conversation-source={source.id} title={source.title}>{source.label}</span>)}
    {sources?.unread ? <span data-conversation-source-unread title="The exact related source record or version is not loaded. Original content remains readable.">{english ? 'Related source not loaded' : '关联来源未读'}</span> : null}
  </span>
}
