import { create } from 'zustand'
// Only the existing notice read-receipt hook consumes this isolated paint scope.
// Browser ownership, geometry, capture, activation and navigation stay original.
export const useAppStore = create(() => ({ noticeReadReceipts: {} as Record<string, Record<string, string>> }))
