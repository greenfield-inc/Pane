import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { cn } from '../../utils/cn';
import { X } from 'lucide-react';
import { PortalContainerProvider } from '../../contexts/PortalContainerContext';
import { useScrollSurface } from '../../hooks/useScrollSurface';
import { useCommittedRef } from '../../hooks/useCommittedRef';
import { leaveClosingCopies } from './glassExit';

export interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  children: React.ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl' | 'full';
  closeOnOverlayClick?: boolean;
  closeOnEscape?: boolean;
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  showCloseButton?: boolean;
  className?: string;
  ariaLabel?: string;
  initialFocusRef?: React.RefObject<HTMLElement | null>;
  restoreFocusOnClose?: boolean;
  /**
   * Opens and closes with no fade at all (index.css, "Floating glass motion").
   * The controller's sheets use it: a pad press expects the sheet at once.
   */
  instant?: boolean;
  /** `right` docks the dialog to the window's right edge at full height, as a side drawer. */
  placement?: 'center' | 'right';
}

function canReceiveFocus(element: HTMLElement | null): element is HTMLElement {
  if (!element?.isConnected) return false;
  if (element.matches(':disabled, [aria-disabled="true"]')) return false;
  return true;
}

export const Modal: React.FC<ModalProps> = ({
  isOpen,
  onClose,
  children,
  size = 'md',
  closeOnOverlayClick = true,
  closeOnEscape = true,
  onEscapeKeyDown,
  showCloseButton = true,
  className,
  ariaLabel,
  initialFocusRef,
  restoreFocusOnClose = true,
  instant = false,
  placement = 'center',
}) => {
  const contentRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const fadesOnUnmountRef = useCommittedRef(isOpen && !instant);
  const openerRef = useRef<HTMLElement | null>(null);
  const didRestoreRef = useRef(false);
  const restoreFocusRef = useCommittedRef(restoreFocusOnClose);
  const [portalContainer, setPortalContainer] = useState<HTMLDivElement | null>(null);

  const restoreOpener = () => {
    if (didRestoreRef.current || !restoreFocusRef.current) return;

    const active = document.activeElement;
    const activeModal = active?.closest('[aria-modal="true"]');
    if (activeModal && activeModal !== contentRef.current) return;
    // While the dialog faded out, what it ran may have moved focus on (a command
    // focusing a terminal): leave it there.
    if (active && active !== document.body && active.isConnected && !contentRef.current?.contains(active)) return;

    const opener = openerRef.current;
    if (canReceiveFocus(opener)) {
      didRestoreRef.current = true;
      opener.focus();
    }
  };

  // Unmounted while open by its caller: fade out a copy, as a closing dialog does.
  useLayoutEffect(() => () => {
    if (fadesOnUnmountRef.current) leaveClosingCopies([overlayRef.current, contentRef.current]);
  }, [fadesOnUnmountRef]);

  // Focus goes back as the close starts, not when the fade ends. A passive
  // effect, so Radix's focus trap (released in its own effect) has let go.
  useEffect(() => {
    if (!isOpen && openerRef.current) restoreOpener();
  });

  useLayoutEffect(() => {
    if (!isOpen) return;

    openerRef.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    didRestoreRef.current = false;
  }, [isOpen]);
  
  const sizeClasses = {
    sm: 'max-w-md',
    md: 'max-w-lg',
    lg: 'max-w-2xl',
    xl: 'max-w-4xl',
    full: 'max-w-full',
  };
  
  return (
    <Dialog.Root open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay
          ref={overlayRef}
          className={cn(
            // One blur per overlay: the dialog's own glass, not the scrim (index.css, "Floating glass").
            'pane-glass-scrim fixed inset-0 z-modal-backdrop bg-modal-overlay',
          )}
          data-motion={instant ? 'instant' : undefined}
        />
        <Dialog.Content
          ref={contentRef}
          data-pane-part="dialog"
          data-motion={instant ? 'instant' : undefined}
          // Closing, it stays a moment while its glass fades. By then it is no
          // longer a dialog to anything that asks (shortcuts, focus, assistive tech).
          role={isOpen ? 'dialog' : 'presentation'}
          aria-modal={isOpen ? 'true' : undefined}
          aria-hidden={isOpen ? undefined : true}
          aria-describedby={undefined}
          className={cn(
            'fixed z-modal outline-none',
            placement === 'right'
              ? 'inset-y-3 right-3 w-[min(28rem,calc(100%-1.5rem))]'
              : cn('inset-0 m-auto h-fit w-[calc(100%-2rem)] max-h-[calc(100vh-2rem)]', sizeClasses[size]),
          )}
          onOpenAutoFocus={(event) => {
            const target = initialFocusRef?.current ?? null;
            if (canReceiveFocus(target)) {
              event.preventDefault();
              target.focus();
            }
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            restoreOpener();
          }}
          onEscapeKeyDown={(event) => {
            if (!closeOnEscape) event.preventDefault();
            onEscapeKeyDown?.(event);
          }}
          onPointerDownOutside={(event) => {
            if (!closeOnOverlayClick) event.preventDefault();
          }}
        >
          {ariaLabel && <Dialog.Title className="sr-only">{ariaLabel}</Dialog.Title>}
          <PortalContainerProvider value={portalContainer}>
            <div
              className={cn(
                'pane-glass pane-glass-dialog relative w-full overflow-hidden flex flex-col',
                // mx-auto keeps a panel that a caller narrows with className centered in the positioned box.
                placement === 'right' ? 'h-full' : 'mx-auto max-h-[calc(100vh-2rem)]',
                className,
              )}
            >
              {showCloseButton && (
                <div className="absolute top-4 right-4 z-10">
                  <button
                    type="button"
                    aria-label="Close modal"
                    onClick={onClose}
                    className="text-text-tertiary hover:text-text-secondary transition-colors p-1 rounded"
                  >
                    <X className="h-5 w-5" aria-hidden="true" />
                  </button>
                </div>
              )}
              {children}
            </div>
            <div ref={setPortalContainer} className="fixed inset-0 pointer-events-none" />
          </PortalContainerProvider>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

Modal.displayName = 'Modal';

// Modal Header component
export interface ModalHeaderProps extends React.HTMLAttributes<HTMLDivElement> {
  title: string;
  icon?: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  onClose?: () => void;
}

export const ModalHeader = React.forwardRef<HTMLDivElement, ModalHeaderProps>(
  ({ className, title, icon, description, actions, onClose, ...props }, ref) => {
    return (
      <div
        ref={ref}
        className={cn(
          'pane-glass-divider flex items-center justify-between px-6 py-4 border-b border-border-primary',
          className
        )}
        {...props}
      >
        <div className="flex min-w-0 items-center gap-2">
          {icon && <div className="text-text-secondary" aria-hidden="true">{icon}</div>}
          <div className="min-w-0">
            <Dialog.Title className="text-heading-2 text-text-primary">
              {title}
            </Dialog.Title>
            {description && <div className="mt-1 text-sm text-text-secondary">{description}</div>}
          </div>
        </div>
        {(actions || onClose) && (
          <div className="ml-4 flex flex-shrink-0 items-center gap-2">
            {actions}
            {onClose && (
              <button
                type="button"
                aria-label="Close modal"
                onClick={onClose}
                className="text-text-tertiary hover:text-text-secondary transition-colors p-1 rounded"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            )}
          </div>
        )}
      </div>
    );
  }
);

ModalHeader.displayName = 'ModalHeader';

// Modal Body component
export interface ModalBodyProps extends React.HTMLAttributes<HTMLDivElement> {
  children: React.ReactNode;
}

export const ModalBody = React.forwardRef<HTMLDivElement, ModalBodyProps>(
  ({ className, children, ...props }, ref) => {
    const surfaceId = useId();
    const scrollSurfaceRef = useScrollSurface<HTMLDivElement>({
      id: `modal-body:${surfaceId}`,
      priority: 50,
    });
    const setBodyRef = useCallback((element: HTMLDivElement | null) => {
      scrollSurfaceRef(element);
      if (ref instanceof Function) ref(element);
      else if (ref) ref.current = element;
    }, [ref, scrollSurfaceRef]);

    return (
      <div
        ref={setBodyRef}
        tabIndex={-1}
        className={cn(
          'flex-1 overflow-y-auto px-6 py-4',
          className
        )}
        {...props}
      >
        {children}
      </div>
    );
  }
);

ModalBody.displayName = 'ModalBody';

// Modal Footer component
export interface ModalFooterProps extends React.HTMLAttributes<HTMLDivElement> {
  children: React.ReactNode;
}

export const ModalFooter = React.forwardRef<HTMLDivElement, ModalFooterProps>(
  ({ className, children, ...props }, ref) => {
    return (
      <div
        ref={ref}
        className={cn(
          'pane-glass-divider px-6 py-4 border-t border-border-primary flex items-center justify-end gap-3',
          className
        )}
        {...props}
      >
        {children}
      </div>
    );
  }
);

ModalFooter.displayName = 'ModalFooter';
