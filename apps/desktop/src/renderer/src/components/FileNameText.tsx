const marks = {
  ' ': ['␠', 'space'],
  '\t': ['␉', 'tab'],
  '\r': ['␍', 'carriage return'],
  '\n': ['␊', 'line feed']
} as const

/** Keep otherwise invisible characters distinguishable in their original positions. */
export function FileNameText({ name }: { name: string }) {
  const parts = name.split(/(^ +| +$|[\t\r\n])/u)
  if (parts.length === 1) return name

  return <span className="file-name-text">
    {parts.map((part, index) => {
      if (!part) return null
      if (index % 2 === 0) return <span key={index} className="file-name-text__body">{part}</span>
      const [symbol, spoken] = marks[part[0] as keyof typeof marks]
      return <span key={index} className="file-name-text__mark">
        <span aria-hidden="true">{symbol}{part.length > 1 ? `×${part.length}` : ''}</span>
        <span className="file-name-text__spoken">{part.length > 1 ? ` ${part.length} ${spoken}s ` : ` ${spoken} `}</span>
      </span>
    })}
  </span>
}
