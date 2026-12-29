import React, { useState, useRef, useCallback, useEffect, useId, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { Slot } from '@radix-ui/react-slot';
import { cn } from '../../utils/cn';
import { usePortalContainer } from '../../contexts/PortalContainerContext';

export interface TooltipProps extends Omit<React.HTMLAttributes<HTMLElement>, 'children' | 'content'> {
  content: React.ReactNode;
  children: React.ReactElement;
  side?: 'top' | 'bottom' | 'left' | 'right';
  className?: string;
  /** When true, the tooltip stays open when hovered so rich text can be selected. */
  interactive?: boolean;
  /** Briefly explain a touch control without delaying its action. */
  showOnTap?: boolean;
  /** False when the trigger's own accessible name already says it all, so a screen reader doesn't hear it twice. */
  describe?: boolean;
  /** Delay in ms before showing the tooltip (default: 400) */
  delay?: number;
}

const GAP = 6;
type TooltipSide = NonNullable<TooltipProps['side']>;
const ARROW_BORDER = {
  top: 'border-l-transparent border-r-transparent border-b-transparent border-t-bg-tertiary',
  bottom: 'border-l-transparent border-r-transparent border-t-transparent border-b-bg-tertiary',
  left: 'border-t-transparent border-b-transparent border-r-transparent border-l-bg-tertiary',
  right: 'border-t-transparent border-b-transparent border-l-transparent border-r-bg-tertiary',
} satisfies Record<TooltipSide, string>;
const ARROW_STYLE = {
  top: { bottom: -8, transform: 'translateX(-50%)' },
  bottom: { top: -8, transform: 'translateX(-50%)' },
  left: { right: -8, transform: 'translateY(-50%)' },
  right: { left: -8, transform: 'translateY(-50%)' },
} satisfies Record<TooltipSide, React.CSSProperties>;
// An interactive tooltip is usually far taller than its trigger, so reaching its
// far edge means travelling diagonally across the gap. These invisible bridges
// span that gap for the tooltip's whole edge, keeping the pointer inside the
// hover region the entire way.
const BRIDGE_STYLE = {
  top: { left: 0, right: 0, bottom: -GAP, height: GAP },
  bottom: { left: 0, right: 0, top: -GAP, height: GAP },
  left: { top: 0, bottom: 0, right: -GAP, width: GAP },
  right: { top: 0, bottom: 0, left: -GAP, width: GAP },
} satisfies Record<TooltipSide, React.CSSProperties>;
// Grace period for the pointer to cross from trigger to tooltip.
const HOVER_GRACE_MS = 250;

export const Tooltip = React.forwardRef<HTMLElement, TooltipProps>(({
  content,
  children,
  side = 'top',
  className,
  interactive = false,
  showOnTap = false,
  describe = true,
  delay = 400,
  onMouseEnter,
  onMouseLeave,
  onFocus,
  onBlur,
  onKeyDown,
  onPointerDown,
  onPointerEnter,
  onPointerLeave,
  ...triggerProps
}, forwardedRef) => {
  const [isOpen, setIsOpen] = useState(false);
  const [position, setPosition] = useState<{ side: TooltipSide; top: number; left: number; arrow: React.CSSProperties }>();
  const tooltipId = useId();
  const portalContainer = usePortalContainer();
  const triggerRef = useRef<HTMLElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const hideTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Compute position after the tooltip DOM element mounts so we can measure it
  useLayoutEffect(() => {
    if (!isOpen || !triggerRef.current || !tooltipRef.current) return;

    const triggerRect = triggerRef.current.getBoundingClientRect();
    const tipRect = tooltipRef.current.getBoundingClientRect();

    let top = 0;
    let left = 0;

    // Keep the trigger visible, including the first row of a tall menu on a phone.
    const margin = 8;
    const spaceBelow = window.innerHeight - triggerRect.bottom;
    let actualSide = side;
    if (actualSide === 'right' && triggerRect.right + GAP + tipRect.width > window.innerWidth - margin) actualSide = 'top';
    if (actualSide === 'top' && triggerRect.top < margin + GAP + tipRect.height && triggerRect.top < spaceBelow) actualSide = 'bottom';
    switch (actualSide) {
      case 'top':
        top = triggerRect.top - tipRect.height - GAP;
        left = triggerRect.left + (triggerRect.width - tipRect.width) / 2;
        break;
      case 'bottom':
        top = triggerRect.bottom + GAP;
        left = triggerRect.left + (triggerRect.width - tipRect.width) / 2;
        break;
      case 'left':
        top = triggerRect.top + (triggerRect.height - tipRect.height) / 2;
        left = triggerRect.left - tipRect.width - GAP;
        break;
      case 'right':
        top = triggerRect.top + (triggerRect.height - tipRect.height) / 2;
        left = triggerRect.right + GAP;
        break;
    }

    // Clamp to viewport bounds
    left = Math.max(margin, Math.min(left, window.innerWidth - tipRect.width - margin));
    top = Math.max(margin, Math.min(top, window.innerHeight - tipRect.height - margin));

    // Clamping moves the bubble, but its arrow still belongs over the pressed key.
    const vertical = actualSide === 'top' || actualSide === 'bottom';
    const center = vertical
      ? triggerRect.left + triggerRect.width / 2 - left
      : triggerRect.top + triggerRect.height / 2 - top;
    const offset = Math.max(10, Math.min(center, (vertical ? tipRect.width : tipRect.height) - 10));
    const arrow = { ...ARROW_STYLE[actualSide], [vertical ? 'left' : 'top']: offset };
    setPosition({ side: actualSide, top, left, arrow });
  }, [isOpen, side]);

  const cancelHide = useCallback(() => {
    if (hideTimeout.current) {
      clearTimeout(hideTimeout.current);
      hideTimeout.current = null;
    }
  }, []);

  const cancelShow = useCallback(() => {
    if (showTimeout.current) {
      clearTimeout(showTimeout.current);
      showTimeout.current = null;
    }
  }, []);

  const show = useCallback(() => {
    // A tap can be followed by a synthetic mouse enter. Keep its dismissal timer.
    if (showOnTap && hideTimeout.current) return;
    // A moving trigger can pass under the pointer as its menu updates.
    // Leave the menu visible instead of covering it with its trigger's tip.
    if (triggerRef.current?.matches('[aria-haspopup][aria-expanded="true"]')) return;
    cancelHide();
    cancelShow();
    if (delay > 0) showTimeout.current = setTimeout(() => setIsOpen(true), delay);
    else setIsOpen(true);
  }, [cancelHide, cancelShow, delay, showOnTap]);

  const hide = useCallback(() => {
    // The terminal can reclaim focus as soon as it receives a key. A tap's
    // explanation lasts until its timer expires or the next press dismisses it.
    if (showOnTap && hideTimeout.current) return;
    cancelShow();
    if (interactive) {
      // Small delay so user can move mouse from trigger to tooltip
      hideTimeout.current = setTimeout(() => setIsOpen(false), HOVER_GRACE_MS);
    } else {
      setIsOpen(false);
    }
  }, [interactive, cancelShow, showOnTap]);

  const dismiss = useCallback(() => {
    cancelHide();
    cancelShow();
    setIsOpen(false);
  }, [cancelHide, cancelShow]);

  useEffect(() => {
    if (!showOnTap || !isOpen) return;
    document.addEventListener('pointerdown', dismiss, true);
    return () => document.removeEventListener('pointerdown', dismiss, true);
  }, [dismiss, isOpen, showOnTap]);

  useEffect(() => () => {
    cancelHide();
    cancelShow();
  }, [cancelHide, cancelShow]);

  // SAFETY: The surrounding typed producer establishes the narrower value shape consumed here.
  const existingDescription = (children.props as { 'aria-describedby'?: string })['aria-describedby'];
  // A description supplied on Tooltip itself already covers the tip, even before hover.
  const describedBy = triggerProps['aria-describedby'] || [existingDescription, isOpen && describe && content != null ? tooltipId : undefined]
    .filter(Boolean)
    .join(' ') || undefined;

  const setTriggerRef = useCallback((node: HTMLElement | null) => {
    triggerRef.current = node;
    if (forwardedRef instanceof Function) forwardedRef(node);
    else if (forwardedRef) forwardedRef.current = node;
  }, [forwardedRef]);

  return (
    <>
      <Slot
        {...triggerProps}
        ref={setTriggerRef}
        className={className}
        aria-describedby={describedBy}
        onMouseEnter={(event) => {
          onMouseEnter?.(event);
          if (!event.defaultPrevented) show();
        }}
        onMouseLeave={(event) => {
          onMouseLeave?.(event);
          if (!event.defaultPrevented) hide();
        }}
        // Chromium sends no mouse events to a disabled button, only pointer
        // events, so these carry the hover for a disabled trigger's tooltip.
        onPointerEnter={(event) => {
          onPointerEnter?.(event);
          if (!event.defaultPrevented && event.pointerType === 'mouse' && event.currentTarget.matches(':disabled')) show();
        }}
        onPointerLeave={(event) => {
          onPointerLeave?.(event);
          if (!event.defaultPrevented && event.pointerType === 'mouse' && event.currentTarget.matches(':disabled')) hide();
        }}
        onPointerDown={(event) => {
          onPointerDown?.(event);
          // Clicking or right-clicking the trigger means the pointer is busy with
          // something else — a context menu, a navigation. An interactive tooltip
          // outranks those overlays, so leaving it up would swallow their clicks.
          if (event.defaultPrevented) return;
          dismiss();
          if (showOnTap && event.pointerType === 'touch') {
            setIsOpen(true);
            hideTimeout.current = setTimeout(dismiss, 1200);
          }
        }}
        onFocus={(event) => {
          onFocus?.(event);
          // Keyboard focus only: a press also focuses the trigger, and reopening
          // here would undo the dismissal in onPointerDown.
          if (!event.defaultPrevented && event.currentTarget.matches(':focus-visible')) show();
        }}
        onBlur={(event) => {
          onBlur?.(event);
          if (!event.defaultPrevented) hide();
        }}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          if (event.defaultPrevented) return;
          if (event.key === 'Escape' && isOpen) {
            event.preventDefault();
            event.stopPropagation();
            dismiss();
          }
        }}
      >
        {children}
      </Slot>

      {isOpen && content != null && createPortal(
        <div
          id={tooltipId}
          ref={tooltipRef}
          className={cn(
            'fixed z-tooltip px-3 py-1.5 text-sm text-text-primary bg-bg-tertiary border border-border-primary rounded-lg shadow-lg transition-opacity duration-150',
            interactive ? 'whitespace-normal pointer-events-auto' : 'whitespace-nowrap pointer-events-none'
          )}
          style={position ? { top: position.top, left: position.left } : { visibility: 'hidden' }}
          role="tooltip"
          aria-hidden={!describe || undefined}
          onMouseEnter={interactive ? cancelHide : undefined}
          onMouseLeave={interactive ? hide : undefined}
        >
          {content}
          {interactive && position && (
            <div aria-hidden="true" className="absolute" style={BRIDGE_STYLE[position.side]} />
          )}
          {position && (
            <div className={cn('absolute w-0 h-0 border-4', ARROW_BORDER[position.side])} style={position.arrow} />
          )}
        </div>,
        portalContainer ?? document.body
      )}
    </>
  );
});

Tooltip.displayName = 'Tooltip';
