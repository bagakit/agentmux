export function attachmentSize(size: number): string {
  return size < 1024 ? `${size} B`
    : size < 1048576 ? `${+(size / 1024).toFixed(1)} KB` : `${+(size / 1048576).toFixed(1)} MB`
}
