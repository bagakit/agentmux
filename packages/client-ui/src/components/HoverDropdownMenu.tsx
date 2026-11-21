import * as Menu from '@radix-ui/react-dropdown-menu'
import {
  createContext, forwardRef, useContext, useEffect, useRef, useState,
  type ComponentPropsWithoutRef, type PointerEvent
} from 'react'
import { useClientUiOwnerDocument } from '../overlay-host.js'

// Radix owns selection, dismissal, keyboard navigation and portals. Hosts supply
// their original document and Portal placement; disclosure has one shared owner.
export { Group, Separator, Label, RadioGroup, ItemIndicator } from '@radix-ui/react-dropdown-menu'
export { Portal } from './DropdownMenu.js'
const OPEN_EVENT = 'agentmux:hover-menu-open'
const Context = createContext<{
  open: boolean
  hover: { current: boolean }
  preserveCloseFocus: { current: boolean }
  trigger: { current: HTMLButtonElement | null }
  content: { current: HTMLDivElement | null }
  change(open: boolean): void
  enter(event: PointerEvent): void
  leave(event: PointerEvent): void
  branch: { attach(element: HTMLElement): () => void; retainedEscape(event: KeyboardEvent): boolean; enterKeyboard(): void; closeForNavigation(): void }
  containsBranch(target: EventTarget | null): boolean
  retainBranchEscape(event: KeyboardEvent): void
} | null>(null)

function useMenu() {
  const context = useContext(Context)
  if (!context) throw new Error('Hover menu parts require Root')
  return context
}

/** A portalled reading surface remains part of its invoking menu's disclosure. */
export function useHoverMenuBranch() { return useMenu().branch }

type ItemPointerProps = Pick<ComponentPropsWithoutRef<typeof Menu.Item>,
  'disabled' | 'onPointerMove' | 'onPointerLeave' | 'onPointerDown'>

function useItemPointerHandlers({ disabled, onPointerMove, onPointerLeave, onPointerDown }: ItemPointerProps) {
  const menu = useMenu()
  return {
    onPointerMove(event: PointerEvent<HTMLDivElement>) {
      onPointerMove?.(event)
      // Radix moves focus on both item entry and item leave, including disabled items.
      if (!event.defaultPrevented && menu.hover.current) event.preventDefault()
    },
    onPointerLeave(event: PointerEvent<HTMLDivElement>) {
      onPointerLeave?.(event)
      if (event.defaultPrevented || !menu.hover.current) return
      event.preventDefault()
      // The same leave reaches Content already cancelled for Radix focus. A direct exit
      // therefore asks the original disclosure owner to close; crossing rows/gaps does not.
      const target = event.relatedTarget as Node | null
      const currentMenu = event.currentTarget.closest('[role="menu"]')
      if (!(target?.nodeType && (menu.content.current?.contains(target) || currentMenu?.contains(target)))) {
        menu.leave(event)
      }
    },
    onPointerDown(event: PointerEvent<HTMLDivElement>) {
      onPointerDown?.(event)
      if (!event.defaultPrevented && !disabled) menu.hover.current = false
    }
  }
}

export const Item = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof Menu.Item>>(
  function Item(props, ref) {
    return <Menu.Item {...props} {...useItemPointerHandlers(props)} ref={ref} />
  }
)

export const RadioItem = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof Menu.RadioItem>>(
  function RadioItem(props, ref) {
    return <Menu.RadioItem {...props} {...useItemPointerHandlers(props)} ref={ref} />
  }
)

export const CheckboxItem = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof Menu.CheckboxItem>>(
  function CheckboxItem(props, ref) {
    return <Menu.CheckboxItem {...props} {...useItemPointerHandlers(props)} ref={ref} />
  }
)

const SubContext = createContext<{ change(open: boolean): void } | null>(null)

export function Sub({ open: controlled, onOpenChange, children, ...props }: ComponentPropsWithoutRef<typeof Menu.Sub>) {
  const [local, setLocal] = useState(false)
  function change(open: boolean) { setLocal(open); onOpenChange?.(open) }
  return <SubContext.Provider value={{ change }}>
    <Menu.Sub {...props} open={controlled ?? local} onOpenChange={change}>{children}</Menu.Sub>
  </SubContext.Provider>
}

export const SubTrigger = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof Menu.SubTrigger>>(
  function SubTrigger({ onPointerMove, ...props }, ref) {
    const menu = useMenu(), sub = useContext(SubContext)
    const pointer = useItemPointerHandlers(props)
    return <Menu.SubTrigger {...props} ref={ref}
      onPointerLeave={event => {
        pointer.onPointerLeave(event)
        const target = event.relatedTarget as Node | null
        const submenuId = event.currentTarget.getAttribute('aria-controls')
        // A fast crossing may reach the submenu before Radix records its direction.
        // Its exact destination is already known; keep item-leave from focusing the parent.
        if (target?.nodeType && submenuId && event.currentTarget.ownerDocument.getElementById(submenuId)?.contains(target)) event.preventDefault()
        if (menu.hover.current && target?.nodeType && menu.content.current?.contains(target)) sub?.change(false)
      }}
      onPointerMove={event => {
        onPointerMove?.(event)
        if (event.defaultPrevented || props.disabled) return
        if (menu.hover.current && event.pointerType === 'mouse' && event.buttons === 0) {
          // Disclose the original Sub without moving the editor caret to its trigger.
          event.preventDefault()
          sub?.change(true)
        }
      }}
      onPointerDown={pointer.onPointerDown} />
  }
)

