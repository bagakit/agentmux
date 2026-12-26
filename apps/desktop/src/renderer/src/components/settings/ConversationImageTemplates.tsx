import { useEffect, useId, useRef, useState } from 'react'
import type { AppIconId } from '@agentmux/client-ui/app-icon-catalog'
import type { MarkdownPngBlock } from '@agentmux/client-ui/platform'
import { CONVERSATION_IMAGE_TEMPLATES, DEFAULT_IMAGE_TEMPLATE, isConversationImageTemplate,
  type ConversationImageTemplate } from '../../../../shared/conversation-image-template'

const names = { aurora: 'Aurora', sunrise: 'Sunrise', paper: 'Paper' }
const example: MarkdownPngBlock = {
  kind: 'table', align: ['left', 'right'],
  rows: [['Stage', 'Duration'], ['Build', '12.4 s'], ['Test', '36.8 s'], ['Deploy', '8.2 s']]
}

function TemplatePreview({ template, icon }: { template: ConversationImageTemplate; icon: AppIconId | undefined }) {
  const frame = useRef<HTMLSpanElement>(null)
  const [url, setUrl] = useState<string | null>()
  useEffect(() => {
    const doc = frame.current!.ownerDocument
    const controller = new AbortController()
    const { signal } = controller
    void import('../../lib/markdown-png').then(({ renderMarkdownPng }) =>
      renderMarkdownPng(example, doc, signal, { template, icon })
    ).then(image => { if (!signal.aborted) setUrl(image.dataUrl) })
      .catch(() => { if (!signal.aborted) setUrl(null) })
    return () => controller.abort()
  }, [template, icon])
  return <span ref={frame} className="conversation-template__preview">
    {url ? <img src={url} alt="" /> : url === null ? 'Preview unavailable' : null}
  </span>
}

export function ConversationImageTemplates({ value, icon, active, onChange }: {
  value: unknown; icon: AppIconId | undefined; active: boolean; onChange(value: ConversationImageTemplate): void
}) {
  const id = useId()
  const selected = value === undefined ? DEFAULT_IMAGE_TEMPLATE : isConversationImageTemplate(value) ? value : null
  return <section className="conversation-templates" data-settings-field="image-template">
    <h3 id={id}>Image template</h3>
    <p className="conversation-reading-description">For PNGs copied or saved from tables, code blocks and Mermaid diagrams.</p>
    <fieldset aria-labelledby={id}>
      {CONVERSATION_IMAGE_TEMPLATES.map(template => <label key={template}>
        {active ? <TemplatePreview template={template} icon={icon} /> : null}
        <span><input type="radio" name={id} checked={template === selected} value={template}
          onChange={() => onChange(template)} />{names[template]}</span>
      </label>)}
    </fieldset>
    {selected === null && <p className="settings-inline-error" role="status">This template is unavailable. Exports use Aurora until you save a new choice.</p>}
  </section>
}
