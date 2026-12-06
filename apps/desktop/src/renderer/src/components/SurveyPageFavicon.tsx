import { semanticIconComponent } from '@agentmux/client-ui/icons'

const BrowserIcon = semanticIconComponent('object.browser')

export function SurveyPageFavicon({ src }: { src: string | null | undefined }) {
  return <span className="survey-page-favicon" aria-hidden="true">
    <BrowserIcon size={16} />
    {src ? <img key={src} src={src} alt="" onError={event => { event.currentTarget.hidden = true }} /> : null}
  </span>
}