export const SubContent = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof Menu.SubContent>>(
  function SubContent({ onPointerEnter, onPointerLeave, onInteractOutside, onFocusOutside, onEscapeKeyDown, ...props }, ref) {
    const menu = useMenu()
    return <Menu.SubContent {...props} ref={node => {
      if (node) node.addEventListener('focusScope.autoFocusOnMount', event => {
        if (menu.hover.current) event.preventDefault()
      }, { once: true })
      if (typeof ref === 'function') ref(node)
      else if (ref) ref.current = node
    }}
      onInteractOutside={event => {
        if (menu.containsBranch(event.target)) event.preventDefault()
        onInteractOutside?.(event)
      }}
      onFocusOutside={event => {
        if (menu.containsBranch(event.target)) event.preventDefault()
        onFocusOutside?.(event)
      }}
      onEscapeKeyDown={event => {
        if (menu.containsBranch(event.target)) { menu.retainBranchEscape(event); event.preventDefault() }
        onEscapeKeyDown?.(event)
      }}
      onPointerEnter={event => {
        onPointerEnter?.(event)
        if (!event.defaultPrevented) menu.enter(event)
      }}
      onPointerLeave={event => {
        onPointerLeave?.(event)
        if (!event.defaultPrevented) menu.leave(event)
      }} />
  }
)

export function Root({ open: controlled, onOpenChange, children, ownerDocument }: ComponentPropsWithoutRef<typeof Menu.Root> & { ownerDocument?: Document | undefined }) {
  const scopedDocument = useClientUiOwnerDocument()
  const document = ownerDocument ?? scopedDocument ?? globalThis.document
  const ownerWindow = document?.defaultView
  const [local, setLocal] = useState({ open: false })
  const open = controlled ?? local.open
  const openRef = useRef(open)
  openRef.current = open
  const notify = useRef(onOpenChange)
  notify.current = onOpenChange
  const hover = useRef(false)
  const preserveCloseFocus = useRef(false)
  const trigger = useRef<HTMLButtonElement | null>(null)
  const content = useRef<HTMLDivElement | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const identity = useRef(Symbol())
  const branches = useRef(new Set<HTMLElement>())
  const retainedEscapes = useRef(new WeakSet<KeyboardEvent>())
  const changeRef = useRef<(open: boolean) => void>(() => {})
  const listening = useRef<Window | null>(null)
  const closeOther = useRef((event: Event) => {
    if ((event as CustomEvent).detail !== identity.current) changeRef.current(false)
  }).current
  function unsubscribe() {
    listening.current?.removeEventListener(OPEN_EVENT, closeOther)
    listening.current = null
  }
  function subscribe() {
    if (listening.current === ownerWindow) return
    unsubscribe()
    if (ownerWindow) { ownerWindow.addEventListener(OPEN_EVENT, closeOther); listening.current = ownerWindow }
  }
  function cancelClose() { clearTimeout(timer.current) }
  function change(next: boolean) {
    cancelClose()
    if (openRef.current === next) return
    if (next) {
      preserveCloseFocus.current = false
      ownerWindow?.dispatchEvent(new ownerWindow.CustomEvent(OPEN_EVENT, { detail: identity.current }))
      // Subscribe before the next React commit: another trigger can open in the
      // same event batch. Closed menus do not listen to every other opening.
      subscribe()
    } else if (controlled === undefined) unsubscribe()
    openRef.current = next
    setLocal({ open: next })
    notify.current?.(next)
  }
  changeRef.current = change
  // Reconcile actual controlled visibility too, including an owner that declines
  // an open/close notification. This does not register closed menu listeners.
  useEffect(() => { if (open) subscribe(); else unsubscribe() })
  useEffect(() => () => {
    cancelClose()
    unsubscribe()
    if (openRef.current) notify.current?.(false)
  }, [ownerWindow])
  function enter(event: PointerEvent) {
    if (event.pointerType !== 'mouse' || event.buttons !== 0) return
    cancelClose()
    if (!openRef.current) { hover.current = true; change(true) }
  }
  function leave(event: PointerEvent) {
    if (event.pointerType !== 'mouse' || !hover.current) return
    cancelClose()
    timer.current = setTimeout(() => {
      if (![...branches.current].some(element => element.contains(document?.activeElement ?? null))) changeRef.current(false)
    }, 180)
  }
  const branch = useRef({ retainedEscape: (event: KeyboardEvent) => retainedEscapes.current.has(event), enterKeyboard: () => { hover.current = false }, closeForNavigation() {
    preserveCloseFocus.current = true
    changeRef.current(false)
  }, attach(element: HTMLElement) {
    branches.current.add(element)
    const enterBranch = () => cancelClose()
    const leaveBranch = () => {
      if (hover.current) {
        cancelClose()
        timer.current = setTimeout(() => {
          if (![...branches.current].some(element => element.contains(document?.activeElement ?? null))) changeRef.current(false)
        }, 180)
      }
    }
    element.addEventListener('pointerenter', enterBranch)
    element.addEventListener('pointerleave', leaveBranch)
    element.addEventListener('focusin', enterBranch)
    element.addEventListener('focusout', leaveBranch)
    return () => {
      branches.current.delete(element)
      element.removeEventListener('pointerenter', enterBranch)
      element.removeEventListener('pointerleave', leaveBranch)
      element.removeEventListener('focusin', enterBranch)
      element.removeEventListener('focusout', leaveBranch)
    }
  } }).current
  const containsBranch = (target: EventTarget | null) => Boolean(target && (target as Node).nodeType &&
    [...branches.current].some(element => element.contains(target as Node)))
  const retainBranchEscape = (event: KeyboardEvent) => retainedEscapes.current.add(event)
  return <Context.Provider value={{ open, hover, preserveCloseFocus, trigger, content, change, enter, leave, branch, containsBranch, retainBranchEscape }}>
    <Menu.Root open={open} onOpenChange={change} modal={false}>{children}</Menu.Root>
  </Context.Provider>
}

