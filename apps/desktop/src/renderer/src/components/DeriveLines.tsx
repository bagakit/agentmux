import './derive-lines.css'

export function DeriveLines() {
  return <svg className="derive-lines" aria-hidden="true" viewBox="0 0 192 56" fill="none" stroke="currentColor">
    {Array.from({ length: 10 }, (_, i) => <path key={i} strokeWidth=".7" opacity={.32 + i * .045}
      d={`M1 ${40 - i * 3} C60 ${50 - i * 6}, 81 ${-38 + i * 12}, 128 ${28 + i} S177 ${44 - i * 3},191 ${35 - i * 3}`} />)}
  </svg>
}
