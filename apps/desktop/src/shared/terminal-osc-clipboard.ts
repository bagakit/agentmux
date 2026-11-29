/** OSC 52 writes are one-way. This decoder has no access to the clipboard or PTY. */
export type TerminalOscClipboardWrite = { text: string }

/** Bound the entire xterm body (selection, semicolon and encoded text) before slicing or holding it. */
export const TERMINAL_OSC_CLIPBOARD_MAX_PAYLOAD = 128 * 1024

/**
 * 哪些剪贴板选区我们接受。
 *
 * `c` 是系统剪贴板，`s` 在多数终端里等同于「主选区或剪贴板」。`p`（X11 primary，选中即粘贴）在 mac
 * 上没有对应物，写它等于偷偷改掉系统剪贴板，所以不接。空的选区字段按规范默认 `s`。
 */
const ACCEPTED_SELECTIONS = new Set(['c', 's', ''])

export function terminalOscClipboardWrite(data: string): TerminalOscClipboardWrite | null {
  if (data.length > TERMINAL_OSC_CLIPBOARD_MAX_PAYLOAD) return null
  const separator = data.indexOf(';')
  if (separator < 0 || !ACCEPTED_SELECTIONS.has(data.slice(0, separator))) return null
  const text = decodeBase64Text(data.slice(separator + 1))
  // A UTF-8 signature alone decodes to empty text. Preserve whitespace in real content.
  return text ? { text } : null
}

function decodeBase64Text(body: string): string | null {
  // atob 会容忍一些非法输入，所以先自己把字母表卡死。允许尾部的 `=` 填充与内嵌空白（换行是 base64
  // 在长载荷里的常见形态）。
  const compact = body.replace(/\s+/g, '')
  if (compact === '' || !/^[A-Za-z0-9+/]*={0,2}$/.test(compact)) return null
  if (compact.length % 4 !== 0) return null
  try {
    const bytes = Uint8Array.from(atob(compact), (char) => char.charCodeAt(0))
    // fatal: 坏 UTF-8 要报错，而不是替换成 U+FFFD。半个字符的残渣写进剪贴板毫无用处。
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}
