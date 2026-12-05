import { SemanticIcon } from '@agentmux/client-ui/icons'
import { focusRelationStroke, focusRelationStyle, type FocusRelationKind } from '../lib/focus-relation-style'

export function FocusRelationSymbol({ kind, size = 12 }: { kind: FocusRelationKind; size?: number }) {
  const { symbol, color } = focusRelationStyle(kind)
  return symbol && <SemanticIcon name={symbol} size={size} color={color} />
}

/** The tip is at (8, 3) in an 8 × 6 box. Its owner supplies the orientation. */
export function FocusDirectionHead({ head, ink = 'currentColor' }: { head: 'open' | 'filled'; ink?: string }) {
  return head === 'open'
    ? <path data-direction-head={head} d="M1 .6 7.5 3 1 5.4" stroke={ink} fill="none" strokeWidth={1.2} strokeLinejoin="round" strokeLinecap="round" />
    : <path data-direction-head={head} d="M0 0 8 3 0 6Z" stroke="none" fill={ink} />
}

function RelationTip({ kind }: { kind: FocusRelationKind }) {
  const { head, symbol } = focusRelationStyle(kind)
  return <>
    {symbol ? <><rect x={0} y={1} width={11} height={10} rx={2} fill="var(--surface-1)" stroke="none" /><FocusRelationSymbol kind={kind} /></>
      : <path d="M9 6H13" stroke="currentColor" strokeWidth={1.5} />}
    <g transform="translate(11 2) scale(1 1.333333)"><FocusDirectionHead head={head} /></g>
  </>
}

/** The marker and the sample use the same screen-space geometry. */
export function FocusRelationMarker({ id, kind, zoom }: { id: string; kind: FocusRelationKind; zoom: number }) {
  return <marker id={id} viewBox="0 0 20 12" refX={19} refY={6} markerUnits="userSpaceOnUse" markerWidth={20 / zoom}
    markerHeight={12 / zoom} orient="auto-start-reverse" style={{ color: focusRelationStyle(kind).color }}>
    <RelationTip kind={kind} />
  </marker>
}

export function FocusRelationKey({ kind }: { kind: FocusRelationKind }) {
  const { stroke, strokeDasharray } = focusRelationStroke(kind, 38)
  return <svg className="focus-relation-key" data-kind={kind} width={38} height={12} viewBox="0 0 38 12" aria-hidden="true"
    focusable="false" stroke={stroke} color={stroke}>
    <path d="M0 6H18" strokeWidth={1.5} strokeDasharray={strokeDasharray} />
    <path d="M18 6H37" strokeWidth={1.5} />
    <g transform="translate(18 0)"><RelationTip kind={kind} /></g>
  </svg>
}
