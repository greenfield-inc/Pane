import type { AndroidSymbol, SFSymbol } from 'expo-symbols';
import { create } from 'zustand';

/**
 * The app's one way to say something happened, or failed, without stopping the person: a toast
 * above the bottom of the screen. A failed action says so here; a field's own error stays beside
 * the field, and a choice that can't be undone still asks in a dialog.
 */
export interface Toast {
  message: string;
  /** `danger` for a failure. A note by default. */
  tone?: 'note' | 'danger' | 'success';
  /** One button at its end, such as Undo. */
  action?: { label: string; onPress: () => void };
  /** Milliseconds it stays; 0 keeps it until it is dismissed. */
  duration?: number;
  /** Holds the only way back to something (Copy, Undo, Retry): it waits behind later toasts, as a failure does, instead of giving way to them. */
  keep?: boolean;
}

/** A toast in the line, with a number that differs for each one shown. */
export type QueuedToast = Toast & { id: number };

/**
 * How long a toast stays. A failure stays until the person dismisses it, as the alert it replaced
 * did: one that left by itself could be missed, and the person would think the action worked.
 */
export function toastDuration(toast: Toast): number {
  if (toast.duration !== undefined) return toast.duration;
  if (toast.tone === 'danger') return 0;
  return toast.action ? 6000 : 2500;
}

/** "Couldn’t close the tab. The computer is offline.": what failed, then why when it is known. */
export function failureMessage(what: string, error: unknown): string {
  const why = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const title = /[.!?]$/.test(what) ? what : `${what}.`;
  return why ? `${title} ${why}` : title;
}

/**
 * The line of toasts after one more is shown; the first is on screen. A failure, or a toast that
 * is kept (`keep`), is never lost behind another toast: they wait their turn, oldest first, and the
 * same failure twice is one toast, unless each has its own button. A note ("Copied") is about what
 * the person just did, so it shows at once, in front of them, and they come back when the note
 * leaves; it gives way to whatever comes next.
 */
export function toastsAfter(queue: readonly QueuedToast[], toast: QueuedToast): readonly QueuedToast[] {
  const waiting = queue.filter(held => held.tone === 'danger' || held.keep);
  if (toast.tone !== 'danger') return [toast, ...waiting];
  const same = waiting.some(held => held.tone === 'danger' && held.message === toast.message && !held.action && !toast.action);
  return same ? waiting : [...waiting, toast];
}

interface ToastState {
  /** The toast on screen (a note, or the oldest failure), then the failures waiting behind it. */
  queue: readonly QueuedToast[];
}

export const useToastStore = create<ToastState>(() => ({ queue: [] }));
let lastToast = 0;

/** Shows a toast: a note at once, a failure after the failures already waiting to be read. Returns its id, for `dismissToast`. */
export function showToast(toast: Toast): number {
  lastToast += 1;
  const id = lastToast;
  useToastStore.setState(state => ({ queue: toastsAfter(state.queue, { ...toast, id }) }));
  return id;
}

/** Takes one toast out of the line: the next one shows. */
export function dismissToast(id: number): void {
  useToastStore.setState(state => ({ queue: state.queue.filter(toast => toast.id !== id) }));
}

export interface MenuAction {
  label: string;
  icon?: { ios: SFSymbol; android: AndroidSymbol };
  destructive?: boolean;
  onPress: () => void;
}

/** A long press's menu: what it is about, then what can be done to it. Cancel is always offered. */
export interface ActionMenu {
  title?: string;
  message?: string;
  actions: readonly MenuAction[];
}

/** The menu as the iPhone's action sheet takes it: its actions, then Cancel. */
export function actionSheetOptions(menu: ActionMenu) {
  const destructive = menu.actions.findIndex(action => action.destructive);
  return {
    title: menu.title,
    message: menu.message,
    options: [...menu.actions.map(action => action.label), 'Cancel'],
    destructiveButtonIndex: destructive < 0 ? undefined : destructive,
    cancelButtonIndex: menu.actions.length,
  };
}

/** The menu open on Android, which draws its own (ActionMenuHost). */
export const useActionMenuStore = create<{ menu: ActionMenu | null }>(() => ({ menu: null }));
