import React, { useState, useRef, useEffect, useLayoutEffect, useId, useCallback, ReactNode, CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { Slot } from '@radix-ui/react-slot';
import { cn } from '../../utils/cn';
import { formatKeyDisplay } from '../../utils/hotkeyUtils';
import { Kbd } from './Kbd';
import { initialActiveIndex } from './dropdownNavigation';
import { usePortalContainer } from '../../contexts/PortalContainerContext';
import { useGlassExit } from '../../hooks/useGlassExit';
import { Tooltip } from './Tooltip';
import { Check, ChevronRight } from 'lucide-react';

export interface DropdownItem {
  id: string;
  label: ReactNode;
  description?: ReactNode;
  descriptionInTooltip?: boolean;
  icon?: React.ComponentType<{ className?: string }>;
  /** Drawn in place of `icon` at its own size, such as a machine tile. */
  leading?: ReactNode;
  iconColor?: string;
  onClick?: () => void;
  disabled?: boolean;
  variant?: 'default' | 'success' | 'warning' | 'danger';
  showDot?: boolean;
  dotColor?: string;
  shortcut?: string;
  /** Draws a divider above this item. */
  separatorBefore?: boolean;
  /** Overrides the menu's `closeOnSelect` for this item. */
  closeOnSelect?: boolean;
  /**
   * A control beside the item, such as an edit button, shown while the item is hovered or
   * focused. It sits left of the selection mark and is reached by the arrow keys after its item.
   */
  trailing?: ReactNode;
  /** One level of actions, opened beside this item by hover, click or Right Arrow. */
  submenu?: { id: string; label: ReactNode; onClick: () => void }[];
}

export interface DropdownProps {
  // Trigger element
  trigger: React.ReactElement;
  triggerClassName?: string;
  
  // Items
  items: DropdownItem[];
  selectedId?: string;
  /** How the selected item is marked: a dot (default) or a check. */
  selectedMark?: 'dot' | 'check';
  /** A small label above the items. */
  header?: ReactNode;
  
  // Appearance
  position?: 'auto' | 'bottom-left' | 'bottom-right' | 'top-left' | 'top-right';
  width?: 'auto' | 'sm' | 'md' | 'lg' | 'full';
  
  // Behavior
  closeOnSelect?: boolean;
  separateVariants?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Use the supplied surface itself for right-click, keyboard and touch actions. */
  contextMenu?: boolean;
  menuLabel?: string;
  
  // Optional footer content (e.g., settings button)
  footer?: ReactNode | ((controls: { close: () => void }) => ReactNode);
  /** Accessible name for a footer-only form; exposes a nonmodal dialog. */
  formLabel?: string;
  
  // Custom styles
  className?: string;
  menuClassName?: string;
  itemClassName?: string;
  style?: CSSProperties;
}

const widthClasses = {
  auto: 'w-auto',
  sm: 'w-48',
  md: 'w-56',
  lg: 'w-64',
  full: 'w-full',
};

const variantStyles = {
  default: 'text-text-secondary hover:bg-bg-hover hover:text-text-primary',
  success: 'text-status-success hover:bg-bg-hover hover:text-text-primary',
  warning: 'text-status-warning hover:bg-bg-hover hover:text-text-primary',
  danger: 'text-status-error hover:bg-bg-hover hover:text-text-primary',
};

// The selection dot carries the state; primary text stays readable on the selected fill in every theme.
const selectedVariantStyles = {
  default: 'bg-surface-selected text-text-primary',
  success: 'bg-surface-selected text-text-primary',
  warning: 'bg-surface-selected text-text-primary',
  danger: 'bg-surface-selected text-text-primary',
};

function getMenuControls(content: HTMLElement | null): HTMLElement[] {
  if (!content) return [];

  return Array.from(content.querySelectorAll<HTMLElement>(
    'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
  )).filter(control => !control.matches(':disabled, [aria-disabled="true"]'));
}

export function Dropdown({
  trigger,
  triggerClassName,
  items,
  selectedId,
  selectedMark = 'dot',
  header,
  position = 'auto',
  width = 'md',
  closeOnSelect = true,
  separateVariants = true,
  onOpenChange,
  contextMenu = false,
  menuLabel,
  footer,
  formLabel,
  className,
  menuClassName,
  itemClassName,
  style,
}: DropdownProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const menuId = useId();
  const portalContainer = usePortalContainer();
  const dropdownRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLElement>(null);
  const submenuRef = useRef<HTMLDivElement>(null);
  const [submenu, setSubmenu] = useState<{ id: string; anchor: HTMLElement; focus: boolean } | null>(null);
  const choices = submenu && items.find(item => item.id === submenu.id)?.submenu;
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const contextFocus = useRef<HTMLElement | null>(null);
  const touchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const menu = useGlassExit(isOpen, contentRef);

  /** `focusBefore`: what had focus before the trigger took it, when the caller moved focus first. */
  const openContextMenu = (focusBefore: Element | null = document.activeElement) => {
    contextFocus.current = focusBefore instanceof HTMLElement && focusBefore !== document.body ? focusBefore : null;
    setActiveIndex(initialActiveIndex(items, selectedId));
    setIsOpen(true);
    onOpenChange?.(true);
  };
  const clearTouch = () => { clearTimeout(touchTimer.current); touchTimer.current = undefined; };
  useEffect(() => () => {
    clearTimeout(touchTimer.current);
    clearTimeout(leaveTimer.current);
  }, []);

  const openSubmenu = (item: DropdownItem, anchor: HTMLElement, focus: boolean) => {
    clearTimeout(leaveTimer.current);
    setSubmenu({ id: item.id, anchor, focus });
  };

  // Give the pointer time to cross the gap or a neighbouring row on the way to a choice.
  const leaveSubmenu = () => {
    clearTimeout(leaveTimer.current);
    leaveTimer.current = setTimeout(() => {
      if (submenuRef.current?.contains(document.activeElement)) submenu?.anchor.focus();
      setSubmenu(null);
    }, 200);
  };

  const handleToggle = () => {
    const newState = !isOpen;
    setSubmenu(null);
    setActiveIndex(newState ? initialActiveIndex(items, selectedId) : -1);
    setIsOpen(newState);
    onOpenChange?.(newState);
  };

  const handleClose = useCallback(() => {
    // Focus inside the menu would land on <body> when it unmounts, so hand it back to
    // the trigger. Focus already moved elsewhere (a click on another control) is left alone.
    const focusWasInMenu = contentRef.current?.contains(document.activeElement) || submenuRef.current?.contains(document.activeElement);
    setSubmenu(null);

    setIsOpen(false);
    onOpenChange?.(false);

    if (focusWasInMenu) {
      (contextMenu ? contextFocus.current ?? triggerRef.current : triggerRef.current)?.focus();
    }
  }, [onOpenChange, contextMenu]);

  const handleItemClick = (item: DropdownItem) => {
    if (item.disabled) return;

    item.onClick?.();

    if (item.closeOnSelect ?? closeOnSelect) {
      // A chosen item hands over to what it opens: the menu goes at once, not fading.
      menu.skipFade();
      handleClose();
    }
  };

  // Seeded from the current selection, so e.g. the theme menu opens on the active theme.
  // Re-runs on item count: a shrinking list would otherwise strand activeIndex out of
  // range, leaving every item at tabIndex={-1} with no reachable highlight.
  useEffect(() => {
    if (!isOpen) {
      setActiveIndex(-1);
      return;
    }
    setActiveIndex((current) =>
      current >= 0 && current < items.length && !items[current].disabled
        ? current
        : initialActiveIndex(items, selectedId),
    );
    // oxlint-disable-next-line react/exhaustive-deps -- re-seeds on open and on item count, not on every new items array
  }, [isOpen, items.length]);

  // Roving tabindex: DOM focus follows the active item. If there are no regular
  // items, focus the footer element marked data-autofocus (such as the current choice, or a
  // tabIndex -1 container the arrow keys skip), else the first control, so footer-only menus remain usable.
  useLayoutEffect(() => {
    if (!isOpen) return;
    const controls = getMenuControls(contentRef.current);
    const target = controls.find(control => control.dataset.dropdownItemIndex === String(activeIndex))
      ?? contentRef.current?.querySelector<HTMLElement>('[data-autofocus]') ?? controls[0];
    target?.focus();
  }, [isOpen, activeIndex, formLabel]);

  // A click can activate the parent and open its submenu in one commit.
  // Give the first choice focus after the parent's roving tabindex has run.
  useLayoutEffect(() => {
    if (!submenu || !submenuRef.current) return;
    if (submenu.focus) getMenuControls(submenuRef.current)[0]?.focus({ preventScroll: true });
  }, [submenu]);

  const handleMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const inSubmenu = event.currentTarget === submenuRef.current;
    const focused = document.activeElement;
    const index = focused instanceof HTMLElement ? Number(focused.dataset.dropdownItemIndex) : -1;
    if (inSubmenu) clearTimeout(leaveTimer.current);
    if (submenu && (event.key === 'ArrowLeft' || event.key === 'Escape')) {
      // Escape belongs to this level. The document listener closes the parent.
      event.preventDefault();
      event.stopPropagation();
      setSubmenu(null);
      submenu.anchor.focus();
      return;
    }
    switch (event.key) {
      case 'ArrowRight':
        if (items[index]?.submenu && focused instanceof HTMLElement) {
          event.preventDefault();
          openSubmenu(items[index], focused, true);
        }
        break;
      case 'ArrowDown':
      case 'ArrowUp': {
        if (event.target instanceof HTMLElement && event.target.matches('input, select, textarea')) return;
        event.preventDefault();
        if (submenu && !inSubmenu) setSubmenu(null);
        const controls = getMenuControls(event.currentTarget);
        if (controls.length === 0) break;

        // SAFETY: The registered DOM/custom-event source establishes this target and detail shape.
        const current = controls.indexOf(document.activeElement as HTMLElement);
        const step = event.key === 'ArrowDown' ? 1 : -1;
        const next = current === -1
          ? (step === 1 ? 0 : controls.length - 1)
          : (current + step + controls.length) % controls.length;
        const itemIndex = controls[next].dataset.dropdownItemIndex;
        if (itemIndex !== undefined) setActiveIndex(Number(itemIndex));
        // Returning from a footer control can select the same item index;
        // React then skips the focus effect, so move DOM focus here as well.
        controls[next].focus();
        break;
      }
      case 'Enter':
      case ' ': {
        if (items[index] && focused instanceof HTMLElement) {
          event.preventDefault();
          if (items[index].submenu) openSubmenu(items[index], focused, true);
          else handleItemClick(items[index]);
        }
        // Footer and submenu buttons keep their native Enter/Space behavior.
        break;
      }
      case 'Tab':
        // Deliberately not preventDefault: close, and let Tab continue from the trigger
        // that handleClose refocuses. Otherwise focus escapes the portal (which sits at
        // the end of <body>) while the menu stays open. It goes at once, not fading:
        // a closing menu left in the DOM would move where Tab continues from.
        menu.skipFade();
        handleClose();
        break;
      // Escape is handled by the document listener below.
      default:
        break;
    }
  };

  // Keep the portal out of document flow even before measurement. Focusing a
  // tall menu in normal flow can scroll its trigger to the wrong side on frame one.
  const [fixedStyle, setFixedStyle] = useState<CSSProperties>({ position: 'fixed' });

  // Smart positioning for auto mode. Must run BEFORE paint: fixedStyle
  // persists across closes, so the first open after mount used to paint the
  // portal unpositioned (static flow at the end of the portal container —
  // off-screen) until a post-paint effect corrected it, and the correction
  // only became visible on the SECOND open. While open, a rAF loop re-anchors
  // the menu whenever the trigger actually moves (drawer expand animation,
  // layout shifts, window resizes).
  useLayoutEffect(() => {
    if (!isOpen || !dropdownRef.current) return;

    let lastRectKey = '';
    const computePosition = () => {
      const el = contextMenu ? triggerRef.current : dropdownRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const viewportHeight = window.innerHeight;
      const viewportWidth = window.innerWidth;
      if (submenu && submenuRef.current && contentRef.current) {
        const panel = submenuRef.current;
        const parent = contentRef.current.getBoundingClientRect();
        const anchor = submenu.anchor.getBoundingClientRect();
        const right = parent.right + 4;
        const maxLeft = viewportWidth - panel.offsetWidth - 8;
        const preferRight = right <= maxLeft || viewportWidth - parent.right >= parent.left;
        const left = preferRight ? Math.min(right, maxLeft) : parent.left - panel.offsetWidth - 4;
        const top = Math.min(anchor.top - 5, viewportHeight - panel.offsetHeight - 8);
        panel.style.left = `${Math.max(8, left)}px`;
        panel.style.top = `${Math.max(8, top)}px`;
      }
      const rectKey = `${rect.top},${rect.left},${rect.width},${rect.height},${viewportWidth},${viewportHeight}`;
      if (rectKey === lastRectKey) return;
      lastRectKey = rectKey;

      // Honor the preferred side when there's room. A trigger scrolled against
      // either edge needs the same fallback, including a menu that opens up.
      const spaceBelow = viewportHeight - rect.bottom;
      const shouldShowAbove = position.startsWith('top')
        ? rect.top >= 200 || rect.top > spaceBelow
        : spaceBelow < 200 && rect.top > spaceBelow;

      // Calculate fixed position for portal
      const gap = 8;
      const edgePadding = 16; // breathing room from viewport edge
      const pos: CSSProperties = { position: 'fixed' };
      if (shouldShowAbove) {
        pos.bottom = viewportHeight - rect.top + gap;
        pos.maxHeight = rect.top - gap - edgePadding;
      } else {
        pos.top = rect.bottom + gap;
        pos.maxHeight = viewportHeight - rect.bottom - gap - edgePadding;
      }
      pos.overflowY = 'auto';
      // Horizontal anchor. `*-left` positions hang the menu from the trigger's
      // left edge, `*-right` from its right edge; either way the menu flips to
      // the side that keeps it inside the viewport (a trigger beside the window
      // controls has no room to its left).
      const menuWidth = contentRef.current?.offsetWidth ?? 224;
      const wantsLeft = position === 'bottom-left' || position === 'top-left';
      const fitsLeftAligned = rect.left + menuWidth <= viewportWidth - 8;
      const fitsRightAligned = rect.right - menuWidth >= 8;
      const alignLeft = wantsLeft ? (fitsLeftAligned || !fitsRightAligned) : (!fitsRightAligned && fitsLeftAligned);
      if (alignLeft) {
        pos.left = Math.max(8, Math.min(rect.left, viewportWidth - 8 - menuWidth));
      } else {
        pos.right = Math.max(8, Math.min(viewportWidth - rect.right, viewportWidth - 8 - menuWidth));
      }
      // When width="full", match the trigger's width instead of using CSS w-full
      // (portal renders to body, so w-full = viewport width, not trigger width)
      if (width === 'full') {
        pos.width = rect.width;
        pos.left = rect.left;
        delete pos.right;
      }
      setFixedStyle(pos);
    };

    computePosition();
    let raf = requestAnimationFrame(function track() {
      computePosition();
      raf = requestAnimationFrame(track);
    });
    return () => cancelAnimationFrame(raf);
  }, [isOpen, position, width, contextMenu, submenu]);

  // The first focus runs before the portal gets its height limit. A choice
  // deep in the list can otherwise start outside the scrollable area.
  useLayoutEffect(() => {
    const focused = document.activeElement;
    if (isOpen && fixedStyle.maxHeight && focused instanceof HTMLElement && contentRef.current?.contains(focused)) {
      focused.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [isOpen, fixedStyle.maxHeight]);

  // Handle click outside
  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (event: MouseEvent) => {
      if (event.target && event.target instanceof Node) {
        const inTrigger = dropdownRef.current?.contains(event.target);
        const inContent = contentRef.current?.contains(event.target) || submenuRef.current?.contains(event.target);
        if (!inTrigger && !inContent) {
          handleClose();
        }
      }
    };

    // Add a small delay to prevent immediate closing when clicking the trigger
    const timer = setTimeout(() => {
      document.addEventListener('mousedown', handleClickOutside);
    }, 0);

    return () => {
      clearTimeout(timer);
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isOpen, handleClose]);

  // Handle escape key
  useEffect(() => {
    if (!isOpen) return;

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        // The menu took this Esc: a view's own Esc (Approvals' "back") must not run as well.
        event.preventDefault();
        handleClose();
      }
    };

    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [isOpen, handleClose]);

  return (
    <div ref={dropdownRef} className={cn('relative', className)} style={style}>
      {/* Trigger */}
      <Slot
        ref={triggerRef}
        onClick={contextMenu ? undefined : handleToggle}
        onContextMenu={contextMenu ? event => {
          event.preventDefault();
          // Where focus was (a terminal, a message box) gets it back when the menu closes.
          const focusBefore = document.activeElement;
          triggerRef.current?.focus();
          openContextMenu(focusBefore);
        } : undefined}
        onPointerDown={contextMenu ? event => {
          clearTouch();
          if (event.pointerType === 'touch') touchTimer.current = setTimeout(() => openContextMenu(), 500);
        } : undefined}
        onPointerUp={contextMenu ? clearTouch : undefined}
        onPointerCancel={contextMenu ? clearTouch : undefined}
        onPointerMove={contextMenu ? clearTouch : undefined}
        className={triggerClassName}
        aria-haspopup={formLabel ? 'dialog' : 'menu'}
        aria-expanded={isOpen}
        aria-controls={isOpen ? menuId : undefined}
        onKeyDown={(e) => {
          if (contextMenu && (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'))) {
            e.preventDefault();
            openContextMenu();
          } else if (!contextMenu && e.key === 'ArrowDown' && !isOpen) {
            e.preventDefault();
            handleToggle();
          }
        }}
      >
        {trigger}
      </Slot>

      {/* Dropdown Menu - rendered via portal to escape overflow clipping */}
      {menu.shown && createPortal(
        <div
          id={menu.closing ? undefined : menuId}
          ref={contentRef}
          // Closed, it stays while its glass fades out, out of reach.
          data-state={menu.closing ? 'closed' : 'open'}
          data-side={fixedStyle.bottom !== undefined ? 'top' : fixedStyle.top !== undefined ? 'bottom' : undefined}
          aria-hidden={menu.closing || undefined}
          inert={menu.closing}
          role={menu.closing ? undefined : formLabel ? 'dialog' : 'menu'}
          aria-label={formLabel ?? menuLabel}
          aria-orientation={formLabel ? undefined : 'vertical'}
          onKeyDown={handleMenuKeyDown}
          className={cn(
            'z-[10000] pointer-events-auto',
            'pane-glass overflow-hidden',
            width !== 'full' && widthClasses[width],
            menuClassName
          )}
          style={{
            ...fixedStyle,
            // Grow out of the trigger rather than out of thin air. The menu is
            // anchored by whichever pair of edges `computePosition` pinned it
            // with, so those edges are exactly where the trigger is — scaling
            // from that corner is what makes the menu look like it came from the
            // button you pressed instead of appearing over it.
            transformOrigin: `${fixedStyle.bottom !== undefined ? 'bottom' : 'top'} ${fixedStyle.right !== undefined ? 'right' : 'left'}`,
          }}
        >
            <div className="p-1 max-h-[70vh] overflow-y-auto">
              {header && <div className="px-2.5 pb-1 pt-1.5 text-[11px] font-medium text-text-tertiary">{header}</div>}
              {items.map((item, index) => {
                const Icon = item.icon;
                const isSelectable = selectedId !== undefined;
                const isSelected = item.id === selectedId;
                const variant = item.variant || 'default';
                const menuButton = (
                    <button
                      type="button"
                      data-dropdown-item-index={index}
                      role={isSelectable ? 'menuitemradio' : 'menuitem'}
                      aria-checked={isSelectable ? isSelected : undefined}
                      tabIndex={index === activeIndex ? 0 : -1}
                      id={item.submenu ? `${menuId}-item-${item.id}` : undefined}
                      aria-haspopup={item.submenu ? 'menu' : undefined}
                      aria-expanded={item.submenu ? submenu?.id === item.id : undefined}
                      aria-controls={submenu?.id === item.id ? `${menuId}-submenu` : undefined}
                      onClick={event => item.submenu ? openSubmenu(item, event.currentTarget, true) : handleItemClick(item)}
                      onMouseEnter={event => {
                        if (item.disabled) return;
                        setActiveIndex(index);
                        if (item.submenu) openSubmenu(item, event.currentTarget, false);
                      }}
                      onMouseLeave={item.submenu ? leaveSubmenu : undefined}
                      disabled={item.disabled}
                      className={cn(
                        'w-full text-left px-2.5 py-1 rounded',
                        'flex items-center gap-2',
                        'focus:outline-none focus:ring-2 focus:ring-inset focus:ring-focus-ring-subtle',
                        'min-h-[1.75rem] group relative',
                        // The icon and label fade; a description (why it's disabled) stays readable.
                        item.disabled && 'cursor-not-allowed',
                        !item.disabled && !isSelected && variantStyles[variant],
                        submenu?.id === item.id && 'bg-bg-hover text-text-primary',
                        isSelected && selectedVariantStyles[variant],
                        itemClassName,
                        item.trailing !== undefined && 'pr-14',
                      )}
                    >
                      {item.leading ? (
                        <div className={cn('flex flex-shrink-0 items-center', item.disabled && 'opacity-50')}>{item.leading}</div>
                      ) : (Icon && (
                        <div className={cn('flex items-center justify-center w-4 h-4 flex-shrink-0', item.disabled && 'opacity-50')}>
                          <Icon className={cn('w-3.5 h-3.5', 'stroke-[1.5]', item.iconColor || 'text-current')} />
                        </div>
                      ))}
                      <div className="flex-1 min-w-0">
                        <div className={cn('text-[13px] leading-tight truncate', 'group-hover:text-inherit', item.disabled && 'opacity-50')}>{item.label}</div>
                        {item.description && !item.descriptionInTooltip && (
                          <div className={cn('text-[11px] mt-0.5 leading-tight', isSelected ? 'text-text-secondary' : 'text-text-tertiary group-hover:text-text-secondary')}>{item.description}</div>
                        )}
                      </div>
                      {item.submenu && <ChevronRight aria-hidden className="h-3.5 w-3.5 shrink-0 text-text-tertiary" />}
                      {item.shortcut && <Kbd variant="inline" className="shrink-0 pl-3">{formatKeyDisplay(item.shortcut)}</Kbd>}
                      {isSelected && selectedMark === 'check' ? (
                        <div className="flex items-center justify-center w-5 h-5 flex-shrink-0">
                          <Check className="w-3.5 h-3.5 text-interactive" aria-hidden="true" />
                        </div>
                      ) : (isSelected || item.showDot) && (
                        <div className="flex items-center justify-center w-5 h-5 flex-shrink-0">
                          <div className={cn('w-2 h-2 rounded-full', isSelected && 'bg-interactive shadow-sm', item.showDot && !isSelected && item.dotColor)} />
                        </div>
                      )}
                    </button>
                );

                return (
                  <React.Fragment key={item.id}>
                    {item.separatorBefore && index > 0 ? (
                      <hr className="pane-glass-divider my-1 border-0 border-t border-border-primary" />
                    ) : separateVariants && index > 0 && items[index - 1].variant !== item.variant && (
                      <div className="h-2" />
                    )}

                    {item.trailing !== undefined ? (
                      <div className="group/item relative">
                        {menuButton}
                        <div className="absolute inset-y-0 right-8 flex items-center opacity-0 focus-within:opacity-100 group-hover/item:opacity-100 group-has-[[data-dropdown-item-index]:focus]/item:opacity-100">
                          {item.trailing}
                        </div>
                      </div>
                    ) : item.description && item.descriptionInTooltip
                      ? <Tooltip content={item.description} side="right" delay={250}>{menuButton}</Tooltip>
                      : menuButton}
                  </React.Fragment>
                );
              })}

              {footer && (
                <>
                  {items.length > 0 && <div className="pane-glass-divider border-t border-border-secondary my-1.5" />}
                  {footer instanceof Function ? footer({ close: handleClose }) : footer}
                </>
              )}
            </div>
        </div>,
        portalContainer ?? document.body
      )}
      {isOpen && submenu && choices && createPortal(
        <div
          ref={submenuRef}
          id={`${menuId}-submenu`}
          role="menu"
          aria-labelledby={`${menuId}-item-${submenu.id}`}
          className="pane-glass pointer-events-auto fixed z-[10001] max-h-[70vh] w-56 max-w-[calc(100vw-16px)] overflow-y-auto p-1"
          onMouseEnter={() => clearTimeout(leaveTimer.current)}
          onMouseLeave={leaveSubmenu}
          onKeyDown={handleMenuKeyDown}
        >
          {choices.map(choice => (
            <DropdownMenuItem
              key={choice.id}
              role="menuitem"
              tabIndex={-1}
              label={choice.label}
              onMouseEnter={event => event.currentTarget.focus({ preventScroll: true })}
              onClick={() => handleItemClick(choice)}
            />
          ))}
        </div>,
        portalContainer ?? document.body
      )}
    </div>
  );
}

// Dropdown Menu Item component for custom footer items
export function DropdownMenuItem({
  icon: Icon,
  label,
  onClick,
  className,
  ...props
}: {
  icon?: React.ComponentType<{ className?: string }>;
  label: ReactNode;
  onClick?: () => void;
  className?: string;
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      onClick={onClick}
      className={cn(
        'w-full text-left px-2.5 py-1 rounded',
        'text-text-secondary hover:bg-bg-hover hover:text-text-primary',
        'flex items-center gap-2',
        'focus:outline-none focus:ring-2 focus:ring-inset focus:ring-focus-ring-subtle',
        'min-h-[1.75rem] group',
        className
      )}
      {...props}
    >
      {Icon && (
        <div className="flex items-center justify-center w-4 h-4 flex-shrink-0">
          <Icon className="w-3.5 h-3.5 text-text-tertiary group-hover:text-current stroke-[1.5]" />
        </div>
      )}
      <span className="min-w-0 flex-1 text-[13px] group-hover:text-inherit">{label}</span>
    </button>
  );
}
