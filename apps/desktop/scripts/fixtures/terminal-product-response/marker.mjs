// The first four two-cell bars synchronize the reader. The rest carry the
// original ASCII byte. Neutral bars survive display color-space conversion.
export function markerBits(byte) {
  return [1, 0, 1, 0, ...Array.from({ length: 7 }, (_, shift) => byte >> (6 - shift) & 1)]
}
export function markerRecord(byte) {
  return markerBits(byte).map(bit => bit ? '\x1b[48;2;255;255;255m  ' : '\x1b[48;2;0;0;0m  ').join('') +
    '\x1b[0m KEY_' + String.fromCharCode(byte) + '\r\n'
}