export const Trigger = forwardRef<HTMLButtonElement, ComponentPropsWithoutRef<typeof Menu.Trigger>>(
  function Trigger({ onPointerEnter, onPointerLeave, onPointerDown, onKeyDown, ...props }, ref) {
    const menu = useMenu()
    return <Menu.Trigger {...props} ref={(node) => {
      menu.trigger.current = node
      if (typeof ref === 'function') ref(node)
      else if (ref) ref.current = node
    }}
      onPointerEnter={(event) => {
        onPointerEnter?.(event)
        if (!event.defaultPrevented && !event.currentTarget.disabled) menu.enter(event)
      }}
      onPointerLeave={(event) => {
        onPointerLeave?.(event)
        if (!event.defaultPrevented) menu.leave(event)
      }}
      onPointerDown={(event) => {
        onPointerDown?.(event)
        if (event.defaultPrevented) return
        // An explicit click pins the hovered menu and enters its original focus owner.
        if (menu.open && menu.hover.current && event.button === 0) {
          event.preventDefault()
          menu.hover.current = false
          menu.content.current?.focus()
        } else menu.hover.current = false
      }}
      onKeyDown={(event) => {
        onKeyDown?.(event)
        if (event.defaultPrevented) return
        menu.hover.current = false
        if (menu.open && ['Enter', ' ', 'ArrowDown'].includes(event.key)) {
          event.preventDefault()
          menu.content.current?.focus()
        }
      }}
    />
  }
)

export const Content = forwardRef<HTMLDivElement, ComponentPropsWithoutRef<typeof Menu.Content>>(
  function Content({ onPointerEnter, onPointerLeave, onPointerDown, onCloseAutoFocus, onKeyDown, onPointerDownOutside, onInteractOutside, onEscapeKeyDown, onContextMenu, ...props }, ref) {
    const menu = useMenu()
    return <Menu.Content {...props} ref={(node) => {
      // FocusScope exposes a cancellable DOM mount event. DropdownMenu deliberately omits the
      // private onOpenAutoFocus prop, so listen on the actual scope before its mount effect runs.
      if (node) node.addEventListener('focusScope.autoFocusOnMount', (event) => {
        if (menu.hover.current) event.preventDefault()
      }, { once: true })
      menu.content.current = node
      if (typeof ref === 'function') ref(node)
      else if (ref) ref.current = node
    }}
      onInteractOutside={event => {
        if (menu.containsBranch(event.target)) event.preventDefault()
        onInteractOutside?.(event)
      }}
      onEscapeKeyDown={event => {
        if (menu.containsBranch(event.target)) { menu.retainBranchEscape(event); event.preventDefault() }
        onEscapeKeyDown?.(event)
      }}
      onPointerEnter={(event) => {
        onPointerEnter?.(event)
        if (!event.defaultPrevented) menu.enter(event)
      }}
      onPointerLeave={(event) => {
        onPointerLeave?.(event)
        if (!event.defaultPrevented) menu.leave(event)
      }}
      onPointerDown={(event) => {
        onPointerDown?.(event)
        if (!event.defaultPrevented) menu.hover.current = false
      }}
      onPointerDownOutside={(event) => {
        if (menu.trigger.current?.contains(event.target as Node) &&
            (menu.hover.current || event.detail.originalEvent.defaultPrevented)) event.preventDefault()
        onPointerDownOutside?.(event)
      }}
      onContextMenu={(event) => {
        onContextMenu?.(event)
        if (!event.defaultPrevented) menu.hover.current = false
      }}
      onCloseAutoFocus={(event) => {
        if (menu.hover.current || menu.preserveCloseFocus.current) event.preventDefault()
        onCloseAutoFocus?.(event)
      }}
      onKeyDown={(event) => {
        onKeyDown?.(event)
        if (!event.defaultPrevented) menu.hover.current = false
      }}
    />
  }
)
