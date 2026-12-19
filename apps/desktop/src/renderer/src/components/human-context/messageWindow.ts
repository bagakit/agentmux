import { useCallback, type CSSProperties, type RefObject } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import type { Message } from './inboxPages'

/** Keep small conversations in normal flow. Long streams, results and
 * threads share measured rows, keyed by the exact local version. */
export function useMessageWindow(log: RefObject<HTMLDivElement | null>, rows: Message[]) {
  return useReadingWindow(log, rows, messageKey)
}

const messageKey = (row: Message) => row.sequence

export function useReadingWindow<Row>(log: RefObject<HTMLDivElement | null>, rows: Row[], key: (row: Row) => string | number) {
  const enabled = rows.length > 80
  const getItemKey = useCallback((index: number) => key(rows[index]!), [rows, key])
  const list = useVirtualizer({
    enabled, count:rows.length, getScrollElement:()=>log.current,
    getItemKey, estimateSize:()=>58, overscan:12, useFlushSync:false
  })
  const items = enabled ? list.getVirtualItems() : []
  const style: CSSProperties | undefined = enabled ? {position:'relative',height:list.getTotalSize()} : undefined
  function map<T>(render:(message:Row, index:number, layout:{
    'data-index':number; ref?:(node:Element | null)=>void; style?:CSSProperties
  })=>T) {
    return enabled ? items.map(({index,start})=>render(rows[index]!,index,{
      'data-index':index,ref:list.measureElement,
      style:{position:'absolute',width:'100%',top:0,left:0,display:'flow-root',transform:'translateY('+start+'px)'}
    })) : rows.map((row,index)=>render(row,index,{'data-index':index}))
  }
  return { style, map, virtual:enabled ? list : undefined }
}
